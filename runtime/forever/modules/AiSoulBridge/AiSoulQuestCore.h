// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulQuestCore - engine-free part of the F6 owned quest family. A verbatim
// port of the 3.3.5 realm's runtime/native headers:
//
//   AiMmoQuestControl.h      QuestControl     cancellation intents and the per-bot cancellation ledger
//   AiMmoQuestActivity.h     QuestActivity    exact lease admission, retirement reasons, acquisition trace,
//                                             objective-complete / objective-clear observations
//   AiMmoOwnedQuestTarget.h  OwnedQuestTarget the objective target predicate of a soul-owned quest
//
// On 3.3.5 one Lease and one Ledger live on each PlayerbotAI; on Forever
// AiSoulQuest.cpp keeps one per PlayerbotV2 BotAI instance (body guid + native
// generation), so they are bounded by the same body lifetime. No TrinityCore
// includes: tests/soul-quests.test.cpp builds it standalone.

#pragma once

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdint>
#include <iterator>
#include <map>
#include <optional>
#include <set>
#include <sstream>
#include <string>

namespace AiSoul
{

// Owning world thread only (the 3.3.5 owning AI thread). A bot lifetime bounds the ledger.
// Owning AI thread only. These records must never be read from a TCP worker.
// A bot lifetime bounds the ledger; destroying it also destroys queued work.
namespace QuestControl
{
struct Intent
{
    std::string cancellation, commitment, boot;
    uint64_t version=0, soul=0, guid=0, generation=0, quest=0, group=0, issued=0, expires=0;
    std::string identity;
};
inline bool Uuid(std::string const& value)
{
    if (value.size()!=36 || value[14]<'1' || value[14]>'8' || std::string("89ab").find(value[19])==std::string::npos) return false;
    for (size_t i=0;i<value.size();++i)
    {
        bool dash=i==8||i==13||i==18||i==23;
        char c=value[i];
        if (dash ? c!='-' : !((c>='0'&&c<='9')||(c>='a'&&c<='f'))) return false;
    }
    return true;
}
inline bool Number(std::string const& value,uint64_t& out,uint64_t max)
{
    if (value.empty() || value.size()>16 || (value.size()>1 && value[0]=='0')) return false;
    out=0;
    for (char c:value)
    {
        if(c<'0'||c>'9'||out>(max-static_cast<unsigned>(c-'0'))/10) return false;
        out=out*10+static_cast<unsigned>(c-'0');
    }
    return out<=max;
}
inline std::optional<Intent> Parse(std::string const& text)
{
    if (text.size()>512) return {};
    std::istringstream in(text);
    std::string verb,extra,values[8]; Intent i;
    if (!(in>>verb>>i.cancellation>>i.commitment>>i.boot) || verb!="cancel" ||
        !Uuid(i.cancellation)||!Uuid(i.commitment)||!Uuid(i.boot)) return {};
    for(auto& value:values) if(!(in>>value)) return {};
    if(in>>extra) return {};
    constexpr uint64_t safe=9007199254740991ULL, u32=4294967295ULL;
    if(!Number(values[0],i.version,safe)||!Number(values[1],i.soul,u32)||!Number(values[2],i.guid,u32)||
       !Number(values[3],i.generation,safe)||!Number(values[4],i.quest,u32)||!Number(values[5],i.group,u32)||
       !Number(values[6],i.issued,safe)||!Number(values[7],i.expires,safe)||
       !i.soul||!i.guid||!i.quest||!i.group||!i.issued||i.expires<=i.issued||i.expires-i.issued>30000) return {};
    // Canonical identity makes an operation ID immutable even across retries.
    std::ostringstream identity;
    identity<<i.cancellation<<' '<<i.commitment<<' '<<i.boot;
    for(auto const& value:values) identity<<' '<<value;
    i.identity=identity.str(); return i;
}
struct Receipt { Intent intent; uint64_t observed=0; std::string result; bool revoked=false; };
class Ledger
{
    std::map<std::string,Receipt> operations;
    std::map<std::string,uint64_t> revoked;
public:
    std::optional<Receipt> latest;
    bool Revoked(std::string const& commitment) const { return revoked.count(commitment)!=0; }
    template<class Clear>
    bool Cancel(Intent const& i,uint64_t now,bool protectedActor,uint64_t guid,uint64_t group,
                uint64_t selectedQuest,std::string const& selectedCommitment,Clear clear)
    {
        auto prior=operations.find(i.cancellation);
        if(prior!=operations.end())
        {
            if(prior->second.intent.identity==i.identity) { latest=prior->second;return latest->revoked; }
            latest=Receipt{i,now,"identity_changed",false};return false;
        }
        std::string result;
        if(now<i.issued||now>i.expires) result="stale";
        else if(protectedActor||guid!=i.guid) result="protected";
        else if(group!=i.group) result="group_changed";
        else if(operations.size()>=128) result="capacity";
        else if(selectedQuest==i.quest && selectedCommitment==i.commitment) result="cancelled";
        else if(selectedQuest==0 && selectedCommitment.empty() && revoked.count(i.commitment) && revoked.at(i.commitment)==i.quest) result="already_clear";
        else result="different_objective";
        bool ok=result=="cancelled"||result=="already_clear";
        // Never evict tombstones: queued tagged commands must stay revoked.
        if(ok) { revoked[i.commitment]=i.quest; if(result=="cancelled") clear(); }
        latest=Receipt{i,now,result,ok};
        if(operations.size()<128) operations.emplace(i.cancellation,*latest);
        return ok;
    }
    std::string Snapshot(uint64_t selectedQuest) const
    {
        if(!latest) return "format=native-quest-cancellation-v1 unavailable=1";
        auto const& r=*latest;auto const& i=r.intent;std::ostringstream out;
        out<<"format=native-quest-cancellation-v1 cancellation_id="<<i.cancellation<<" commitment_id="<<i.commitment
           <<" boot_id="<<i.boot<<" expected_version="<<i.version<<" soul_id="<<i.soul<<" character_guid="<<i.guid
           <<" generation="<<i.generation<<" quest_id="<<i.quest<<" group_id="<<i.group<<" observed_ms="<<r.observed
           <<" result="<<r.result<<" tagged_focus_revoked="<<r.revoked<<" selected_quest_id="<<selectedQuest;
        return out.str();
    }
};
}

namespace QuestActivity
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
    if(!(in>>verb>>r.commitment>>q>>g>>e)||in>>extra||(verb!="activity"&&verb!="acquire")||!QuestControl::Uuid(r.commitment)) return {};
    if(!QuestControl::Number(q,r.quest,4294967295ULL)||!r.quest||
       !QuestControl::Number(g,r.group,4294967295ULL)||
       !QuestControl::Number(e,r.expires,9007199254740991ULL)) return {};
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
        QuestControl::Number(value.substr(0,comma),a,4294967295ULL)&&a&&
        QuestControl::Number(value.substr(comma+1),b,4294967295ULL)&&b&&a!=b&&(guid==a||guid==b);
}
inline uint64_t LoadLimit(char const* config)
{
    uint64_t value=0;
    return config && QuestControl::Number(config,value,500) && value>=200 ? value : 325;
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
    // Release a rewarded quest's active slot so the actor can admit subsequent quests while keeping seen anti-replay.
    bool Complete(Request const& r)
    {
        if(!current || current->commitment!=r.commitment || current->quest!=r.quest ||
            current->group!=r.group || current->expires!=r.expires || current->acquire!=r.acquire) return false;
        retirementReasons.emplace(r.commitment,"quest_rewarded");
        current.reset();
        return true;
    }
    // Retire any expired active lease even if the focus pointer was already cleared.
    bool RetireAnyExpired(uint64_t now)
    {
        if(!current || now<current->expires) return false;
        retirementReasons.emplace(current->commitment,"lease_expired");
        current.reset();
        return true;
    }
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

namespace OwnedQuestTarget
{
// Pure objective matching. Native callers retain lease, target safety and
// self-defense checks; XP value alone cannot expand a soul's approved scope.
template<class Quest, class Status, class Sources>
bool Needed(Quest const& quest, Status const& status, uint32_t entry, Sources&& sources)
{
    for (std::size_t i=0; i<std::size(quest.RequiredNpcOrGo); ++i)
        if (quest.RequiredNpcOrGo[i]>0 && uint32_t(quest.RequiredNpcOrGo[i])==entry &&
            quest.RequiredNpcOrGoCount[i]>status.CreatureOrGOCount[i]) return true;
    for (std::size_t i=0; i<std::size(quest.RequiredItemId); ++i)
    {
        if (!quest.RequiredItemId[i] || quest.RequiredItemCount[i]<=status.ItemCount[i]) continue;
        if (sources(quest.RequiredItemId[i],entry)) return true;
    }
    return false;
}
// Inspect the candidate's immutable native loot template directly. The legacy
// global-value accessor owns temporary contexts and cannot safely be used here.
template<class Loot>
bool DropsItem(Loot const* loot, uint32_t item)
{
    if (!loot || !item) return false;
    for (auto const* drop : loot->Entries)
        if (drop && !drop->reference && drop->itemid==item) return true;
    return false;
}
inline bool Proactive(bool scoped, bool active, bool needed, bool xp)
{
    return scoped ? active && needed : xp;
}
template<class Quest, class Status, class Loot>
int CollectionIndex(Quest const& quest, Status const& status, Loot const* loot)
{
    for (std::size_t i=0; i<std::size(quest.RequiredItemId); ++i)
        if (quest.RequiredItemCount[i]>status.ItemCount[i] && DropsItem(loot,quest.RequiredItemId[i]))
            return int(std::size(quest.RequiredNpcOrGo)+i);
    return -1;
}
}

// ---------- Forever glue (engine-free) ----------------------------------------

namespace QuestFamily
{

// Why PlayerbotV2 gave up the focus objective (Bot/SoulLease.h FocusClear, patch 0006): the stuck tracks of
// BotAI::note_obj_observed (scan miss, NoPath, ~5 min without progress), the route blacklists (wedged path without a
// travel route, a pursue walk that never closes, the population leash, a death hotspot, the wedge watchdog) and an
// unstick goal drop.
enum class FocusClear : std::uint8_t { None = 0, SpawnUnavailable = 1, RouteUnavailable = 2, NoProgress = 3, Dropped = 4 };

/**
 * The 3.3.5 objective-clear cause for a PlayerbotV2 focus clear. `rewardStage` is true when the quest was already
 * complete (the clear was on the walk to the finisher): 3.3.5's DoCompletedQuest records the reward_* variants there.
 */
inline std::optional<QuestActivity::ObjectiveClearCause> ClearCause(FocusClear clear, bool rewardStage)
{
    using C = QuestActivity::ObjectiveClearCause;
    switch (clear)
    {
        case FocusClear::SpawnUnavailable: return rewardStage ? C::RewardPoiUnavailable : C::SpawnUnavailable;
        case FocusClear::RouteUnavailable:
        case FocusClear::Dropped:          return rewardStage ? C::RewardPoiUnavailable : C::ObjectivePoiUnavailable;
        case FocusClear::NoProgress:       return rewardStage ? C::RewardVisitNoProgress : C::ObjectiveVisitNoProgress;
        case FocusClear::None:             break;
    }
    return std::nullopt;
}

/** The 3.3.5 `rpg do quest activity|acquire <lease> <quest> <group> <expires>` text, validated by QuestActivity::Parse. */
inline std::optional<QuestActivity::Request> ActivityRequest(bool acquire, std::string const& lease, std::uint64_t quest,
                                                             std::uint64_t group, std::uint64_t expires)
{
    return QuestActivity::Parse(std::string(acquire ? "acquire " : "activity ") + lease + " " + std::to_string(quest) + " " +
                                std::to_string(group) + " " + std::to_string(expires));
}

/** The command ReadOwnedQuestExecution / RevokeOwnedQuestExecution take (`activity|acquire lease quest 0 expires`). */
inline std::string RequestText(QuestActivity::Request const& r)
{
    return std::string(r.acquire ? "acquire " : "activity ") + r.commitment + " " + std::to_string(r.quest) + " " +
           std::to_string(r.group) + " " + std::to_string(r.expires);
}

/** quest_status of 12_quest_execution.lua / 14_quest_abandonment.lua (`rewarded|complete|incomplete|absent`). */
inline char const* QuestStatusName(bool rewarded, std::uint32_t status)
{
    // TrinityCore QuestStatus: NONE 0, COMPLETE 1, INCOMPLETE 3, FAILED 5 (the 3.3.5 GetQuestStatus values).
    return rewarded ? "rewarded" : status == 1 ? "complete" : status == 3 ? "incomplete" : "absent";
}

/**
 * Canonical quest_snapshot fence string (same format on both realms): the body scope and the exact quest-log facts a
 * claim was made on. `focus` is the body's current owned commitment ("none").
 */
inline std::string Snapshot(std::uint32_t map, std::uint32_t instance, std::uint64_t group, std::uint64_t native,
                            bool alive, bool combat, std::string const& focus, std::uint32_t focusQuest)
{
    return "quest|map=" + std::to_string(map) + "|instance=" + std::to_string(instance) + "|group=" + std::to_string(group) +
           "|native=" + std::to_string(native) + "|alive=" + (alive ? "1" : "0") + "|combat=" + (combat ? "1" : "0") +
           "|focus=" + (focus.empty() ? std::string("none") : focus) + "|focus_quest=" + std::to_string(focusQuest);
}

/** AiMmoQuestControl::Parse input from the quest_cancel lease params (the 3.3.5 whisper text). */
inline std::optional<QuestControl::Intent> CancelIntent(std::string const& cancellation, std::string const& commitment,
    std::string const& boot, std::uint64_t version, std::uint64_t soul, std::uint64_t guid, std::uint64_t generation,
    std::uint64_t quest, std::uint64_t group, std::uint64_t issued, std::uint64_t expires)
{
    std::ostringstream text;
    text << "cancel " << cancellation << ' ' << commitment << ' ' << boot << ' ' << version << ' ' << soul << ' ' << guid
         << ' ' << generation << ' ' << quest << ' ' << group << ' ' << issued << ' ' << expires;
    return QuestControl::Parse(text.str());
}

} // namespace QuestFamily

} // namespace AiSoul
