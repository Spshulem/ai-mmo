// Standalone tests for the engine-free soul-lease families:
//   PlayerbotV2 Bot/SoulLease.h (patch 0005): the commitment slot, fence, rule classes
//   AiSoulRecoveryCore.h: tick-load window, recovery fence, completion predicates, walking exit motor
//   AiSoulPartyCore.h: one self-departure ledger, human-party absence
// Ports the native assertions of the 3.3.5 realm's AiMmoInstanceExit / AiMmoPartyDeparture /
// AiMmoPartyAbsence (lua/tests/continuous_recovery_test.lua, continuous_party_departure_test.lua).
//
// Build (forever-dev container, staged tree with the patches applied):
//   g++ -std=c++20 -Wall -Wextra -Werror -I /src/src/modules/AiSoulBridge -I /src/src/modules/PlayerbotV2
//       soul-families.test.cpp -o /tmp/soul-families-test && /tmp/soul-families-test

#include "AiSoulPartyCore.h"
#include "AiSoulRecoveryCore.h"
#include "Bot/SoulLease.h"

#include <cassert>
#include <iostream>

using namespace AiSoul;
namespace SL = Playerbot::SoulLease;

namespace
{

void SoulLeaseSlot()
{
    SL::Slot slot;
    assert(slot.suppressed() == 0 && !slot.held());
    // The standing fence: objective choice only (3.3.5 `rpg do quest fence` = `-new rpg`); never the motor.
    slot.set_fence(SL::kFenceDefault | SL::kMotor);
    assert(slot.fence() == SL::kFenceDefault && slot.suppresses(SL::kQuest) && slot.suppresses(SL::kWander));
    assert(!slot.suppresses(SL::kLoot) && !slot.suppresses(SL::kRecovery) && !slot.suppresses(SL::kMotor));
    // One external commitment at a time; the holder's mask replaces the fence while held.
    assert(slot.acquire("lease-a", "return_home", SL::kLeaseDefault | SL::kMotor, 7) == SL::AcquireResult::Acquired);
    assert(slot.acquire("lease-a", "return_home", SL::kLeaseDefault, 8) == SL::AcquireResult::AlreadyHeld);
    assert(slot.acquire("lease-b", "leave_party", SL::kLeaseDefault, 8) == SL::AcquireResult::HeldByOther);
    assert(std::string(SL::AcquireResultName(SL::AcquireResult::HeldByOther)) == "soul_lease_held");
    assert(slot.suppresses(SL::kMotor) && slot.suppresses(SL::kRecovery) && slot.suppresses(SL::kQueue));
    auto hold = slot.query();
    assert(hold && hold->holder == "lease-a" && hold->reason == "return_home" && hold->since_ms == 7);
    assert(!slot.release("lease-b") && slot.held());   // only the holder releases
    assert(slot.release("lease-a") && !slot.held() && !slot.query());
    assert(slot.suppressed() == SL::kFenceDefault);      // back to the standing fence
    slot.clear_fence();
    assert(slot.suppressed() == 0);
    assert(slot.acquire("", "x", SL::kQuest, 0) == SL::AcquireResult::InvalidHolder);
    assert(slot.acquire("lease-c", "x", 0, 0) == SL::AcquireResult::InvalidHolder);
    assert(SL::ClassBit("owner_catch_up") == SL::kOwnerCatchUp && SL::ClassBit("nope") == 0);
    assert(SL::ClassList(SL::kQuest | SL::kMotor) == "quest,motor");
}

void IdleRuleClasses()
{
    using SL::ClassOfIdleRule;
    // Autonomous rules a soul's own decisions replace.
    assert(ClassOfIdleRule("idle:quest_accept") == SL::kQuest);
    assert(ClassOfIdleRule("idle:pursue_quest_goal") == SL::kQuest);
    assert(ClassOfIdleRule("idle:walk_to_known_hub") == SL::kQuest);
    assert(ClassOfIdleRule("idle:autoact_dispatch") & SL::kGrind);
    assert(ClassOfIdleRule("idle:autoact_dispatch") & SL::kTravel);
    assert(ClassOfIdleRule("idle:grind_roam") == SL::kGrind);
    assert(ClassOfIdleRule("idle:loot_drain") == SL::kLoot);
    assert(ClassOfIdleRule("idle:gather") == SL::kGather && ClassOfIdleRule("idle:gather_detour") == SL::kGather);
    assert(ClassOfIdleRule("idle:gathering") == SL::kWander);   // a campfire gathering, not a herb node
    assert(ClassOfIdleRule("idle:ah_post_surplus") == SL::kErrand && ClassOfIdleRule("idle:mail_drain") == SL::kErrand);
    assert(ClassOfIdleRule("idle:guild_bank_deposit_money") == SL::kErrand);
    assert(ClassOfIdleRule("idle:town_duel") == SL::kSocial && ClassOfIdleRule("idle:gate_duel") == SL::kSocial);
    assert(ClassOfIdleRule("idle:group_invite_accept") == SL::kSocial);
    assert(ClassOfIdleRule("idle:bg_port_accept") == SL::kQueue && ClassOfIdleRule("idle:dungeon_loop_requeue") == SL::kQueue);
    assert(ClassOfIdleRule("idle:homebind") == SL::kRecovery);
    assert(ClassOfIdleRule("idle:far_same_map_travel") == SL::kTravel);
    assert(ClassOfIdleRule("idle:rejoin_group_instance") == SL::kOwnerCatchUp);
    assert(ClassOfIdleRule("idle:town_errand") == SL::kWander && ClassOfIdleRule("idle:rpg_visit") == SL::kWander);
    // Survival, upkeep, owner orders, rolls and group play are never suppressed.
    for (char const* name : { "idle:flee_hazard", "idle:surface_to_breathe", "idle:ooc_eat_food", "idle:self_buff", "idle:ooc_rez",
                              "idle:owner_stay", "idle:loot_roll", "idle:dungeon_dispatch", "idle:bg_dispatch", "idle:watchdog_escape",
                              "idle:classic_blessings", "idle:auto_equip", "idle:kind_heal", "idle:party_follow" })
        assert(ClassOfIdleRule(name) == 0);
    assert(ClassOfIdleRule("idle:lfg_proposal_accept") == SL::kQueue);
}

void TickWindow()
{
    Recovery::WorldTickWindow w;
    assert(!w.LoadReady());   // no tick observed yet
    for (int i = 0; i < 100; ++i)
        w.Add(50);
    assert(w.LoadReady() && w.Percentile(95) == 50);
    for (int i = 0; i < 10; ++i)
        w.Add(2000);
    assert(!w.LoadReady());   // last tick > 1 s
    w.Add(100);
    assert(w.Percentile(95) == 2000 && !w.LoadReady());   // p95 > 1.5 s
    for (int i = 0; i < 600; ++i)
        w.Add(40);
    assert(w.LoadReady());    // the window keeps the last 500 ticks
}

Recovery::State Dungeon()
{
    Recovery::State s;
    s.map_id = 189;
    s.instance_id = 321;
    s.generation = 2;
    s.native_generation = 7;
    s.home_map_id = 0;
    s.in_dungeon = true;
    s.can_return_home = true;
    s.exit = Recovery::Exit{ 9, 0, 100.0f };
    return s;
}

void RecoveryPredicates()
{
    Recovery::State s = Dungeon();
    std::string const home = Recovery::Snapshot(s, "return_home");
    std::string const walk = Recovery::Snapshot(s, "leave_instance");
    assert(home.find("can_return_home=1") != std::string::npos && home.find("exit=") == std::string::npos);
    assert(walk.find("exit=9>0") != std::string::npos && walk.find("can_return_home") == std::string::npos);
    s.exit->distance_yards = 50.0f;   // walking closer does not change the fence
    assert(Recovery::Snapshot(s, "leave_instance") == walk);
    s.grouped = true;
    assert(Recovery::Snapshot(s, "return_home") != home);   // joining a group changes it
    s = Dungeon();

    // return_home: a successful dispatch is not arrival; only being home, out of the instance and ungrouped is.
    assert(!Recovery::ReturnHomeCompleted(s, 0));
    s.map_id = 0; s.instance_id = 0; s.in_dungeon = false; s.at_home = true; s.can_return_home = false;
    assert(Recovery::ReturnHomeCompleted(s, 0));
    assert(!Recovery::ReturnHomeCompleted(s, 1));   // the origin's home map
    s.grouped = true;
    assert(!Recovery::ReturnHomeCompleted(s, 0));

    // leave_instance: a changed map alone cannot prove the exit; neither can a crossing receipt.
    s = Dungeon();
    s.map_id = 0; s.instance_id = 0; s.in_dungeon = false;
    assert(!Recovery::LeaveInstanceCompleted(s, "L", 9, 0));
    s.exit_receipt = Recovery::ExitReceipt{ "L", "crossing", 9, 0 };
    assert(!Recovery::LeaveInstanceCompleted(s, "L", 9, 0));
    s.exit_receipt->phase = "completed";
    assert(Recovery::LeaveInstanceCompleted(s, "L", 9, 0));
    assert(!Recovery::LeaveInstanceCompleted(s, "other", 9, 0));
    assert(!Recovery::LeaveInstanceCompleted(s, "L", 10, 0));
}

void ExitMotor()
{
    using Recovery::ExitAction;
    Recovery::ExitLease lease;
    lease.id = "L";
    lease.phase = "walking";
    lease.map = 189;
    lease.instance = 321;
    lease.trigger = 9;
    lease.destination = 0;
    lease.native_generation = 7;
    lease.expires = 300'000;
    lease.progress_at = 0;
    Recovery::ExitView v;
    v.native_generation = 7;
    v.safe = true;
    v.map = 189;
    v.instance = 321;
    v.trigger_valid = true;

    v.now = 1000;
    assert(Recovery::DriveStep(lease, v) == ExitAction::Segment && lease.segments == 1);   // standing: walk a segment
    v.moving = true;
    v.x = 10;
    v.now = 2000;
    assert(Recovery::DriveStep(lease, v) == ExitAction::Wait && lease.progress_at == 2000);
    v.now = 2000 + 60'001;
    assert(Recovery::DriveStep(lease, v) == ExitAction::Failed && lease.phase == "failed");   // no progress for 60 s

    lease.phase = "walking";
    lease.progress_at = 70'000;
    lease.segments = 0;
    v.now = 70'000;
    v.in_trigger = true;
    assert(Recovery::DriveStep(lease, v) == ExitAction::Cross && lease.phase == "crossing");
    v.teleporting = true;
    assert(Recovery::DriveStep(lease, v) == ExitAction::Wait);
    v.teleporting = false;
    v.map = 0;
    v.instance = 0;
    assert(Recovery::DriveStep(lease, v) == ExitAction::Completed && lease.phase == "completed");   // only the map transition
    assert(Recovery::DriveStep(lease, v) == ExitAction::Idle);

    // crossing that never transitions fails after 10 s; a relog or an unsafe body fails at once
    lease.phase = "crossing";
    lease.trigger_at = 70'000;
    v.map = 189; v.instance = 321;
    v.now = 80'001;
    assert(Recovery::DriveStep(lease, v) == ExitAction::Failed);
    lease.phase = "walking";
    v.native_generation = 8;
    assert(Recovery::DriveStep(lease, v) == ExitAction::Failed);
    lease.phase = "walking";
    v.native_generation = 7;
    v.safe = false;
    assert(Recovery::DriveStep(lease, v) == ExitAction::Failed);
    lease.phase = "walking";
    v.safe = true;
    v.now = 300'000;
    assert(Recovery::DriveStep(lease, v) == ExitAction::Failed);   // the finite lease
    lease.phase = "walking";
    lease.expires = 900'000;
    lease.progress_at = 300'000;
    v.in_trigger = false;
    v.moving = false;
    lease.segments = Recovery::kExitMaxSegments;
    assert(Recovery::DriveStep(lease, v) == ExitAction::Failed);   // 32 segments at most
}

void PartyDeparture()
{
    Party::Ledger ledger;
    Party::Request r;
    r.lease = "00000000-0000-4000-8000-000000000001";
    r.boot = "11111111-1111-4111-8111-111111111111";
    r.body = 101; r.group = 55; r.map = 0; r.instance = 0; r.phase = 0; r.members = 5; r.generation = 9;
    r.expires = 1'030'000;
    std::uint64_t const now = 1'000'000;
    assert(ledger.CanAdmit(r, now));
    Party::Request bad = r;
    bad.expires = now + 30'001;
    assert(!ledger.CanAdmit(bad, now));   // 30 s at most
    bad = r;
    bad.members = 2;
    assert(!ledger.CanAdmit(bad, now));   // a departure never ends the group
    bad = r;
    bad.lease = "not-a-uuid";
    assert(!ledger.CanAdmit(bad, now));
    assert(ledger.Admit(r, now));
    assert(!ledger.Admit(r, now));        // one-shot: consumed
    for (std::uint32_t peer : { 102u, 103u, 104u, 105u })
        ledger.retainedPeers.insert(peer);
    ledger.Finish(now + 50, 9, 0, 0, 0, true, true, 4, 1, 2, 3);
    assert(ledger.phase == "completed" && ledger.reason == "native_self_departure" && ledger.departedAt == now + 50);
    assert(!ledger.CanAdmit(r, now));     // the same lease never again

    Party::Ledger peersLost;
    Party::Request r2 = r;
    r2.lease = "00000000-0000-4000-8000-000000000002";
    assert(peersLost.Admit(r2, now));
    peersLost.Finish(now + 10, 9, 0, 0, 0, true, false, 4);
    assert(peersLost.phase == "failed" && peersLost.reason == "native_self_departure_unconfirmed");
    Party::Ledger late;
    assert(late.Admit(r2, now));
    late.Finish(r2.expires, 9, 0, 0, 0, true, true, 4);
    assert(late.phase == "failed");       // after the deadline
    Party::Ledger relogged;
    assert(relogged.Admit(r2, now));
    relogged.Finish(now + 10, 10, 0, 0, 0, true, true, 4);
    assert(relogged.phase == "failed");
}

void PartyAbsence()
{
    Party::Absence a;
    // a live human's group is never left; distance never counts
    assert(!a.Update(55, 100, true, true, true, true) && !a.waiting);
    assert(!a.Update(55, 100, true, true, false, true) && a.waiting);
    assert(!a.Update(55, 399, true, true, false, true));
    assert(a.Update(55, 400, true, true, false, true));      // five minutes with every human offline
    assert(!a.Update(55, 410, true, true, false, true));     // retry at most every 30 s
    assert(a.Update(55, 430, true, true, false, true));
    assert(!a.Update(55, 431, true, true, true, true) && !a.waiting);   // the human came back: reset
    assert(!a.Update(55, 432, true, true, false, false));
    assert(!a.Update(55, 800, true, true, false, false));    // unsafe (fighting) never leaves
    assert(a.Update(55, 801, true, true, false, true));
    assert(!a.Update(56, 802, true, true, false, true));     // another party starts over
    assert(!a.Update(0, 803, true, true, false, true) && !a.waiting);
    assert(!a.Update(55, 900, true, false, false, true));    // no human member: not this rule
}

} // namespace

int main()
{
    SoulLeaseSlot();
    IdleRuleClasses();
    TickWindow();
    RecoveryPredicates();
    ExitMotor();
    PartyDeparture();
    PartyAbsence();
    std::cout << "soul families: ok\n";
    return 0;
}
