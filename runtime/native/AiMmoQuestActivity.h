#pragma once
#include "AiMmoQuestControl.h"
#include <array>
#include <chrono>
#include <set>

namespace AiMmoQuestActivity
{
enum class AcquisitionStage { Admitted, ActionEntered, GiverUnavailable, ApproachRequested,
    InteractionReady, AcceptCalled, AcceptRejected, Accepted };
inline char const* AcquisitionStageName(AcquisitionStage stage)
{
    switch(stage) {
        case AcquisitionStage::Admitted:return "admitted_not_executed";
        case AcquisitionStage::ActionEntered:return "action_entered";
        case AcquisitionStage::GiverUnavailable:return "giver_unavailable";
        case AcquisitionStage::ApproachRequested:return "approach_requested";
        case AcquisitionStage::InteractionReady:return "interaction_ready";
        case AcquisitionStage::AcceptCalled:return "accept_called";
        case AcquisitionStage::AcceptRejected:return "accept_rejected";
        case AcquisitionStage::Accepted:return "accepted";
    }
    return nullptr;
}
struct AcquisitionTrace
{
    AcquisitionStage stage=AcquisitionStage::Admitted;
    uint64_t observed=0;
    uint32_t giver=0,entry=0;
    int32_t distanceMilli=-1;
    std::array<uint32_t,8> counts{};
};
enum class ObjectiveClearCause { SpawnUnavailable, ObjectivePoiUnavailable, RewardPoiUnavailable,
    ObjectiveVisitNoProgress, RewardVisitNoProgress, QuestStatusEnded, FullAiReset };
inline char const* ObjectiveClearReason(ObjectiveClearCause cause)
{
    switch(cause) {
        case ObjectiveClearCause::SpawnUnavailable:return "objective_spawn_unavailable";
        case ObjectiveClearCause::ObjectivePoiUnavailable:return "objective_poi_unavailable";
        case ObjectiveClearCause::RewardPoiUnavailable:return "reward_poi_unavailable";
        case ObjectiveClearCause::ObjectiveVisitNoProgress:return "objective_visit_no_progress";
        case ObjectiveClearCause::RewardVisitNoProgress:return "reward_visit_no_progress";
        case ObjectiveClearCause::QuestStatusEnded:return "quest_status_ended";
        case ObjectiveClearCause::FullAiReset:return "ai_full_reset";
    }
    return nullptr;
}
struct Request { std::string commitment; uint64_t quest=0, group=0, expires=0; bool acquire=false; };
inline std::optional<Request> Parse(std::string const& text)
{
    if(text.size()>160) return {};
    std::istringstream in(text);std::string verb,q,g,e,extra;Request r;
    if(!(in>>verb>>r.commitment>>q>>g>>e)||in>>extra||(verb!="activity"&&verb!="acquire")||!AiMmoQuestControl::Uuid(r.commitment)) return {};
    if(!AiMmoQuestControl::Number(q,r.quest,4294967295ULL)||!r.quest||
       !AiMmoQuestControl::Number(g,r.group,4294967295ULL)||
       !AiMmoQuestControl::Number(e,r.expires,9007199254740991ULL)) return {};
    r.acquire=verb=="acquire";
    if(r.acquire && r.group) return {};
    return r;
}
// Exactly two distinct configured bodies; malformed configuration disables admission.
inline bool Selected(char const* config,uint64_t guid)
{
    if(!config) return false;
    std::string value(config);auto comma=value.find(',');uint64_t a=0,b=0;
    return comma!=std::string::npos && value.size()<=21 &&
        AiMmoQuestControl::Number(value.substr(0,comma),a,4294967295ULL)&&a&&
        AiMmoQuestControl::Number(value.substr(comma+1),b,4294967295ULL)&&b&&a!=b&&(guid==a||guid==b);
}
inline uint64_t LoadLimit(char const* config)
{
    uint64_t value=0;
    return config && AiMmoQuestControl::Number(config,value,500) && value>=200 ? value : 325;
}
inline bool LoadReady(uint64_t last,uint64_t p95,uint64_t limit)
{
    return last>0 && p95>0 && last<=limit && p95<=limit;
}
class Lease
{
    std::map<std::string,Request> seen;
    std::map<std::string,char const*> retirementReasons;
    std::map<std::string,uint64_t> objectiveClearTimes;
    std::map<std::string,uint64_t> objectiveCompleteTimes;
    std::map<std::string,AcquisitionTrace> acquisitionTraces;
    std::set<std::string> revoked;
    std::optional<Request> current;
    uint64_t admitted=0,admittedSteady=0;
    bool acceptanceUsed=false;
public:
    // Observation only: record an actual native COMPLETE status immediately
    // before the existing reward operation. Never grants or renews authority.
    bool RecordObjectiveComplete(uint64_t now,uint64_t quest,uint64_t group,
        std::string const& owner,bool complete)
    {
        if(!complete || !ObserveCurrent(now,quest,group,owner)) return false;
        objectiveCompleteTimes.emplace(owner,now); // First observation is immutable.
        return true;
    }
    uint64_t ObserveObjectiveCompleteAt(Request const& r) const
    {
        if(std::string(Observe(r))=="unobserved") return 0;
        auto found=objectiveCompleteTimes.find(r.commitment);
        return found==objectiveCompleteTimes.end()?0:found->second;
    }
    // Read-only current owner. Active() is deliberately not used by telemetry:
    // it can retire gameplay authority as a side effect.
    std::optional<Request> ObserveCurrent(uint64_t now,uint64_t quest,uint64_t group,std::string const& owner) const
    {
        if(!current||now<admitted||now>=current->expires||revoked.count(owner)||
            current->quest!=quest||current->group!=group||current->commitment!=owner)return {};
        return current;
    }
    uint64_t ObserveAdmittedSteady(uint64_t now,uint64_t quest,uint64_t group,std::string const& owner) const
    {
        return ObserveCurrent(now,quest,group,owner)?admittedSteady:0;
    }
    // Observation only. Exact current acquisition authority must already exist;
    // neither recording nor reading can admit, retire, renew or replay it.
    bool RecordAcquisition(uint64_t now,uint64_t quest,uint64_t group,std::string const& owner,
        AcquisitionStage stage,uint32_t giver=0,uint32_t entry=0,int32_t distanceMilli=-1)
    {
        if(!AcquisitionStageName(stage) || stage==AcquisitionStage::Admitted || !current || !current->acquire ||
            current->commitment!=owner || current->quest!=quest || current->group!=group ||
            now<admitted || now>=current->expires || revoked.count(owner) || acceptanceUsed ||
            distanceMilli < -1 || distanceMilli > 100000000 || ((giver==0)!=(entry==0)) ||
            (giver==0 && distanceMilli!=-1)) return false;
        auto found=acquisitionTraces.find(owner);
        if(found==acquisitionTraces.end() || now<found->second.observed || found->second.counts[7]) return false;
        auto& trace=found->second;
        trace.stage=stage;trace.observed=now;trace.giver=giver;trace.entry=entry;trace.distanceMilli=distanceMilli;
        auto& count=trace.counts[static_cast<std::size_t>(stage)];
        if(count<65535)++count;
        return true;
    }
    std::optional<AcquisitionTrace> ObserveAcquisition(Request const& r) const
    {
        if(!r.acquire || std::string(Observe(r))=="unobserved")return {};
        auto found=acquisitionTraces.find(r.commitment);
        return found==acquisitionTraces.end()?std::optional<AcquisitionTrace>{}:found->second;
    }
    // Diagnostic only, immediately before an existing objective clear. Never
    // retire, renew, revoke, restore or admit authority here. First cause wins.
    bool RecordObjectiveClear(uint64_t now,uint64_t quest,uint64_t group,std::string const& owner,ObjectiveClearCause cause)
    {
        auto reason=ObjectiveClearReason(cause);
        if(!reason || !current || current->commitment!=owner || current->quest!=quest ||
            current->group!=group || now<admitted || now>=current->expires || revoked.count(owner)) return false;
        if(retirementReasons.emplace(owner,reason).second) objectiveClearTimes.emplace(owner,now);
        return true;
    }
    uint64_t ObserveObjectiveClearAt(Request const& r) const
    {
        if(std::string(Observe(r))!="retired") return 0;
        auto found=objectiveClearTimes.find(r.commitment);
        return found==objectiveClearTimes.end()?0:found->second;
    }
    // Read-only evidence of exact native admission, not progress or completion.
    // Unknown includes rejected, undispatched and lost-session requests; do not
    // pretend to know which occurred. Seen receipts survive ordinary AI resets.
    char const* Observe(Request const& r) const
    {
        auto prior=seen.find(r.commitment);
        if(prior==seen.end() || prior->second.quest!=r.quest || prior->second.group!=r.group ||
            prior->second.expires!=r.expires || prior->second.acquire!=r.acquire) return "unobserved";
        if(revoked.count(r.commitment)) return "revoked";
        return current && current->commitment==r.commitment ? "admitted" : "retired";
    }
    // Exact-request, read-only diagnostic. First retirement remains frozen;
    // this is not an eligibility detail, progress receipt or retry permission.
    char const* ObserveRetirementReason(Request const& r) const
    {
        std::string const phase=Observe(r);
        if(phase=="unobserved") return "unknown";
        if(phase=="revoked") return "revoked";
        if(phase=="admitted") return "none";
        auto reason=retirementReasons.find(r.commitment);
        return reason==retirementReasons.end() ? "unknown" : reason->second;
    }
    // Tombstone the exact request even if its admission packet is still queued.
    // Cancelling an old request must never retire a different current owner.
    bool Revoke(Request const& r)
    {
        auto prior=seen.find(r.commitment);
        if(prior!=seen.end() && (prior->second.quest!=r.quest || prior->second.group!=r.group ||
            prior->second.expires!=r.expires || prior->second.acquire!=r.acquire)) return false;
        if(prior==seen.end() && seen.size()>=2048) return false;
        seen.emplace(r.commitment,r);revoked.insert(r.commitment);
        if(current && current->commitment==r.commitment) current.reset();
        return true;
    }
    bool AllowsAcceptance() const {return current && current->acquire && !acceptanceUsed;}
    void Accepted() {acceptanceUsed=true;}
    // Keep seen receipts: retiring an expired owner must not permit replay.
    bool RetireExpired(uint64_t now,uint64_t quest,uint64_t group,std::string const& owner)
    {
        auto prior=seen.find(owner);
        if(prior==seen.end() || prior->second.quest!=quest || prior->second.group!=group ||
            (current && current->commitment!=owner)) return false;
        if(now<prior->second.expires && (current || (!retirementReasons.count(owner) && !revoked.count(owner))))
            return false;
        retirementReasons.emplace(owner,"lease_expired");
        current.reset();
        return true;
    }
    bool Admit(Request const& r,uint64_t now,bool eligible,uint64_t quest,uint64_t group,std::string const& owner)
    {
        if(revoked.count(r.commitment)) return false;
        if(!eligible||r.quest!=quest||r.group!=group||r.commitment!=owner||now>=r.expires||r.expires-now>900000) return false;
        auto prior=seen.find(r.commitment);
        // Retries do not renew, replace or resurrect a lease.
        if(prior!=seen.end()) return current && current->commitment==r.commitment &&
            prior->second.quest==r.quest&&prior->second.group==r.group&&prior->second.expires==r.expires&&prior->second.acquire==r.acquire;
        if(seen.size()>=2048 || current) return false;
        seen.emplace(r.commitment,r);current=r;admitted=now;acceptanceUsed=false;
        admittedSteady=std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::steady_clock::now().time_since_epoch()).count();
        if(r.acquire){AcquisitionTrace trace;trace.observed=now;trace.counts[0]=1;acquisitionTraces.emplace(r.commitment,trace);}
        return true;
    }
    bool Active(uint64_t now,bool eligible,uint64_t quest,uint64_t group,std::string const& owner)
    {
        if(!current) return false;
        if(!eligible||now<admitted||now>=current->expires||quest!=current->quest||group!=current->group||owner!=current->commitment)
        {
            char const* reason=now<admitted ? "clock_regressed" : now>=current->expires ? "lease_expired" :
                quest!=current->quest ? "quest_changed" : group!=current->group ? "group_changed" :
                owner!=current->commitment ? "owner_changed" : "native_ineligible";
            retirementReasons.emplace(current->commitment,reason);
            current.reset();return false;
        }
        return true;
    }
};
}
