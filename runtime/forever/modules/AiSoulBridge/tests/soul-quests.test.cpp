// Standalone tests for the engine-free F6 owned quest core (AiSoulQuestCore.h).
// QuestAcquisition and QuestActivityLease are the 3.3.5 realm's
// runtime/native/quest-acquisition.test.cpp and quest-activity.test.cpp verbatim;
// the rest covers the cancellation ledger, the objective target predicate and the
// Forever glue (PlayerbotV2 focus clears, request texts, snapshots).
//
// Build (forever-dev container, staged tree with the patches applied):
//   g++ -std=c++20 -Wall -Wextra -Werror -I /src/src/modules/AiSoulBridge -I /src/src/modules/PlayerbotV2
//       soul-quests.test.cpp -o /tmp/soul-quests-test && /tmp/soul-quests-test

#include "AiSoulQuestCore.h"
#include "Bot/SoulQuestFocus.h"

#include <cassert>
#include <iostream>
#include <vector>

using namespace AiSoul;

namespace
{

void QuestAcquisition()
{
    using namespace QuestActivity;

    Request r{"11111111-1111-4111-8111-111111111111",21,0,20000,true};
    Lease lease;
    assert(!lease.RecordObjectiveComplete(10000,21,0,r.commitment,true));
    assert(lease.ObserveObjectiveCompleteAt(r)==0);
    assert(!lease.ObserveAcquisition(r));
    assert(!lease.RecordAcquisition(10000,21,0,r.commitment,AcquisitionStage::ActionEntered));
    assert(lease.Admit(r,10000,true,21,0,r.commitment));
    auto initial=lease.ObserveAcquisition(r);assert(initial);
    assert(initial->stage==AcquisitionStage::Admitted&&initial->observed==10000&&initial->counts[0]==1);
    assert(initial->counts[1]==0&&lease.AllowsAcceptance());
    for(int field=0;field<5;++field){
        auto wrong=r;
        if(field==0)wrong.quest++;
        if(field==1)wrong.group++;
        if(field==2)wrong.expires++;
        if(field==3)wrong.acquire=false;
        if(field==4)wrong.commitment="22222222-2222-4222-8222-222222222222";
        assert(!lease.ObserveAcquisition(wrong));
    }
    for(auto stage:{AcquisitionStage::ActionEntered,AcquisitionStage::GiverUnavailable,
        AcquisitionStage::ApproachRequested,AcquisitionStage::InteractionReady,
        AcquisitionStage::AcceptCalled,AcquisitionStage::AcceptRejected})
        assert(lease.RecordAcquisition(11000,21,0,r.commitment,stage,7,8,1234));
    auto trace=lease.ObserveAcquisition(r);assert(trace&&trace->giver==7&&trace->entry==8&&trace->distanceMilli==1234);
    for(int i=0;i<7;++i)assert(trace->counts[i]==1);
    assert(trace->counts[7]==0&&lease.AllowsAcceptance());
    assert(std::string(lease.Observe(r))=="admitted");
    // Wrong ownership, time, stage or malformed diagnostic cannot mutate authority or trace.
    assert(!lease.RecordAcquisition(11000,22,0,r.commitment,AcquisitionStage::ActionEntered));
    assert(!lease.RecordAcquisition(11000,21,1,r.commitment,AcquisitionStage::ActionEntered));
    assert(!lease.RecordAcquisition(11000,21,0,"other",AcquisitionStage::ActionEntered));
    for(auto now:{9999,10999,20000,20001})assert(!lease.RecordAcquisition(now,21,0,r.commitment,AcquisitionStage::ActionEntered));
    assert(!lease.RecordAcquisition(11000,21,0,r.commitment,AcquisitionStage::Admitted));
    assert(!lease.RecordAcquisition(11000,21,0,r.commitment,static_cast<AcquisitionStage>(99)));
    assert(!lease.RecordAcquisition(11000,21,0,r.commitment,AcquisitionStage::ActionEntered,0,8,1));
    assert(!lease.RecordAcquisition(11000,21,0,r.commitment,AcquisitionStage::ActionEntered,7,0,1));
    assert(!lease.RecordAcquisition(11000,21,0,r.commitment,AcquisitionStage::ActionEntered,0,0,1));
    assert(!lease.RecordAcquisition(11000,21,0,r.commitment,AcquisitionStage::ActionEntered,7,8,-2));
    assert(lease.ObserveAcquisition(r)->counts==trace->counts);
    assert(lease.Active(12000,true,21,0,r.commitment));
    assert(!lease.RecordObjectiveComplete(12000,21,0,r.commitment,false));
    assert(!lease.RecordObjectiveComplete(9999,21,0,r.commitment,true));
    assert(!lease.RecordObjectiveComplete(20000,21,0,r.commitment,true));
    assert(!lease.RecordObjectiveComplete(12000,22,0,r.commitment,true));
    assert(!lease.RecordObjectiveComplete(12000,21,1,r.commitment,true));
    assert(!lease.RecordObjectiveComplete(12000,21,0,"other",true));
    assert(lease.RecordObjectiveComplete(12000,21,0,r.commitment,true));
    assert(lease.RecordObjectiveComplete(12001,21,0,r.commitment,true));
    assert(lease.ObserveObjectiveCompleteAt(r)==12000);
    for(int field=0;field<5;++field){
        auto wrong=r;
        if(field==0)wrong.quest++;
        if(field==1)wrong.group++;
        if(field==2)wrong.expires++;
        if(field==3)wrong.acquire=false;
        if(field==4)wrong.commitment="22222222-2222-4222-8222-222222222222";
        assert(lease.ObserveObjectiveCompleteAt(wrong)==0);
    }
    assert(lease.RecordAcquisition(12001,21,0,r.commitment,AcquisitionStage::Accepted,7,8,2000));
    auto accepted=lease.ObserveAcquisition(r);assert(accepted->counts[7]==1);
    assert(lease.AllowsAcceptance()); // The diagnostic does not consume authority either.
    assert(!lease.RecordAcquisition(12002,21,0,r.commitment,AcquisitionStage::ActionEntered));
    lease.Accepted();assert(!lease.AllowsAcceptance());
    assert(!lease.Active(20000,true,21,0,r.commitment));
    assert(lease.ObserveAcquisition(r)->counts==accepted->counts);
    assert(!lease.Admit(r,12003,true,21,0,r.commitment));
    assert(lease.Revoke(r)&&std::string(lease.Observe(r))=="revoked");
    assert(lease.ObserveObjectiveCompleteAt(r)==12000);
    assert(!lease.RecordObjectiveComplete(12003,21,0,r.commitment,true));
    assert(lease.ObserveAcquisition(r)->counts==accepted->counts);
    assert(!lease.RecordAcquisition(12003,21,0,r.commitment,AcquisitionStage::AcceptCalled));
    Lease idle;assert(idle.Admit(r,10000,true,21,0,r.commitment));
    assert(idle.ObserveAcquisition(r)->stage==AcquisitionStage::Admitted);
    assert(idle.RetireExpired(20000,21,0,r.commitment));
    assert(idle.ObserveAcquisition(r)->counts[1]==0); // Distinguish never executed from a failed interaction.
    Lease held;r.acquire=false;assert(held.Admit(r,10000,true,21,0,r.commitment));
    assert(!held.ObserveAcquisition(r));
    assert(!held.RecordAcquisition(11000,21,0,r.commitment,AcquisitionStage::ActionEntered));
    Lease saturated;r.acquire=true;assert(saturated.Admit(r,10000,true,21,0,r.commitment));
    for(int i=0;i<65540;++i)assert(saturated.RecordAcquisition(11000,21,0,r.commitment,AcquisitionStage::ActionEntered));
    assert(saturated.ObserveAcquisition(r)->counts[1]==65535);
}

void QuestActivityLease()
{
    using namespace QuestActivity;

    std::string id="11111111-1111-4111-8111-111111111111";
    auto r=Parse("activity "+id+" 21 5 20000");assert(r);
    auto solo=Parse("activity "+id+" 21 0 20000");assert(solo&&solo->group==0);
    assert(!Parse("activity "+id+" 0 5 20000"));
    assert(!Parse("activity "+id+" 21 5 20000 extra"));
    assert(Selected("42,43",42)&&Selected("42,43",43));
    for(auto config:{"42","42,42","0,42","42,43,44","042,43"}) assert(!Selected(config,42));
    assert(!Selected(nullptr,42)&&!Selected("42,43",44));
    assert(LoadLimit(nullptr)==325&&LoadLimit("")==325&&LoadLimit("199")==325);
    assert(LoadLimit("325")==325&&LoadLimit("500")==500&&LoadLimit("501")==325);
    assert(LoadReady(228,304,325));
    assert(!LoadReady(0,304,325)&&!LoadReady(228,0,325));
    assert(!LoadReady(326,304,325)&&!LoadReady(228,326,325));
    Lease soloLease;
    assert(soloLease.Admit(*solo,10000,true,21,0,id));
    assert(soloLease.Active(11000,true,21,0,id));
    auto bad=*solo;bad.quest++;
    assert(!soloLease.Revoke(bad));
    assert(soloLease.Active(11000,true,21,0,id));
    assert(soloLease.Revoke(*solo));
    assert(soloLease.Revoke(*solo));
    assert(std::string(soloLease.Observe(*solo))=="revoked");
    assert(!soloLease.Active(11000,true,21,0,id));
    assert(!soloLease.Admit(*solo,11000,true,21,0,id));
    Lease pending;
    assert(pending.Revoke(*solo));
    assert(!pending.Admit(*solo,11000,true,21,0,id));
    auto replacement=*solo;replacement.commitment="33333333-3333-4333-8333-333333333333";
    assert(pending.Admit(replacement,11000,true,21,0,replacement.commitment));
    assert(pending.Revoke(*solo));
    assert(pending.Active(12000,true,21,0,replacement.commitment));
    Lease lease;
    assert(std::string(lease.Observe(*r))=="unobserved");
    assert(std::string(lease.ObserveRetirementReason(*r))=="unknown");
    assert(!lease.Admit(*r,10000,false,21,5,id));
    assert(!lease.Admit(*r,10000,true,22,5,id));
    assert(!lease.Admit(*r,10000,true,21,6,id));
    assert(!lease.Admit(*r,20000,true,21,5,id));
    auto far=*r;far.expires=910001;assert(!lease.Admit(far,10000,true,21,5,id));
    assert(lease.Admit(*r,10000,true,21,5,id));
    assert(std::string(lease.Observe(*r))=="admitted");
    assert(std::string(lease.ObserveRetirementReason(*r))=="none");
    for(int field=0;field<5;++field) {
        auto other=*r;
        if(field==0) other.quest++;
        if(field==1) other.group++;
        if(field==2) other.expires++;
        if(field==3) other.acquire=true;
        if(field==4) other.commitment="22222222-2222-4222-8222-222222222222";
        assert(std::string(lease.Observe(other))=="unobserved");
        assert(std::string(lease.ObserveRetirementReason(other))=="unknown");
    }
    assert(lease.Active(11000,true,21,5,id));
    assert(lease.Admit(*r,11000,true,21,5,id));
    auto changed=*r;changed.expires++;assert(!lease.Admit(changed,11000,true,21,5,id));
    assert(!lease.Active(20000,true,21,5,id));
    assert(std::string(lease.Observe(*r))=="retired");
    assert(std::string(lease.ObserveRetirementReason(*r))=="lease_expired");
    assert(!lease.Admit(*r,11000,true,21,5,id));
    char const* expected[]={"clock_regressed","native_ineligible","quest_changed","group_changed","owner_changed"};
    for(int mode=0;mode<5;++mode){
        Lease fault;assert(fault.Admit(*r,10000,true,21,5,id));
        assert(!fault.Active(mode==0?9999:11000,mode!=1,mode==2?22:21,mode==3?6:5,mode==4?"":id));
        assert(std::string(fault.ObserveRetirementReason(*r))==expected[mode]);
        assert(!fault.Active(12000,true,21,5,id));
        assert(std::string(fault.ObserveRetirementReason(*r))==expected[mode]);
        assert(!fault.Admit(*r,12000,true,21,5,id));
    }
    Lease deadline;assert(deadline.Admit(*r,10000,true,21,5,id));
    assert(!deadline.RetireExpired(19999,21,5,id));
    assert(std::string(deadline.ObserveRetirementReason(*r))=="none");
    assert(deadline.RetireExpired(20000,21,5,id));
    assert(std::string(deadline.ObserveRetirementReason(*r))=="lease_expired");
    assert(deadline.Revoke(*r));
    assert(std::string(deadline.ObserveRetirementReason(*r))=="revoked");
}

std::string const kCancel = "44444444-4444-4444-8444-444444444444";
std::string const kOwner  = "55555555-5555-4555-8555-555555555555";
std::string const kBoot   = "66666666-6666-4666-8666-666666666666";

void CancellationLedger()
{
    using namespace QuestControl;
    assert(Uuid(kCancel) && !Uuid("44444444-4444-4444-7444-444444444444") && !Uuid("44444444-4444-9444-8444-444444444444"));
    std::uint64_t n = 0;
    assert(Number("4294967295", n, 4294967295ULL) && n == 4294967295ULL);
    assert(!Number("4294967296", n, 4294967295ULL) && !Number("01", n, 9) && !Number("", n, 9));
    auto intent = QuestFamily::CancelIntent(kCancel, kOwner, kBoot, 3, 7, 101, 2, 21, 9, 10000, 40000);
    assert(intent && intent->identity == kCancel + " " + kOwner + " " + kBoot + " 3 7 101 2 21 9 10000 40000");
    // Expiry window at most 30 s, every id positive.
    assert(!QuestFamily::CancelIntent(kCancel, kOwner, kBoot, 3, 7, 101, 2, 21, 9, 10000, 40001));
    assert(!QuestFamily::CancelIntent(kCancel, kOwner, kBoot, 3, 7, 101, 2, 21, 0, 10000, 20000));
    assert(!QuestFamily::CancelIntent(kCancel, kOwner, kBoot, 3, 7, 101, 2, 21, 9, 10000, 10000));
    Ledger ledger;
    assert(ledger.Snapshot(0) == "format=native-quest-cancellation-v1 unavailable=1");
    int cleared = 0;
    auto clear = [&] { ++cleared; };
    // Stale, protected and group-changed requests are recorded but never clear.
    assert(!ledger.Cancel(*intent, 9999, false, 101, 9, 21, kOwner, clear) && ledger.latest->result == "stale");
    auto stale = QuestFamily::CancelIntent("44444444-4444-4444-8444-444444444445", kOwner, kBoot, 3, 7, 101, 2, 21, 9, 10000, 40000);
    assert(!ledger.Cancel(*stale, 12000, true, 101, 9, 21, kOwner, clear) && ledger.latest->result == "protected");
    auto group = QuestFamily::CancelIntent("44444444-4444-4444-8444-444444444446", kOwner, kBoot, 3, 7, 101, 2, 21, 9, 10000, 40000);
    assert(!ledger.Cancel(*group, 12000, false, 101, 8, 21, kOwner, clear) && ledger.latest->result == "group_changed");
    assert(cleared == 0 && !ledger.Revoked(kOwner));
    // A replay of a recorded operation returns the recorded result; a changed identity is refused.
    assert(!ledger.Cancel(*intent, 12000, false, 101, 9, 21, kOwner, clear) && ledger.latest->result == "stale");
    auto other = QuestFamily::CancelIntent("44444444-4444-4444-8444-444444444447", kOwner, kBoot, 3, 7, 101, 2, 21, 9, 10000, 40000);
    assert(ledger.Cancel(*other, 12000, false, 101, 9, 21, kOwner, clear) && ledger.latest->result == "cancelled");
    assert(cleared == 1 && ledger.Revoked(kOwner));
    assert(ledger.Cancel(*other, 13000, false, 101, 9, 0, "", clear) && cleared == 1);   // same identity: recorded receipt
    auto changed = QuestFamily::CancelIntent("44444444-4444-4444-8444-444444444447", kOwner, kBoot, 4, 7, 101, 2, 21, 9, 10000, 40000);
    assert(!ledger.Cancel(*changed, 13000, false, 101, 9, 0, "", clear) && ledger.latest->result == "identity_changed");
    // The focus is gone: a second operation for the same commitment and quest is already clear.
    auto again = QuestFamily::CancelIntent("44444444-4444-4444-8444-444444444448", kOwner, kBoot, 3, 7, 101, 2, 21, 9, 10000, 40000);
    assert(ledger.Cancel(*again, 13000, false, 101, 9, 0, "", clear) && ledger.latest->result == "already_clear" && cleared == 1);
    auto different = QuestFamily::CancelIntent("44444444-4444-4444-8444-444444444449", kOwner, kBoot, 3, 7, 101, 2, 22, 9, 10000, 40000);
    assert(!ledger.Cancel(*different, 13000, false, 101, 9, 21, "77777777-7777-4777-8777-777777777777", clear) &&
           ledger.latest->result == "different_objective");
    std::string const snapshot = ledger.Snapshot(21);
    assert(snapshot.rfind("format=native-quest-cancellation-v1 cancellation_id=44444444-4444-4444-8444-444444444449 ", 0) == 0);
    assert(snapshot.find(" result=different_objective tagged_focus_revoked=0 selected_quest_id=21") != std::string::npos);
}

struct FakeQuest
{
    std::int32_t  RequiredNpcOrGo[4] = { 0, 0, 0, 0 };
    std::uint32_t RequiredNpcOrGoCount[4] = { 0, 0, 0, 0 };
    std::uint32_t RequiredItemId[6] = { 0, 0, 0, 0, 0, 0 };
    std::uint32_t RequiredItemCount[6] = { 0, 0, 0, 0, 0, 0 };
};
struct FakeStatus
{
    std::uint32_t CreatureOrGOCount[4] = { 0, 0, 0, 0 };
    std::uint32_t ItemCount[6] = { 0, 0, 0, 0, 0, 0 };
};
struct FakeDrop { bool reference = false; std::uint32_t itemid = 0; };
struct FakeLoot { std::vector<FakeDrop const*> Entries; };

void OwnedTarget()
{
    using namespace OwnedQuestTarget;
    FakeQuest q;
    q.RequiredNpcOrGo[0] = 300; q.RequiredNpcOrGoCount[0] = 2;
    q.RequiredNpcOrGo[1] = -5;  q.RequiredNpcOrGoCount[1] = 1;   // a game object never makes a creature a target
    q.RequiredItemId[0] = 900;  q.RequiredItemCount[0] = 3;
    FakeStatus st;
    auto none = [](std::uint32_t, std::uint32_t) { return false; };
    auto drops = [](std::uint32_t item, std::uint32_t entry) { return item == 900 && entry == 301; };
    assert(Needed(q, st, 300, none) && !Needed(q, st, 5, none) && !Needed(q, st, 301, none) && Needed(q, st, 301, drops));
    st.CreatureOrGOCount[0] = 2; st.ItemCount[0] = 3;
    assert(!Needed(q, st, 300, drops) && !Needed(q, st, 301, drops));
    FakeDrop ref{ true, 900 }, real{ false, 900 };
    FakeLoot loot{ { &ref } };
    assert(!DropsItem(&loot, 900) && !DropsItem<FakeLoot>(nullptr, 900));
    loot.Entries.push_back(&real);
    assert(DropsItem(&loot, 900) && !DropsItem(&loot, 0));
    st.ItemCount[0] = 1;
    assert(CollectionIndex(q, st, &loot) == 4);
    // A scoped (soul-owned) body proactively fights only an active lease's needed targets; others keep XP grinding.
    assert(Proactive(true, true, true, false) && !Proactive(true, false, true, true) && !Proactive(true, true, false, true));
    assert(Proactive(false, false, false, true) && !Proactive(false, true, true, false));
}

void ForeverGlue()
{
    using namespace QuestFamily;
    using C = QuestActivity::ObjectiveClearCause;
    assert(!ClearCause(FocusClear::None, false));
    assert(*ClearCause(FocusClear::SpawnUnavailable, false) == C::SpawnUnavailable);
    assert(*ClearCause(FocusClear::RouteUnavailable, false) == C::ObjectivePoiUnavailable);
    assert(*ClearCause(FocusClear::Dropped, false) == C::ObjectivePoiUnavailable);
    assert(*ClearCause(FocusClear::NoProgress, false) == C::ObjectiveVisitNoProgress);
    assert(*ClearCause(FocusClear::SpawnUnavailable, true) == C::RewardPoiUnavailable);
    assert(*ClearCause(FocusClear::RouteUnavailable, true) == C::RewardPoiUnavailable);
    assert(*ClearCause(FocusClear::NoProgress, true) == C::RewardVisitNoProgress);
    // The PlayerbotV2 slot carries the same cause values.
    namespace SL = Playerbot::SoulLease;
    static_assert(std::uint8_t(SL::kFocusSpawnUnavailable) == std::uint8_t(FocusClear::SpawnUnavailable));
    static_assert(std::uint8_t(SL::kFocusRouteUnavailable) == std::uint8_t(FocusClear::RouteUnavailable));
    static_assert(std::uint8_t(SL::kFocusNoProgress) == std::uint8_t(FocusClear::NoProgress));
    static_assert(std::uint8_t(SL::kFocusDropped) == std::uint8_t(FocusClear::Dropped));
    std::string const id = "11111111-1111-4111-8111-111111111111";
    auto activity = ActivityRequest(false, id, 21, 0, 20000);
    assert(activity && !activity->acquire && RequestText(*activity) == "activity " + id + " 21 0 20000");
    auto acquire = ActivityRequest(true, id, 21, 0, 20000);
    assert(acquire && acquire->acquire && RequestText(*acquire) == "acquire " + id + " 21 0 20000");
    assert(!ActivityRequest(true, id, 21, 5, 20000));          // acquisition is solo only
    assert(!ActivityRequest(false, "not-a-uuid", 21, 0, 20000) && !ActivityRequest(false, id, 0, 0, 20000));
    assert(std::string(QuestStatusName(true, 1)) == "rewarded" && std::string(QuestStatusName(false, 1)) == "complete");
    assert(std::string(QuestStatusName(false, 3)) == "incomplete" && std::string(QuestStatusName(false, 0)) == "absent");
    assert(std::string(QuestStatusName(false, 5)) == "absent");
    assert(Snapshot(0, 0, 0, 7, true, false, "", 0) == "quest|map=0|instance=0|group=0|native=7|alive=1|combat=0|focus=none|focus_quest=0");
    assert(Snapshot(1, 2, 3, 4, false, true, id, 21) ==
           "quest|map=1|instance=2|group=3|native=4|alive=0|combat=1|focus=" + id + "|focus_quest=21");
}

void QuestFocus()
{
    namespace SL = Playerbot::SoulLease;
    SL::QuestFocus focus;
    assert(focus.quest() == 0 && !focus.acquire_open());
    focus.set(21, true);
    assert(focus.quest() == 21 && focus.acquire_open());
    // One acceptance: the offer stays visible until the accept succeeded, then the focus is held only.
    focus.note_accept(22, true);
    assert(focus.acquire_open() && focus.accepts() == 0);
    focus.note_stage(21, SL::kStageApproachRequested, 7, 8, 1234);
    focus.note_accept(21, false, 7, 8);
    assert(focus.acquire_open() && focus.accepts() == 1 && focus.rejects() == 1);
    focus.note_accept(21, true, 7, 8);
    assert(!focus.acquire_open() && focus.accepts() == 2);
    auto stages = focus.take_stages();
    assert(stages.size() == 5 && stages[0].stage == SL::kStageApproachRequested && stages[0].distance_milli == 1234);
    assert(stages[1].stage == SL::kStageAcceptCalled && stages[2].stage == SL::kStageAcceptRejected);
    assert(stages[3].stage == SL::kStageAcceptCalled && stages[4].stage == SL::kStageAccepted && stages[4].giver == 7);
    assert(stages[4].entry == 8 && stages[4].distance_milli == -1 && focus.take_stages().empty());
    // After the acceptance no step is recorded and no second accept counts.
    focus.note_stage(21, SL::kStageActionEntered, 0, 0, -1);
    focus.note_accept(21, true, 7, 8);
    assert(focus.take_stages().empty() && focus.accepts() == 2);
    // The first clear of the focus objective is kept; other quests never clear it.
    focus.note_cleared(22, SL::kFocusNoProgress);
    assert(focus.cleared().cause == SL::kFocusNone);
    focus.note_cleared(21, SL::kFocusNone);
    assert(focus.cleared().cause == SL::kFocusNone);
    focus.note_cleared(21, SL::kFocusRouteUnavailable);
    focus.note_cleared(21, SL::kFocusNoProgress);
    auto c = focus.cleared();
    assert(c.cause == SL::kFocusRouteUnavailable && c.at_ms > 0);
    focus.clear();
    assert(focus.quest() == 0 && focus.cleared().cause == SL::kFocusNone);
    focus.note_cleared(21, SL::kFocusNoProgress);
    assert(focus.cleared().cause == SL::kFocusNone);
    // The rules that work a focus; the classes a quest hold leaves open for them.
    for (char const* name : { "idle:autoact_dispatch", "idle:quest_turnin", "idle:quest_accept", "idle:quest_auto_accept",
                              "idle:pursue_quest_goal", "idle:far_same_map_travel", "idle:transport_ride" })
        assert(SL::FocusRunsIdleRule(name) && (SL::ClassOfIdleRule(name) & SL::kFocusOpen));
    for (char const* name : { "idle:walk_to_known_hub", "idle:wander_to_quest_hub", "idle:quest_abandon_unachievable",
                              "idle:quest_site_share", "idle:grind_roam", "idle:sight_pull", "idle:wander", "idle:rpg_city_trip",
                              "idle:taxi_discover", "idle:wq_accept", "idle:resolve_junk_quests" })
        assert(!SL::FocusRunsIdleRule(name) && (SL::ClassOfIdleRule(name) & SL::kFocusOpen));
    // Errands, social, queues and gathering stay held; loot and death recovery are never part of a quest hold.
    for (char const* name : { "idle:vendor_visit", "idle:town_duel", "idle:bg_port_accept", "idle:gather" })
        assert((SL::ClassOfIdleRule(name) & SL::kFocusOpen) == 0);
}

} // namespace

void CompleteReleasesNextAdmit()
{
    QuestActivity::Lease lease;
    auto r1 = QuestFamily::ActivityRequest(false, "11111111-1111-4111-8111-111111111111", 13, 0, 100000);
    auto r2 = QuestFamily::ActivityRequest(false, "22222222-2222-4222-8222-222222222222", 890, 0, 200000);
    assert(r1 && r2);
    assert(lease.Admit(*r1, 1000, true, 13, 0, r1->commitment));
    assert(std::string(lease.Observe(*r1)) == "admitted");
    // Before completion, second quest is blocked.
    assert(!lease.Admit(*r2, 2000, true, 890, 0, r2->commitment));
    // Completing r1 releases the active slot while preserving anti-replay on r1.
    assert(lease.Complete(*r1));
    assert(!lease.Admit(*r1, 2000, true, 13, 0, r1->commitment));
    assert(lease.Admit(*r2, 2000, true, 890, 0, r2->commitment));
    assert(std::string(lease.Observe(*r2)) == "admitted");
    // Belt-and-suspenders: RetireAnyExpired clears an expired active lease even without focus pointer.
    assert(!lease.RetireAnyExpired(199999));
    assert(lease.RetireAnyExpired(200000));
    auto r3 = QuestFamily::ActivityRequest(false, "33333333-3333-4333-8333-333333333333", 892, 0, 300000);
    assert(r3 && lease.Admit(*r3, 200001, true, 892, 0, r3->commitment));
}

int main()
{
    QuestAcquisition();
    QuestActivityLease();
    CancellationLedger();
    OwnedTarget();
    ForeverGlue();
    QuestFocus();
    CompleteReleasesNextAdmit();
    std::cout << "soul-quests: all tests passed\n";
    return 0;
}
