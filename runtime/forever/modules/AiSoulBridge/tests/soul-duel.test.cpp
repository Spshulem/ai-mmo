// Standalone tests for the engine-free continuous duel family (AiSoulDuelCore.h, F17). Ports the native assertions of
// the 3.3.5 realm's scripts/test-continuous-duel-lease.cpp (ledger, cohort, boot), scripts/test-continuous-duel-receipts.py
// (exact-pair request/start/damage/end receipts) and scripts/test-native-duel-time.py (duel cast/melee timing binding),
// plus the paired motor (AiMmoContinuousDuelNative.h Drive) and the soul-lease `social` exclusion (patch 0008).
//
// Build (forever-dev container, staged tree with the patches applied):
//   g++ -std=c++20 -Wall -Wextra -Werror -I /src/src/modules/AiSoulBridge -I /src/src/modules/PlayerbotV2
//       soul-duel.test.cpp -o /tmp/soul-duel-test && /tmp/soul-duel-test

#include "AiSoulDuelCore.h"
#include "Bot/SoulLease.h"

#include <cassert>
#include <iostream>

using namespace AiSoul::DuelCore;
namespace SL = Playerbot::SoulLease;

namespace
{

char const* kBoot = "00000000-0000-4000-8000-000000000004";

Request request(std::uint32_t body, std::uint32_t peer, bool second = false)
{
    return { "00000000-0000-4000-8000-000000000001",
             second ? "00000000-0000-4000-8000-000000000003" : "00000000-0000-4000-8000-000000000002",
             second ? "00000000-0000-4000-8000-000000000002" : "00000000-0000-4000-8000-000000000003",
             kBoot, body, peer, 0, 1, 1, std::uint64_t(body + 10), std::uint64_t(peer + 10), 10000 };
}

void start(Ledger& a, Ledger& b)
{
    assert(a.Admit(request(1, 2), 100, true));
    assert(b.Admit(request(2, 1, true), 100, true));
    assert(CurrentPair(a, b, 200, 11, 12, 0, 0, 1, 1));
    RequestedPair(a, b, 200, 1000);
    StartedPair(a, b, 3200, 5000);
    assert(a.phase == "started" && b.phase == "started");
}

// scripts/test-continuous-duel-lease.cpp
void LeaseLedger()
{
    Boot boot;
    assert(!boot.Bind("invalid")); assert(!boot.Matches(request(1, 2).boot));
    assert(boot.Bind(request(1, 2).boot)); assert(boot.Matches(request(1, 2).boot));
    assert(boot.Bind("00000000-0000-4000-8000-000000000005")); assert(!boot.Matches(request(1, 2).boot));
    std::string cohort;
    for (unsigned id = 1; id <= 100; ++id) cohort += (id == 1 ? "" : ",") + std::to_string(id);
    auto const parse = [](char const* text) { return AiSoul::ChatCore::ParseCohort(text, 100); };
    assert(parse(cohort.c_str()).size() == 100 && !parse(cohort.c_str()).count(101));
    for (auto const& text : { std::string("1,2"), cohort + ",100", cohort + ",101", cohort + ",", "0," + cohort,
                              "4294967296," + cohort, "x," + cohort })
        assert(parse(text.c_str()).empty());
    assert(parse(nullptr).empty());

    Ledger a, b;
    assert(!a.Admit(request(1, 2), 100, false));
    auto r = request(1, 2); r.peer = 1; assert(!a.Admit(r, 100, true));
    r = request(1, 2); r.peerLease = r.lease; assert(!a.Admit(r, 100, true));
    r = request(1, 2); r.generation = 0; assert(!a.Admit(r, 100, true));
    r = request(1, 2); r.peerPhase = 2; assert(!a.Admit(r, 100, true));
    r = request(1, 2); r.expires = 120101; assert(!a.Admit(r, 100, true));
    r = request(1, 2); r.expires = 100; assert(!a.Admit(r, 100, true));
    r = request(1, 2); r.boot = "old"; assert(!a.Admit(r, 100, true));
    start(a, b);
    assert(!CurrentPair(a, b, 99, 11, 12, 0, 0, 1, 1));
    assert(!CurrentPair(a, b, 10000, 11, 12, 0, 0, 1, 1));
    assert(!CurrentPair(a, b, 4000, 13, 12, 0, 0, 1, 1));
    assert(!CurrentPair(a, b, 4000, 11, 13, 0, 0, 1, 1));
    assert(!CurrentPair(a, b, 4000, 11, 12, 1, 0, 1, 1));
    assert(!CurrentPair(a, b, 4000, 11, 12, 0, 0, 3, 1));
    // A native WON receipt also covers surrender. It is not a fought duel win.
    EndPair(a, b, 4000, 1, 1); assert(a.phase == "failed" && !a.damageFinish);
    assert(!a.Admit(request(1, 2), 4100, true));  // Terminal lease cannot replay.
    EndPair(a, b, 4200, 1, 1); assert(a.endedAt == 4000);
    a = Ledger{}; b = Ledger{}; start(a, b);
    a.damageFinish = b.damageFinish = true; EndPair(a, b, 4000, 1, 1);
    assert(a.phase == "completed" && b.phase == "completed" && a.reason == "native_duel_damage_win");
    for (int kind : { 0, 2 })
    {
        a = Ledger{}; b = Ledger{}; start(a, b); a.damageFinish = b.damageFinish = true;
        EndPair(a, b, 4000, kind, 1); assert(a.phase == "failed" && b.phase == "failed");
    }
    a = Ledger{}; b = Ledger{};
    assert(a.Admit(request(1, 2), 100, true)); assert(b.Admit(request(2, 1, true), 100, true));
    StartedPair(a, b, 200); assert(a.phase == "admitted");  // No request evidence.
    RequestedPair(a, b, 200, 0); assert(a.phase == "admitted");
    RequestedPair(a, b, 200, 1000); a.Fail(300, "soul_plan_revoked");
    StartedPair(a, b, 3200); EndPair(a, b, 4000, 1, 1); assert(a.phase == "failed" && a.endedAt == 300);
    a = Ledger{}; b = Ledger{};
    assert(a.Admit(request(1, 2), 100, true)); assert(b.Admit(request(2, 1, true), 100, true));
    b.request.boot = "00000000-0000-4000-8000-000000000005";
    RequestedPair(a, b, 200, 1000); assert(a.phase == "admitted");
    // An expired pair's end is the lease's expiry, never a win.
    a = Ledger{}; b = Ledger{}; start(a, b); a.damageFinish = b.damageFinish = true;
    EndPair(a, b, 10000, 1, 1); assert(a.phase == "failed" && a.reason == "native_duel_lease_expired" && b.endedAt == 10000);
    assert(ExpiryInBounds(120100, 100) && !ExpiryInBounds(120101, 100) && !ExpiryInBounds(100, 100));
}

// scripts/test-continuous-duel-receipts.py: the native request/start/damage/end sites, as facts.
struct Body
{
    std::uint32_t guid = 0, map = 0, phase = 1;
    std::uint64_t flag = 1234, generation = 0;
    int mapObject = 1;
    bool duel = true;
    Ledger ledger;
};

NativePairFacts Facts(Body const& a, Body const& b)
{
    NativePairFacts f;
    f.duels = a.duel && b.duel;
    f.a_guid = a.guid; f.b_guid = b.guid;
    f.a_arbiter = a.flag; f.b_arbiter = b.flag;
    f.same_map = a.mapObject == b.mapObject;
    f.a_generation = a.generation; f.b_generation = b.generation;
    f.a_map = a.map; f.b_map = b.map; f.a_phase = a.phase; f.b_phase = b.phase;
    return f;
}

std::uint64_t Now() { return 1'000'000; }

void Setup(Body& a, Body& b, Boot& boot)
{
    a = Body{}; b = Body{};
    a.guid = 1; b.guid = 2; a.generation = 11; b.generation = 12;
    Request r{ "00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002",
               "00000000-0000-4000-8000-000000000003", kBoot, 1, 2, 0, 1, 1, 11, 12, Now() + 10000 };
    assert(a.ledger.Admit(r, Now(), true));
    std::swap(r.lease, r.peerLease); std::swap(r.body, r.peer); std::swap(r.generation, r.peerGeneration);
    assert(b.ledger.Admit(r, Now(), true));
    assert(boot.Bind(kBoot));
}

void Requested(Body& a, Body& b, Boot const& boot)
{
    if (CurrentNativePair(a.ledger, b.ledger, Facts(a, b), Now(), boot))
        RequestedPair(a.ledger, b.ledger, Now(), a.flag);
}
void Started(Body& a, Body& b, Boot const& boot)
{
    if (CurrentNativePair(a.ledger, b.ledger, Facts(a, b), Now(), boot))
        StartedPair(a.ledger, b.ledger, Now(), 7000);
}
void DamageFinish(Body& loser, Body& winner, Boot const& boot)
{
    if (CurrentNativePair(loser.ledger, winner.ledger, Facts(loser, winner), Now(), boot) &&
        loser.ledger.phase == "started" && winner.ledger.phase == "started")
        loser.ledger.damageFinish = winner.ledger.damageFinish = true;
}
void Ended(Body& loser, Body& winner, int type, Boot const& boot)
{
    if (CurrentNativePair(loser.ledger, winner.ledger, Facts(loser, winner), Now(), boot))
        EndPair(loser.ledger, winner.ledger, Now(), type, winner.guid);
}

void Receipts()
{
    Boot boot;
    Body a, b;
    Setup(a, b, boot);
    Started(a, b, boot); assert(a.ledger.phase == "admitted");
    DamageFinish(a, b, boot); assert(!a.ledger.damageFinish);
    Requested(a, b, boot); assert(a.ledger.arbiter == 1234 && b.ledger.phase == "requested");
    Started(a, b, boot); assert(a.ledger.phase == "started" && b.ledger.startedAt && a.ledger.startedSteady == 7000);
    DamageFinish(a, b, boot); assert(a.ledger.damageFinish && b.ledger.damageFinish);
    Ended(a, b, 1, boot); assert(a.ledger.phase == "completed" && a.ledger.winner == 2);
    auto const ended = a.ledger.endedAt; Ended(a, b, 1, boot); assert(a.ledger.endedAt == ended);
    Setup(a, b, boot); Requested(a, b, boot); Started(a, b, boot); Ended(a, b, 1, boot);
    assert(a.ledger.phase == "failed" && !a.ledger.damageFinish);  // A forfeit is not a fought win.
    Setup(a, b, boot); b.generation = 13; Requested(a, b, boot); assert(a.ledger.phase == "admitted");
    b.generation = 12; b.flag = 999; Requested(a, b, boot); assert(a.ledger.phase == "admitted");
    b.flag = 1234; b.mapObject = 2; Requested(a, b, boot); assert(a.ledger.phase == "admitted");
    b.mapObject = 1; b.phase = 3; Requested(a, b, boot); assert(a.ledger.phase == "admitted");
    b.phase = 1; boot.Bind("00000000-0000-4000-8000-000000000005");
    Requested(a, b, boot); assert(a.ledger.phase == "admitted");
    // Cleanup can cancel only the exact predecessor pair.
    assert(CurrentNativePair(a.ledger, b.ledger, Facts(a, b), Now(), boot, false));
    boot.Bind(kBoot);
    Setup(a, b, boot); Requested(a, b, boot); a.flag = b.flag = 5678;
    assert(!CurrentNativePair(a.ledger, b.ledger, Facts(a, b), Now(), boot, false));  // Never a later duel of the same bodies.
    Setup(a, b, boot); a.duel = false; Requested(a, b, boot); assert(a.ledger.phase == "admitted");

    // ReadSoulDuelReceipt: the exact native fields, both receipts agree on every shared fact.
    Setup(a, b, boot); Requested(a, b, boot); Started(a, b, boot); DamageFinish(b, a, boot); Ended(b, a, 1, boot);
    std::string const ra = ReceiptJson(a.ledger), rb = ReceiptJson(b.ledger);
    assert(ra.find("\"phase\":\"completed\"") != std::string::npos && ra.find("\"reason\":\"native_duel_damage_win\"") != std::string::npos);
    assert(ra.find("\"winner_character_guid\":1,") != std::string::npos && rb.find("\"winner_character_guid\":1,") != std::string::npos);
    assert(ra.find("\"arbiter_guid\":\"1234\"") != std::string::npos && ra.find("\"native_damage_finish\":true") != std::string::npos);
    assert(ra.find("\"lease_id\":\"00000000-0000-4000-8000-000000000002\"") != std::string::npos);
    assert(rb.find("\"lease_id\":\"00000000-0000-4000-8000-000000000003\"") != std::string::npos);
    assert(ra.find("\"evidence_source\":\"native_duel_lifecycle\"") != std::string::npos && ra.front() == '{' && ra.back() == '}');
}

// AiMmoContinuousDuelNative.h Safe / NearbyPair.
BodyFacts SafeBody()
{
    BodyFacts f;
    f.world_bot = f.selected = f.bot_session = f.in_world = f.alive = f.has_map = f.lfg_none = true;
    return f;
}

void Readiness()
{
    assert(Safe(SafeBody()));
    for (int fault = 0; fault < 16; ++fault)
    {
        BodyFacts f = SafeBody();
        switch (fault)
        {
            case 0: f.world_bot = false; break;
            case 1: f.selected = false; break;
            case 2: f.bot_session = false; break;
            case 3: f.in_world = false; break;
            case 4: f.alive = false; break;
            case 5: f.grouped = true; break;
            case 6: f.trading = true; break;
            case 7: f.flying = true; break;
            case 8: f.teleporting = true; break;
            case 9: f.in_battleground = true; break;
            case 10: f.in_bg_queue = true; break;
            case 11: f.has_map = false; break;
            case 12: f.dungeon_map = true; break;
            case 13: f.instance_id = 7; break;
            case 14: f.held_by_other = true; break;   // another native motor holds the soul lease
            case 15: f.lfg_none = false; break;
        }
        assert(!Safe(f) && !Safe(f, true));
    }
    BodyFacts fighting = SafeBody(); fighting.in_combat = true;
    assert(!Safe(fighting) && Safe(fighting, true));

    auto pair = [] {
        PairFacts p;
        p.a = p.b = SafeBody();
        p.same_map = p.same_phase = p.los = true;
        p.distance = 8; p.a_health_pct = p.b_health_pct = 100;
        return p;
    };
    assert(NearbyPair(pair()));
    for (int fault = 0; fault < 15; ++fault)
    {
        PairFacts p = pair();
        switch (fault)
        {
            case 0: p.a.selected = false; break;
            case 1: p.b.in_combat = true; break;
            case 2: p.a_duel = true; break;
            case 3: p.b_duel = true; break;
            case 4: p.a_casting = true; break;
            case 5: p.b_casting = true; break;
            case 6: p.a_looting = true; break;
            case 7: p.b_looting = true; break;
            case 8: p.same_map = false; break;
            case 9: p.same_phase = false; break;
            case 10: p.distance = 15.01; break;
            case 11: p.los = false; break;
            case 12: p.b_health_pct = 89.9f; break;
            case 13: p.a_ledger_active = true; break;
            case 14: p.b_ledger_active = true; break;
        }
        assert(!NearbyPair(p));
    }
    PairFacts edge = pair(); edge.distance = 15.0; edge.a_health_pct = 90; assert(NearbyPair(edge));
}

// AiMmoContinuousDuelNative.h Drive.
DriveFacts Ready()
{
    DriveFacts f;
    f.enabled = f.boot_matches = f.peer_found = f.safe_body = f.safe_peer = f.same_map = f.load_ready = f.current_pair = true;
    f.native_pair = true;
    f.distance = 8; f.los = true;
    return f;
}

void Motor()
{
    Ledger idle;
    assert(Drive(idle, Ready(), 200).action == DriveAction::None);
    // Readiness: any lost fact stops the exact pair with the 3.3.5 reason.
    for (int fault = 0; fault < 8; ++fault)
    {
        Ledger a, b; start(a, b);
        DriveFacts f = Ready();
        bool* facts[] = { &f.enabled, &f.boot_matches, &f.peer_found, &f.safe_body, &f.safe_peer, &f.same_map, &f.load_ready, &f.current_pair };
        *facts[fault] = false;
        DriveDecision const d = Drive(a, f, 4000);
        assert(d.action == DriveAction::Stop && std::string(d.reason) == "native_duel_scope_or_readiness_changed" && !d.owns_tick);
    }
    // Admitted: only the lower guid sends the normal request, once; the higher guid never challenges.
    Ledger a, b;
    assert(a.Admit(request(1, 2), 100, true) && b.Admit(request(2, 1, true), 100, true));
    DriveDecision d = Drive(a, Ready(), 200);
    assert(d.action == DriveAction::Cast && d.owns_tick && a.castAttempted);
    assert(Drive(a, Ready(), 300).action == DriveAction::None);  // never twice
    d = Drive(b, Ready(), 200); assert(d.action == DriveAction::None && d.owns_tick && !b.castAttempted);
    Ledger c, e; assert(c.Admit(request(1, 2), 100, true) && e.Admit(request(2, 1, true), 100, true));
    DriveFacts busy = Ready(); busy.peer_duel = true;   // the attempt is spent even when the cast cannot be sent
    assert(Drive(c, busy, 200).action == DriveAction::None && c.castAttempted);
    assert(Drive(c, Ready(), 300).action == DriveAction::None);
    for (int fault = 0; fault < 5; ++fault)
    {
        Ledger x, y; assert(x.Admit(request(1, 2), 100, true) && y.Admit(request(2, 1, true), 100, true));
        DriveFacts f = Ready();
        if (fault == 0) f.body_duel = true;
        if (fault == 1) f.distance = 15.5;
        if (fault == 2) f.los = false;
        if (fault == 3) f.body_casting = true;
        if (fault == 4) f.peer_casting = true;
        assert(Drive(x, f, 200).action == DriveAction::None && x.castAttempted);
    }
    d = Drive(a, Ready(), 100 + 10001);
    assert(d.action == DriveAction::Stop && std::string(d.reason) == "native_duel_request_not_observed");
    // Requested: the challenged body accepts through the normal handler, once; identity loss stops it.
    a = Ledger{}; b = Ledger{};
    assert(a.Admit(request(1, 2), 100, true) && b.Admit(request(2, 1, true), 100, true));
    RequestedPair(a, b, 200, 1000);
    DriveFacts challenged = Ready(); challenged.body_state = DuelState::Challenged;
    DriveFacts initiator = challenged; initiator.body_initiator = true;
    assert(Drive(a, initiator, 300).action == DriveAction::None && !a.acceptanceAttempted);
    d = Drive(b, challenged, 300); assert(d.action == DriveAction::Accept && d.owns_tick);
    assert(Drive(b, challenged, 400).action == DriveAction::None);
    DriveFacts countdown = Ready(); countdown.body_state = DuelState::Countdown;
    assert(Drive(b, countdown, 500).action == DriveAction::None);  // acceptance/countdown is not start evidence
    DriveFacts lost = challenged; lost.native_pair = false;
    d = Drive(b, lost, 600); assert(d.action == DriveAction::Stop && std::string(d.reason) == "native_duel_identity_changed");
    d = Drive(a, countdown, 200 + 10001);
    assert(d.action == DriveAction::Stop && std::string(d.reason) == "native_duel_start_not_observed");
    // Started: normal class combat owns the fight; the motor only opens the attack out of combat.
    a = Ledger{}; b = Ledger{}; start(a, b);
    DriveFacts fight = Ready(); fight.body_state = DuelState::InProgress;
    d = Drive(a, fight, 4000); assert(d.action == DriveAction::Attack && !d.owns_tick);
    fight.body_in_combat = true; assert(Drive(a, fight, 4100).action == DriveAction::None);
    fight.body_in_combat = false; fight.body_casting = true; assert(Drive(a, fight, 4100).action == DriveAction::None);
    DriveFacts done = Ready(); done.body_state = DuelState::Completed;
    d = Drive(a, done, 4200); assert(d.action == DriveAction::Stop && std::string(d.reason) == "native_duel_state_changed");
}

// scripts/test-native-duel-time.py: actual duel cast/melee time only inside the exact started pair.
DuelTimeFacts TimeReady()
{
    DuelTimeFacts t;
    t.sample_eligible = t.has_peer = t.enabled = t.safe_body = t.safe_peer = t.native_pair = true;
    t.body_started = t.peer_started = t.body_in_progress = t.peer_in_progress = t.los = true;
    t.body_started_steady = t.peer_started_steady = 10000;
    return t;
}
DuelCastFacts CastReady()
{
    DuelCastFacts c;
    c.has_cast = c.preparing = c.has_info = c.caster_is_body = c.original_is_body = c.targets_peer = true;
    c.remaining = 2000; c.created_steady = 10100;
    return c;
}
DuelMeleeFacts MeleeReady()
{
    DuelMeleeFacts m;
    m.lease_empty = m.victim_is_peer = m.melee_attacking = m.in_melee_range = true;
    return m;
}

void DuelTime()
{
    std::uint64_t const steady = 11000;
    assert(DuelCastCredited(TimeReady(), CastReady(), steady));
    assert(DuelMeleeCredited(TimeReady(), MeleeReady()));
    int rejected = 0;
    for (int fault = 0; fault < 12; ++fault)
    {
        DuelTimeFacts t = TimeReady(); DuelMeleeFacts m = MeleeReady();
        switch (fault)
        {
            case 0: m.melee_attacking = false; break;
            case 1: m.in_melee_range = false; break;
            case 2: m.victim_is_peer = false; break;
            case 3: m.casting = true; break;
            case 4: t.moving = true; break;
            case 5: t.los = false; break;
            case 6: t.body_started = false; break;   // requested
            case 7: t.peer_started = false; break;   // failed
            case 8: t.native_pair = false; break;    // peer generation changed
            case 9: t.native_pair = false; break;    // expired lease
            case 10: t.sample_eligible = false; break;
            case 11: t.body_started_steady = 0; break;
        }
        assert(!DuelMeleeCredited(t, m)); ++rejected;
    }
    DuelMeleeFacts claimed = MeleeReady(); claimed.lease_empty = false; assert(!DuelMeleeCredited(TimeReady(), claimed));
    for (int fault = 0; fault < 31; ++fault)
    {
        DuelTimeFacts t = TimeReady(); DuelCastFacts c = CastReady();
        std::uint64_t at = steady;
        switch (fault)
        {
            case 0: t.sample_eligible = false; break;
            case 1: t.safe_body = false; break;
            case 2: t.safe_peer = false; break;
            case 3: t.moving = true; break;
            case 4: t.los = false; break;
            case 5: t.body_started = false; break;
            case 6: t.peer_started = false; break;
            case 7: t.body_in_progress = false; break;
            case 8: t.peer_in_progress = false; break;
            case 9: c.positive = true; break;
            case 10: c.caster_is_body = false; break;
            case 11: c.original_is_body = false; break;
            case 12: c.triggered = true; break;
            case 13: c.targets_peer = false; break;
            case 14: c.remaining = 0; break;
            case 15: c.preparing = false; break;   // cast state moved on
            case 16: c.has_info = false; break;
            case 17: c.created_steady = 10000; break;   // created before the native start
            case 18: c.created_steady = 11001; break;   // created after the sample
            case 19: t.body_started_steady = 0; break;
            case 20: t.peer_started_steady++; break;
            case 21: t.native_pair = false; break;   // boot
            case 22: t.native_pair = false; break;   // peer lease
            case 23: t.native_pair = false; break;   // peer generation
            case 24: t.native_pair = false; break;   // body generation
            case 25: t.native_pair = false; break;   // expiry
            case 26: t.native_pair = false; break;   // arbiter
            case 27: t.native_pair = false; break;   // map
            case 28: t.has_peer = false; break;      // no duel
            case 29: c.has_cast = false; break;
            case 30: t.enabled = false; at = steady; break;
        }
        assert(!DuelCastCredited(t, c, at)); ++rejected;
    }
    std::cout << "duel time: positives and " << rejected << " rejection cases\n";
}

// Patch 0008 + the duel fence: a body whose soul slot carries `social` is left out of ambient town/gate duels and
// never auto-accepts; a duel_pair hold (every class, the motor included) skips the whole autonomous tick.
void SocialExclusion()
{
    SL::Slot fenced;
    fenced.set_fence(SL::kFenceDefault | SL::kSocial);
    assert(fenced.suppresses(SL::kSocial) && !fenced.held() && !(fenced.suppressed() & SL::kMotor));
    SL::Slot pair;
    assert(pair.acquire("00000000-0000-4000-8000-000000000002", "duel_pair", SL::kAllClasses, 1) == SL::AcquireResult::Acquired);
    assert(pair.suppresses(SL::kSocial) && pair.suppresses(SL::kMotor));
    assert(pair.acquire("00000000-0000-4000-8000-000000000009", "gather", SL::kLeaseDefault, 2) == SL::AcquireResult::HeldByOther);
    assert(SL::ClassOfIdleRule("idle:town_duel") == SL::kSocial && SL::ClassOfIdleRule("idle:gate_duel") == SL::kSocial &&
           SL::ClassOfIdleRule("idle:gate_challenge") == SL::kSocial);
    SL::Slot plain;
    plain.set_fence(SL::kFenceDefault);
    assert(!plain.suppresses(SL::kSocial));
}

void WireShapes()
{
    Observation o;
    o.character_guid = 101; o.peer_character_guid = 102; o.native_generation = 9; o.peer_native_generation = 10;
    o.map_id = 0; o.actor_phase_mask = 1; o.peer_phase_mask = 1; o.distance_yards = 8;
    std::string const row = ObservationJson(o);
    assert(row.find("\"execution_available\":true") != std::string::npos &&
           row.find("\"outdoor_solo_bot_pair\":true") != std::string::npos &&
           row.find("\"evidence_source\":\"native_duel_peer\"") != std::string::npos &&
           row.find("\"distance_yards\":8") != std::string::npos);
    assert(ObservationSnapshot(o) == "duel|body=101|peer=102|native=9|peer_native=10|map=0|phase=1|peer_phase=1");
    Observation moved = o; moved.distance_yards = 3;
    assert(ObservationSnapshot(moved) == ObservationSnapshot(o));   // distance is not identity
    Observation relogged = o; relogged.peer_native_generation = 11;
    assert(ObservationSnapshot(relogged) != ObservationSnapshot(o));
}

} // namespace

int main()
{
    LeaseLedger();
    Receipts();
    Readiness();
    Motor();
    DuelTime();
    SocialExclusion();
    WireShapes();
    std::cout << "soul-duel: ledger, exact-pair receipts, readiness, paired motor, duel time, social exclusion PASS\n";
    return 0;
}
