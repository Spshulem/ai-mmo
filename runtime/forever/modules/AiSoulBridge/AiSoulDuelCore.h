// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulDuelCore - engine-free continuous duel ledger of the duel family (F17),
// ported one-to-one from the 3.3.5 natives:
//   runtime/native/AiMmoContinuousDuel.h         Request, Ledger, Reciprocal, CurrentPair, the pair transitions
//   runtime/native/AiMmoContinuousDuelReceipt.h  CurrentNativePair (as facts the engine fills)
//   runtime/native/AiMmoContinuousDuelNative.h   Safe, NearbyPair, Drive (as a decision on facts)
//   runtime/native/AiMmoContinuousDuelLua.h      the observation row, the admission bounds, the receipt
//   runtime/native/AiMmoNativeTimeNative.h       CaptureDuelCast / AiMmoNativeCombatTimeNative.h CaptureDuelMelee
// AiSoulDuel.cpp fills the facts from TrinityCore / PlayerbotV2 and applies the
// decisions; tests/soul-duel.test.cpp builds this file standalone.
//
// Two independently claimed plans, one consumed pair, two native actor receipts.
// A cast, an acceptance opcode or an admission is never request/start/end proof:
// only the native request, start, damage-finish and duel-end sites advance it.

#pragma once

#include "AiSoulChatCore.h"  // ValidId (AiMmoSoulAuthority::ValidId)

#include <chrono>
#include <cstdint>
#include <mutex>
#include <string>
#include <unordered_set>

namespace AiSoul::DuelCore
{

constexpr std::uint32_t kDuelSpell       = 7266;    // Duel
constexpr float         kPairRange       = 15.0f;   // NearbyPair, the duel_peers range bound
constexpr std::size_t   kPeerScanMax     = 20;      // 12_continuous_duel.lua: the first 20 players by guid
constexpr std::uint64_t kMaxLeaseMs      = 120000;  // a pair lease is finite: at most two minutes
constexpr std::uint64_t kStageWindowMs   = 10000;   // request / start must be observed within 10 s
constexpr std::size_t   kSeenMax         = 128;     // per-login replay set (Ledger::seen)

/** 3.3.5 boot binding (BindSoulDuelBoot): one per process on Forever, the adapter's boot id. */
class Boot
{
public:
    bool Bind(std::string const& boot)
    {
        if (!ChatCore::ValidId(boot))
            return false;
        std::lock_guard<std::mutex> lock(mutex_);
        current_ = boot;
        return true;
    }
    bool Matches(std::string const& boot) const
    {
        std::lock_guard<std::mutex> lock(mutex_);
        return !boot.empty() && boot == current_;
    }
    std::string Current() const
    {
        std::lock_guard<std::mutex> lock(mutex_);
        return current_;
    }

private:
    mutable std::mutex mutex_;
    std::string        current_;
};

struct Request
{
    std::string pair, lease, peerLease, boot;
    std::uint32_t body = 0, peer = 0, map = 0, phase = 0, peerPhase = 0;
    std::uint64_t generation = 0, peerGeneration = 0, expires = 0;
};

class Ledger
{
    std::unordered_set<std::string> seen;

public:
    Request request;
    std::string phase = "idle", reason;
    std::uint64_t admittedAt = 0, requestedAt = 0, startedAt = 0, endedAt = 0, arbiter = 0;
    std::uint64_t startedSteady = 0;  // Observation fence; never grants combat authority.
    std::uint32_t winner = 0;
    int endType = -1;
    bool damageFinish = false, castAttempted = false, acceptanceAttempted = false;

    bool Active() const { return phase == "admitted" || phase == "requested" || phase == "started"; }
    bool CanAdmit(Request const& r, std::uint64_t now, bool ready) const
    {
        return ready && !Active() && seen.size() < kSeenMax && !seen.count(r.lease) &&
            ChatCore::ValidId(r.pair) && ChatCore::ValidId(r.lease) &&
            ChatCore::ValidId(r.peerLease) && ChatCore::ValidId(r.boot) && r.lease != r.peerLease &&
            r.body && r.peer && r.body != r.peer && r.generation && r.peerGeneration && r.phase && r.peerPhase &&
            (r.phase & r.peerPhase) && r.expires > now && r.expires - now <= kMaxLeaseMs;
    }
    bool Admit(Request const& r, std::uint64_t now, bool ready)
    {
        if (!CanAdmit(r, now, ready))
            return false;
        seen.insert(r.lease); request = r; admittedAt = now;
        requestedAt = startedAt = startedSteady = endedAt = arbiter = 0; winner = 0; endType = -1;
        damageFinish = castAttempted = acceptanceAttempted = false; reason.clear(); phase = "admitted";
        return true;
    }
    bool Current(std::uint64_t now, std::uint64_t generation, std::uint32_t map, std::uint32_t phaseMask) const
    {
        return Active() && now >= admittedAt && now < request.expires && generation == request.generation &&
            map == request.map && phaseMask == request.phase;
    }
    void Fail(std::uint64_t now, char const* why)
    {
        if (!Active())
            return;
        phase = "failed"; reason = why; endedAt = now;
    }
};

inline bool Reciprocal(Request const& a, Request const& b)
{
    return a.pair == b.pair && a.boot == b.boot && a.lease == b.peerLease && b.lease == a.peerLease &&
        a.body == b.peer && b.body == a.peer && a.generation == b.peerGeneration && b.generation == a.peerGeneration &&
        a.map == b.map && a.phase == b.peerPhase && b.phase == a.peerPhase && a.expires == b.expires;
}

inline bool CurrentPair(Ledger const& a, Ledger const& b, std::uint64_t now, std::uint64_t ag, std::uint64_t bg,
    std::uint32_t am, std::uint32_t bm, std::uint32_t ap, std::uint32_t bp)
{
    return Reciprocal(a.request, b.request) && a.Current(now, ag, am, ap) && b.Current(now, bg, bm, bp);
}

inline std::uint64_t SteadyNowMs()
{
    return static_cast<std::uint64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count());
}

// Called only from the actual native request, start and duel-end sites. A cast,
// acceptance opcode, queue attempt or sidecar event cannot synthesize these facts.
inline void RequestedPair(Ledger& a, Ledger& b, std::uint64_t now, std::uint64_t flag)
{
    if (!flag || !Reciprocal(a.request, b.request) || a.phase != "admitted" || b.phase != "admitted" ||
        now < a.admittedAt || now < b.admittedAt || now >= a.request.expires || now >= b.request.expires)
        return;
    a.arbiter = b.arbiter = flag; a.requestedAt = b.requestedAt = now; a.phase = b.phase = "requested";
}

inline void StartedPair(Ledger& a, Ledger& b, std::uint64_t now, std::uint64_t steady = SteadyNowMs())
{
    if (!Reciprocal(a.request, b.request) || a.phase != "requested" || b.phase != "requested" ||
        !a.arbiter || a.arbiter != b.arbiter || now < a.requestedAt || now < b.requestedAt ||
        now >= a.request.expires || now >= b.request.expires)
        return;
    a.startedAt = b.startedAt = now; a.phase = b.phase = "started";
    a.startedSteady = b.startedSteady = steady;
}

inline void EndPair(Ledger& a, Ledger& b, std::uint64_t now, int type, std::uint32_t winner)
{
    if (!Reciprocal(a.request, b.request) || !a.Active() || !b.Active())
        return;
    if (now < a.admittedAt || now < b.admittedAt || now >= a.request.expires || now >= b.request.expires)
    {
        a.Fail(now, "native_duel_lease_expired"); b.Fail(now, "native_duel_lease_expired");
        return;
    }
    bool const fought = type == 1 && a.phase == "started" && b.phase == "started" &&
        a.damageFinish && b.damageFinish && (winner == a.request.body || winner == b.request.body);
    a.endType = b.endType = type; a.endedAt = b.endedAt = now; a.winner = b.winner = type == 0 ? 0 : winner;
    a.phase = b.phase = fought ? "completed" : "failed";
    a.reason = b.reason = fought ? "native_duel_damage_win" : type == 2 ? "native_duel_fled" :
        type == 1 ? "native_duel_forfeit_or_unproven_damage" : "native_duel_interrupted";
}

// ---------- native pair identity (AiMmoContinuousDuelReceipt.h CurrentNativePair) ----------

/** Native facts of two bodies a and b, read on the thread that owns them. */
struct NativePairFacts
{
    bool          duels = false;            // a->duel && b->duel && a->duel->Opponent == b && b->duel->Opponent == a
    std::uint32_t a_guid = 0, b_guid = 0;
    std::uint64_t a_arbiter = 0, b_arbiter = 0;  // the duel arbiter (flag) guid token, 0 when none
    bool          same_map = false;         // a->GetMap() == b->GetMap()
    std::uint64_t a_generation = 0, b_generation = 0;
    std::uint32_t a_map = 0, b_map = 0, a_phase = 0, b_phase = 0;
};

inline bool CurrentNativePair(Ledger const& a, Ledger const& b, NativePairFacts const& f, std::uint64_t now,
    Boot const& boot, bool requireBoot = true)
{
    return f.duels && (!requireBoot || boot.Matches(a.request.boot)) &&
        f.a_guid == a.request.body && f.b_guid == b.request.body &&
        f.a_arbiter && f.a_arbiter == f.b_arbiter &&
        (!a.arbiter || a.arbiter == f.a_arbiter) && (!b.arbiter || b.arbiter == f.b_arbiter) &&
        f.same_map && CurrentPair(a, b, now, f.a_generation, f.b_generation, f.a_map, f.b_map, f.a_phase, f.b_phase);
}

// ---------- readiness (AiMmoContinuousDuelNative.h Safe / NearbyPair) ----------

struct BodyFacts
{
    bool          world_bot = false;      // a PlayerbotV2 bot without a real player or an owner (!IsRealPlayer, !HasRealPlayerMaster)
    bool          selected = false;       // the exact duel cohort
    bool          bot_session = false;
    bool          in_world = false;
    bool          alive = false;
    bool          in_combat = false;
    bool          grouped = false;
    bool          trading = false;
    bool          flying = false;
    bool          teleporting = false;
    bool          in_battleground = false;
    bool          in_bg_queue = false;
    bool          has_map = false;
    bool          dungeon_map = false;
    std::uint32_t instance_id = 0;
    // Another native commitment (3.3.5: rendezvous, reagent travel, auction travel, instance exit, gathering, owned
    // quest) holds the body's PlayerbotV2 soul lease.
    bool          held_by_other = false;
    bool          lfg_none = false;       // sLFGMgr state LFG_STATE_NONE
};

inline bool Safe(BodyFacts const& f, bool combat = false)
{
    return f.world_bot && f.selected && f.bot_session && f.in_world && f.alive && (combat || !f.in_combat) &&
        !f.grouped && !f.trading && !f.flying && !f.teleporting && !f.in_battleground && !f.in_bg_queue &&
        f.has_map && !f.dungeon_map && !f.instance_id && !f.held_by_other && f.lfg_none;
}

struct PairFacts
{
    BodyFacts a, b;
    bool   a_duel = false, b_duel = false;
    bool   a_casting = false, b_casting = false;   // IsNonMeleeSpellCast(false)
    bool   a_looting = false, b_looting = false;   // GetLootGUID() set
    bool   same_map = false;
    bool   same_phase = false;   // InSamePhase and the same reported phase (Forever: lowest phase id, 1 unphased)
    double distance = 0.0;       // a->GetDistance(b)
    bool   los = false;          // a->IsWithinLOSInMap(b)
    float  a_health_pct = 0.0f, b_health_pct = 0.0f;
    bool   a_ledger_active = false, b_ledger_active = false;
};

inline bool NearbyPair(PairFacts const& f)
{
    return Safe(f.a) && Safe(f.b) && !f.a_duel && !f.b_duel && !f.a_casting && !f.b_casting && !f.a_looting &&
        !f.b_looting && f.same_map && f.same_phase && f.distance <= kPairRange && f.los &&
        f.a_health_pct >= 90 && f.b_health_pct >= 90 && !f.a_ledger_active && !f.b_ledger_active;
}

// ---------- the paired motor (AiMmoContinuousDuelNative.h Drive) ----------

enum class DuelState : std::uint8_t { None, Challenged, Countdown, InProgress, Completed };

struct DriveFacts
{
    bool   enabled = false;
    bool   boot_matches = false;   // the lease's boot is this process's bound boot
    bool   peer_found = false;
    bool   safe_body = false;      // Safe(p, running)
    bool   safe_peer = false;      // Safe(peer, running)
    bool   same_map = false;
    bool   load_ready = false;
    bool   current_pair = false;   // CurrentPair(lease, peer ledger, now, generations, maps, phases)
    bool   native_pair = false;    // CurrentNativePair(p, peer, now)
    bool   body_duel = false, peer_duel = false;
    double distance = 0.0;
    bool   los = false;
    bool   body_casting = false, peer_casting = false;
    bool   body_initiator = false;  // p == p->duel->Initiator
    DuelState body_state = DuelState::None;
    bool   body_in_combat = false;
};

enum class DriveAction : std::uint8_t
{
    None,     // nothing to do this tick
    Stop,     // Stop(p, peer, reason)
    Cast,     // p->CastSpell(peer, 7266): the normal duel request, once, from the lower guid
    Accept,   // the normal duel accept handler for p (CMSG_DUEL_ACCEPTED), once, from the challenged body
    Attack,   // start the attack on the opponent (3.3.5 "attack duel opponent")
};

struct DriveDecision
{
    DriveAction action = DriveAction::None;
    char const* reason = nullptr;
    // 3.3.5 Drive's return: true = the motor owns this tick (admitted / requested), false = normal native class
    // combat and survival reactions own it.
    bool        owns_tick = false;
};

/** `running` (lease.phase == "started") selects Safe(.., combat) for both facts; the caller fills them that way. */
inline bool Running(Ledger const& lease) { return lease.phase == "started"; }

inline DriveDecision Drive(Ledger& lease, DriveFacts const& f, std::uint64_t now)
{
    DriveDecision d;
    if (!lease.Active())
        return d;
    if (!f.enabled || !f.boot_matches || !f.peer_found || !f.safe_body || !f.safe_peer || !f.same_map || !f.load_ready || !f.current_pair)
        return { DriveAction::Stop, "native_duel_scope_or_readiness_changed", false };
    if (lease.phase == "admitted")
    {
        if (now - lease.admittedAt > kStageWindowMs)
            return { DriveAction::Stop, "native_duel_request_not_observed", false };
        // Only the stable lower GUID sends the normal request, once. The other
        // actor cannot initiate a second challenge while its receipt is pending.
        d.owns_tick = true;
        if (lease.request.body < lease.request.peer && !lease.castAttempted)
        {
            lease.castAttempted = true;
            if (!f.body_duel && !f.peer_duel && f.distance <= kPairRange && f.los && !f.body_casting && !f.peer_casting)
                d.action = DriveAction::Cast;
        }
        return d;
    }
    if (!f.native_pair)
        return { DriveAction::Stop, "native_duel_identity_changed", false };
    if (lease.phase == "requested")
    {
        if (now - lease.requestedAt > kStageWindowMs)
            return { DriveAction::Stop, "native_duel_start_not_observed", false };
        d.owns_tick = true;
        if (!f.body_initiator && f.body_state == DuelState::Challenged && !lease.acceptanceAttempted)
        {
            lease.acceptanceAttempted = true;
            d.action = DriveAction::Accept;
        }
        return d;  // Acceptance/countdown is not native start evidence.
    }
    if (f.body_state != DuelState::InProgress)
        return { DriveAction::Stop, "native_duel_state_changed", false };
    if (!f.body_in_combat && !f.body_casting)
        d.action = DriveAction::Attack;
    return d;  // Normal native class combat and survival reactions own combat.
}

// ---------- duel time (AiMmoNativeTimeNative.h CaptureDuelCast, AiMmoNativeCombatTimeNative.h CaptureDuelMelee) ----------

struct DuelTimeFacts
{
    bool sample_eligible = false;
    bool has_peer = false;          // p->duel && p->duel->Opponent
    bool enabled = false;
    bool safe_body = false, safe_peer = false;   // Safe(.., true)
    bool native_pair = false;       // CurrentNativePair(p, peer, sample.wall)
    bool body_started = false, peer_started = false;   // ledger phase "started"
    bool body_in_progress = false, peer_in_progress = false;   // duel->State == DUEL_STATE_IN_PROGRESS
    std::uint64_t body_started_steady = 0, peer_started_steady = 0;
    bool moving = false;
    bool los = false;
};

struct DuelCastFacts
{
    bool          has_cast = false;     // CURRENT_GENERIC_SPELL
    bool          preparing = false;    // SPELL_STATE_PREPARING (the completion observation is still pending)
    bool          has_info = false;
    bool          positive = false;
    bool          caster_is_body = false, original_is_body = false;
    bool          triggered = false;
    bool          targets_peer = false;
    std::int64_t  remaining = 0;
    std::uint64_t created_steady = 0;
};

inline bool DuelCastCredited(DuelTimeFacts const& t, DuelCastFacts const& c, std::uint64_t sampleSteady)
{
    if (!t.sample_eligible || !t.has_peer || !t.enabled || !t.safe_body || !t.safe_peer || !t.native_pair ||
        !t.body_started || !t.peer_started || !t.body_in_progress || !t.peer_in_progress || t.moving || !t.los)
        return false;
    return c.has_cast && c.preparing && c.has_info && !c.positive && c.caster_is_body && c.original_is_body &&
        !c.triggered && c.targets_peer && c.remaining > 0 && t.body_started_steady &&
        t.body_started_steady == t.peer_started_steady && c.created_steady > t.body_started_steady &&
        c.created_steady <= sampleSteady;
}

struct DuelMeleeFacts
{
    bool lease_empty = false;     // the sample's lease is still unclaimed (no cast stage took it)
    bool casting = false;         // IsNonMeleeSpellCast(false)
    bool victim_is_peer = false;
    bool melee_attacking = false;  // UNIT_STATE_MELEE_ATTACKING
    bool in_melee_range = false;
};

inline bool DuelMeleeCredited(DuelTimeFacts const& t, DuelMeleeFacts const& m)
{
    return t.sample_eligible && m.lease_empty && t.has_peer && t.enabled && t.safe_body && t.safe_peer && t.native_pair &&
        t.body_started && t.peer_started && t.body_in_progress && t.peer_in_progress && t.body_started_steady &&
        t.body_started_steady == t.peer_started_steady && !t.moving && !m.casting && m.victim_is_peer &&
        m.melee_attacking && m.in_melee_range && t.los;
}

// ---------- wire shapes (AiMmoContinuousDuelLua.h) ----------

/** ExecuteSoulDuelPair's expiry bound: a whole-ms deadline in (now, now + 120 s]. */
inline bool ExpiryInBounds(std::uint64_t expires, std::uint64_t now)
{
    return expires > now && expires - now <= kMaxLeaseMs;
}

struct Observation
{
    std::uint32_t character_guid = 0, peer_character_guid = 0;
    std::uint64_t native_generation = 0, peer_native_generation = 0;
    std::uint32_t map_id = 0, actor_phase_mask = 0, peer_phase_mask = 0;
    double        distance_yards = 0.0;
};

/** ReadSoulDuelObservation's row (the sidecar adds boot, souls, login generations and observed_at_ms). */
inline std::string ObservationJson(Observation const& o)
{
    std::string distance = std::to_string(o.distance_yards);
    return std::string("{\"character_guid\":") + std::to_string(o.character_guid) +
        ",\"peer_character_guid\":" + std::to_string(o.peer_character_guid) +
        ",\"native_generation\":" + std::to_string(o.native_generation) +
        ",\"peer_native_generation\":" + std::to_string(o.peer_native_generation) +
        ",\"map_id\":" + std::to_string(o.map_id) + ",\"actor_phase_mask\":" + std::to_string(o.actor_phase_mask) +
        ",\"peer_phase_mask\":" + std::to_string(o.peer_phase_mask) + ",\"distance_yards\":" + distance +
        ",\"outdoor_solo_bot_pair\":true,\"execution_available\":true,\"evidence_source\":\"native_duel_peer\"}";
}

/** The duel_peers {peer} fence: every identity fact of the observed pair (distance excluded). */
inline std::string ObservationSnapshot(Observation const& o)
{
    return "duel|body=" + std::to_string(o.character_guid) + "|peer=" + std::to_string(o.peer_character_guid) +
        "|native=" + std::to_string(o.native_generation) + "|peer_native=" + std::to_string(o.peer_native_generation) +
        "|map=" + std::to_string(o.map_id) + "|phase=" + std::to_string(o.actor_phase_mask) +
        "|peer_phase=" + std::to_string(o.peer_phase_mask);
}

/** ReadSoulDuelReceipt (the caller checks the body is the bot of this lease and generation). */
inline std::string ReceiptJson(Ledger const& l)
{
    Request const& r = l.request;
    auto s = [](std::string const& v) { return "\"" + v + "\""; };  // uuids and fixed reasons: never escaped text
    auto n = [](auto v) { return std::to_string(v); };
    return "{\"lease_id\":" + s(r.lease) + ",\"peer_lease_id\":" + s(r.peerLease) + ",\"pair_id\":" + s(r.pair) +
        ",\"boot_id\":" + s(r.boot) + ",\"phase\":" + s(l.phase) + ",\"reason\":" + s(l.reason) +
        ",\"character_guid\":" + n(r.body) + ",\"peer_character_guid\":" + n(r.peer) +
        ",\"native_generation\":" + n(r.generation) + ",\"peer_native_generation\":" + n(r.peerGeneration) +
        ",\"map_id\":" + n(r.map) + ",\"actor_phase_mask\":" + n(r.phase) + ",\"peer_phase_mask\":" + n(r.peerPhase) +
        ",\"expires_at_ms\":" + n(r.expires) + ",\"admitted_at_ms\":" + n(l.admittedAt) +
        ",\"requested_at_ms\":" + n(l.requestedAt) + ",\"started_at_ms\":" + n(l.startedAt) +
        ",\"ended_at_ms\":" + n(l.endedAt) + ",\"end_type\":" + n(l.endType) +
        ",\"winner_character_guid\":" + n(l.winner) + ",\"arbiter_guid\":" + s(n(l.arbiter)) +
        ",\"native_damage_finish\":" + (l.damageFinish ? "true" : "false") +
        ",\"evidence_source\":\"native_duel_lifecycle\"}";
}

} // namespace AiSoul::DuelCore
