#pragma once
#include "AiMmoDungeonEncounterAuthority.h"
#include <optional>
#include "AiMmoSpellCompletion.h"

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
    struct MeleeAction { std::string id; uint64_t expires=0; bool executing=false,spent=false; };
    struct CastOffer { uint32_t spell=0; uint64_t recipient=0,observed=0; bool heal=false; };
    struct CastAction { std::string id; uint64_t expires=0; uint32_t spell=0; uint64_t recipient=0;
        bool heal=false,executing=false,spent=false,effectExecuting=false;
        std::shared_ptr<AiMmoSpellCompletion const> completion; };
    struct NativeDefeat { Request request; std::string action; uint32_t spell=0; uint64_t observed=0; };
private:
    std::mutex mutex;
    std::optional<Actor> actor;
    std::optional<View> current;
    std::optional<Ledger> ledger; // owner Advance/Begin only, never Lua callbacks
    Request ledgerRequest;
    std::set<std::string> runs,dispatches,leases;
    std::set<std::string> actionIds;
    std::optional<MeleeAction> melee;
    std::optional<MeleeAction> approach;
    std::optional<CastAction> cast;
    std::optional<CastOffer> castOffer;
    std::optional<NativeDefeat> nativeDefeat;
    bool guarded=false;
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
    bool CastBusy(uint64_t now)const{return cast&&(cast->executing||(!cast->spent&&cast->expires>now));}
    bool CastCurrentLocked(Request const& exact,std::string const& id,uint32_t spell,uint64_t recipient,uint64_t now,Gate& gate)const
    {
        return current&&cast&&cast->executing&&cast->spent&&cast->id==id&&cast->spell==spell&&cast->recipient==recipient&&
            now<cast->expires&&current->phase=="consumed"&&!current->cancel&&Bound(exact)&&Exact(current->request,exact)&&gate.Allows(exact,now);
    }
public:
    // Called only by the real core death observer, never a Lua submission.
    // This is one actor's attributed defeat evidence, NOT party completion,
    // loot custody, a new permit, or settlement of any execution lease.
    bool RecordNativeDefeat(Request const& exact,std::string const& id,uint32_t spell,bool observedDead,uint64_t now,Gate& gate)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if(!observedDead||nativeDefeat||!current||current->phase!="consumed"||current->cancel||!Bound(exact)||
            !Exact(current->request,exact)||!AiMmoSoulAuthority::ValidId(id)||!gate.Allows(exact,now))return false;
        bool swing=!spell&&melee&&melee->id==id&&melee->spent&&melee->executing&&now<melee->expires;
        bool castImpact=spell&&cast&&!cast->heal&&cast->effectExecuting&&
            CastCurrentLocked(exact,id,spell,exact.targetGuid,now,gate);
        if(!swing&&!castImpact)return false;
        nativeDefeat=NativeDefeat{exact,id,spell,now};return true;
    }
    std::optional<NativeDefeat> ReadNativeDefeat()
    {
        std::lock_guard<std::mutex> lock(mutex);
        if(!nativeDefeat||!current||!Exact(current->request,nativeDefeat->request)||!Bound(nativeDefeat->request))return {};
        return nativeDefeat;
    }
    void SetGuarded(bool value){std::lock_guard<std::mutex> lock(mutex);guarded=value;}
    bool Guarded(){std::lock_guard<std::mutex> lock(mutex);return guarded;}
    bool SubmitMelee(Request const& exact,std::string const& id,uint64_t expires,uint64_t now)
    {
        std::lock_guard<std::mutex> lock(mutex);auto* own=Owner(exact);
        if(!current||!Exact(current->request,exact)||current->phase!="consumed"||current->cancel||!Bound(exact)||
            !own||(own->role!=2&&own->role!=8)||!AiMmoSoulAuthority::ValidId(id)||expires<=now||
            expires>exact.expires||expires-now>2000||actionIds.size()>=12800||actionIds.count(id)||
            CastBusy(now)||(approach&&(approach->executing||(!approach->spent&&approach->expires>now)))||
            (melee&&(melee->executing||(!melee->spent&&melee->expires>now))))return false;
        actionIds.insert(id);melee=MeleeAction{id,expires};return true;
    }
    std::optional<MeleeAction> ReadMelee(){std::lock_guard<std::mutex> lock(mutex);return melee;}
    // Begin/finish occur on the owner thread. No lock survives the real native
    // swing: impact hooks must be able to recheck concurrent cancellation.
    bool BeginMelee(Request const& exact,Snapshot const& s,uint64_t now,Gate& gate)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if(!current||!ledger||!melee||melee->spent||melee->executing||now>=melee->expires||
            current->phase!="consumed"||current->cancel||!Bound(exact)||!Exact(current->request,exact))return false;
        melee->spent=true; // Burn even if own/all-five validation subsequently fails.
        if(!ledger->Allows(exact,s,now)||!gate.Allows(exact,now))return false;
        melee->executing=true;return true;
    }
    bool MeleeImpact(Request const& exact,uint64_t now,Gate& gate)
    {
        std::lock_guard<std::mutex> lock(mutex);
        return current&&melee&&melee->executing&&melee->spent&&now<melee->expires&&
            current->phase=="consumed"&&!current->cancel&&Bound(exact)&&Exact(current->request,exact)&&gate.Allows(exact,now);
    }
    void FinishMelee(){std::lock_guard<std::mutex> lock(mutex);if(melee)melee->executing=false;}
    bool SubmitApproach(Request const& exact,std::string const& id,uint64_t expires,uint64_t now)
    {
        std::lock_guard<std::mutex> lock(mutex);auto* own=Owner(exact);
        if(!current||!Exact(current->request,exact)||current->phase!="consumed"||current->cancel||!Bound(exact)||
            !own||(own->role!=2&&own->role!=4&&own->role!=8)||!AiMmoSoulAuthority::ValidId(id)||expires<=now||
            expires>exact.expires||expires-now>2000||actionIds.size()>=12800||actionIds.count(id)||
            CastBusy(now)||(melee&&(melee->executing||(!melee->spent&&melee->expires>now)))||
            (approach&&(approach->executing||(!approach->spent&&approach->expires>now))))return false;
        actionIds.insert(id);approach=MeleeAction{id,expires};return true;
    }
    std::optional<MeleeAction> ReadApproach(){std::lock_guard<std::mutex> lock(mutex);return approach;}
    bool BeginApproach(Request const& exact,Snapshot const& s,uint64_t now,Gate& gate)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if(!current||!ledger||!approach||approach->spent||approach->executing||now>=approach->expires||
            current->phase!="consumed"||current->cancel||!Bound(exact)||!Exact(current->request,exact))return false;
        approach->spent=true;
        if(!ledger->Allows(exact,s,now)||!gate.Allows(exact,now))return false;
        approach->executing=true;return true;
    }
    bool ApproachCurrent(Request const& exact,uint64_t now,Gate& gate)
    {
        std::lock_guard<std::mutex> lock(mutex);
        return current&&approach&&approach->executing&&approach->spent&&now<approach->expires&&
            current->phase=="consumed"&&!current->cancel&&Bound(exact)&&Exact(current->request,exact)&&gate.Allows(exact,now);
    }
    void FinishApproach(){std::lock_guard<std::mutex> lock(mutex);if(approach)approach->executing=false;}
    void PublishCastOffer(std::optional<CastOffer> const& value){std::lock_guard<std::mutex> lock(mutex);castOffer=value;}
    std::optional<CastOffer> ReadCastOffer(){std::lock_guard<std::mutex> lock(mutex);return castOffer;}
    std::optional<CastAction> ReadCast(){std::lock_guard<std::mutex> lock(mutex);return cast;}
    bool SubmitCast(Request const& exact,std::string const& id,uint32_t spell,uint64_t recipient,bool heal,uint64_t expires,uint64_t now)
    {
        std::lock_guard<std::mutex> lock(mutex);auto* own=Owner(exact);bool recipientAllowed=!heal&&recipient==exact.targetGuid;
        if(heal)for(auto const& m:exact.roster)if(recipient==m.body)recipientAllowed=true;
        if(!current||!Exact(current->request,exact)||current->phase!="consumed"||current->cancel||!Bound(exact)||
            !own||(heal?own->role!=4:(own->role!=2&&own->role!=8))||!recipientAllowed||!spell||
            !AiMmoSoulAuthority::ValidId(id)||expires<=now||expires>exact.expires||expires-now>8000||
            actionIds.size()>=12800||actionIds.count(id)||CastBusy(now)||
            (melee&&(melee->executing||(!melee->spent&&melee->expires>now)))||
            (approach&&(approach->executing||(!approach->spent&&approach->expires>now))))return false;
        actionIds.insert(id);cast=CastAction{id,expires,spell,recipient,heal,false,false,false,{}};return true;
    }
    bool BeginCast(Request const& exact,Snapshot const& s,uint64_t now,Gate& gate,bool learnedRecipientReady)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if(!current||!ledger||!cast||cast->spent||cast->executing||now>=cast->expires||current->phase!="consumed"||
            current->cancel||!Bound(exact)||!Exact(current->request,exact))return false;
        cast->spent=true;
        if(!learnedRecipientReady||!ledger->Allows(exact,s,now)||!gate.Allows(exact,now))return false;
        cast->executing=true;return true;
    }
    bool CastCurrent(Request const& exact,std::string const& id,uint32_t spell,uint64_t recipient,uint64_t now,Gate& gate)
    {std::lock_guard<std::mutex> lock(mutex);return CastCurrentLocked(exact,id,spell,recipient,now,gate);}
    bool AttachCastCompletion(std::string const& id,std::shared_ptr<AiMmoSpellCompletion const> const& completion)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if(!cast||cast->id!=id||!cast->executing||cast->completion||!completion)return false;
        cast->completion=completion;return true;
    }
    bool BeginCastImpact(Request const& exact,std::string const& id,uint32_t spell,uint64_t recipient,uint64_t now,Gate& gate)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if(!CastCurrentLocked(exact,id,spell,recipient,now,gate)||cast->effectExecuting)return false;
        cast->effectExecuting=true;return true;
    }
    void EndCastImpact(std::string const& id){std::lock_guard<std::mutex> lock(mutex);if(cast&&cast->id==id)cast->effectExecuting=false;}
    bool CastEffectCurrent(Request const& exact,uint32_t spell,uint64_t recipient,bool heal,uint64_t now,Gate& gate)
    {
        std::lock_guard<std::mutex> lock(mutex);
        return cast&&cast->heal==heal&&cast->effectExecuting&&(!spell||spell==cast->spell)&&
            CastCurrentLocked(exact,cast->id,cast->spell,recipient,now,gate);
    }
    void FinishCast(std::string const& id){std::lock_guard<std::mutex> lock(mutex);if(cast&&cast->id==id){cast->executing=false;cast->effectExecuting=false;}}
    template<class Withdraw>
    void FailApproach(Request const& exact,uint64_t now,Withdraw withdraw)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if(!current||!Exact(current->request,exact)||!approach||!approach->executing)return;
        approach->executing=false;current->phase="failed";current->reason="native_encounter_path_unavailable";
        current->observed=now;if(ledger)ledger->Revoke(ledgerRequest);withdraw(exact);
    }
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
        if(changed)nativeDefeat.reset();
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
        nativeDefeat.reset();current=View{r};return true; // enqueue, never admission or consumption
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
        // Consumed is not a cached combat permit. BeginMelee separately burns
        // one current-consent action and checks own/all-five native currency.
    }
};
}
