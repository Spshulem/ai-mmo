#pragma once
#include "AiMmoDungeonEncounterAuthority.h"
#include <optional>

namespace AiMmoDungeonEncounterAuthority
{
// Lua callbacks transport values only. Advance runs on the owning Player AI
// update thread; no callback obtains native combat permission from this class.
class Mailbox
{
public:
    struct Actor { std::string boot; uint64_t nativeGeneration=0, actorGeneration=0; };
    struct View { Request request; std::string phase="submitted",reason="owner_update_pending";
        uint64_t observed=0; bool reserved=false,acknowledged=false,cancel=false; };
private:
    std::mutex mutex;
    std::optional<Actor> actor;
    std::optional<View> current;
    std::optional<Ledger> ledger; // touched only by Advance, never Lua callbacks
    Request ledgerRequest;
    std::set<std::string> runs,dispatches,leases;
    static bool Terminal(std::string const& phase)
    { return phase=="denied"||phase=="cancelled"||phase=="expired"||phase=="failed"; }
    static Member const* Owner(Request const& r)
    { for(auto const& m:r.roster)if(m.body==r.body)return &m;return nullptr; }
    bool Bound(Request const& r)const
    {
        auto* own=Owner(r);
        return actor&&own&&actor->boot==r.boot&&actor->nativeGeneration==own->nativeGeneration&&
            actor->actorGeneration==own->actorGeneration;
    }
public:
    // Trusted runtime publishes its actual Lua epoch independently of dispatch.
    // It cannot move either lifetime backwards within one native boot.
    template<class Withdraw>
    bool BindActor(Actor const& next,Withdraw withdraw)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if(!AiMmoSoulAuthority::ValidId(next.boot)||!next.nativeGeneration||next.actorGeneration>9007199254740991ULL)return false;
        if(actor&&next.boot==actor->boot&&(next.nativeGeneration<actor->nativeGeneration||
            (next.nativeGeneration==actor->nativeGeneration&&next.actorGeneration<actor->actorGeneration)))return false;
        bool changed=actor&&(actor->boot!=next.boot||actor->nativeGeneration!=next.nativeGeneration||
            actor->actorGeneration!=next.actorGeneration);
        if(changed&&current&&!Terminal(current->phase)){current->cancel=true;withdraw(current->request);}
        actor=next;return true;
    }
    template<class Selected>
    bool Submit(Request const& r,uint64_t now,uint32_t body,uint64_t generation,std::string const& boot,Selected selected)
    {
        std::lock_guard<std::mutex> lock(mutex);
        auto* own=Owner(r);
        if(r.body!=body||r.boot!=boot||!own||own->nativeGeneration!=generation||!Bound(r)||!Valid(r,now,selected))return false;
        if(current&&Exact(current->request,r))return !current->cancel&&!Terminal(current->phase);
        if((current&&!Terminal(current->phase))||runs.size()>=128||runs.count(r.run)||dispatches.count(r.dispatch)||leases.count(own->lease))return false;
        runs.insert(r.run);dispatches.insert(r.dispatch);leases.insert(own->lease);
        current=View{r};return true; // enqueue, never admission or consumption
    }
    template<class Withdraw>
    bool Acknowledge(Request const& exact,uint64_t generation,bool consumed,Withdraw withdraw)
    {
        std::lock_guard<std::mutex> lock(mutex);
        auto* own=Owner(exact);
        if(!current||!Exact(current->request,exact)||!own||own->nativeGeneration!=generation||!Bound(exact)||
            current->phase!="native_reserved"||!current->reserved||current->acknowledged||current->cancel)return false;
        // The authenticated DB response must be an exact successful own consume.
        // Lost/uncertain responses cancel; this acknowledgment is never retried.
        current->acknowledged=true;
        if(!consumed){current->cancel=true;withdraw(exact);return false;}
        current->phase="database_acknowledged";return true;
    }
    template<class Withdraw>
    bool Cancel(Request const& exact,uint64_t generation,Withdraw withdraw)
    {
        std::lock_guard<std::mutex> lock(mutex);auto* own=Owner(exact);
        if(!current||!Exact(current->request,exact)||!own||own->nativeGeneration!=generation||Terminal(current->phase))return false;
        current->cancel=true;withdraw(exact);return true;
    }
    std::optional<View> Read(){std::lock_guard<std::mutex> lock(mutex);return current;}
    std::optional<Actor> ReadActor(){std::lock_guard<std::mutex> lock(mutex);return actor;}
    template<class Selected,class ReserveOnce>
    void Advance(Snapshot const& snapshot,uint64_t now,Gate& gate,Selected selected,ReserveOnce reserveOnce)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if(!current||Terminal(current->phase))return;
        auto& v=*current;auto const& r=v.request;
        auto end=[&](char const* phase,char const* reason){
            if(ledger){ledger->Revoke(ledgerRequest);}gate.Withdraw(r);
            v.phase=phase;v.reason=reason;v.observed=now;
        };
        if(v.cancel){end("cancelled","native_cancelled");return;}
        if(now>=r.expires){end("expired","encounter_lease_expired");return;}
        if(!Bound(r)||!Matches(r,snapshot)){end("failed","native_encounter_scope_changed");return;}
        if(!ledger||!Exact(ledgerRequest,r)){ledger.reset();ledger.emplace(gate);ledgerRequest=r;}
        if(v.phase=="submitted"){
            if(!gate.BindBoot(r.boot)||!ledger->Admit(r,snapshot,now,selected)){
                end("denied","native_encounter_admission_denied");return;
            }
            // Reserve on the owner thread BEFORE asking DB to consume. Neither
            // lost response nor service/world restart may replay the dispatch.
            try{if(!reserveOnce(r,*Owner(r))){end("failed","native_encounter_replay_unavailable");return;}}
            catch(...){end("failed","native_encounter_replay_uncertain");return;}
            v.reserved=true;v.phase="native_reserved";v.reason="durable_database_consume_required";
        }
        if(!ledger->Refresh(snapshot,now)){end("failed","native_encounter_readiness_changed");return;}
        if(v.phase=="database_acknowledged"){
            if(!ledger->Consume(r,snapshot,now,[&](Request const& exact,Member const& own){
                return v.reserved&&v.acknowledged&&Exact(exact,r)&&own==*Owner(r);
            })){end("failed","native_encounter_consume_denied");return;}
            v.phase="consumed";v.reason="consent_currency_and_motor_required";
        }
        v.observed=now;
        // Intentionally no Allows/Attack/Cast/Move API. Consumed is not a
        // cached combat permit: the motor must add exact current consent and
        // synchronous owner/all-five authority before every native action.
    }
};
}
