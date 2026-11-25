// SPDX-License-Identifier: GPL-2.0-or-later
// F17 continuous duels (paired authority) on WoW Forever. See AiSoulDuel.h.
//
//   ReadSoulDuelObservation / D.opportunities   -> reader duel_peers
//   ExecuteSoulDuelPair                         -> lease duel_pair (Admit)
//   AiMmoContinuousDuel::Drive (PlayerbotAI)    -> the world-tick motor below, on both bodies' PlayerbotV2 soul holds
//   ReadSoulDuelReceipt                         -> the lease's terminal receipt {duel_receipt, peer_duel_receipt}
//   RevokeSoulDuel                              -> action bot.duel_revoke
//   NativeRequested / NativeStarted / NativeEnded -> OnDuelRequest / OnDuelStart / OnDuelEnd
//   NativeDamageFinish (Unit.cpp)               -> SetAiSoulDuelFinishObserver (patch 0008)
//   AcceptDuelAction refusal for the cohort     -> the `social` fence class + patch 0008 (no ambient town/gate duel)
//
// Threading: the duel hooks and the damage observer run on map threads (both duellists share one map); the
// motor, the reader, the lease and the action on the world thread. Every ledger access holds g_mtx (recursive:
// Stop's DuelComplete re-enters through OnDuelEnd).

#include "AiSoulDuel.h"
#include "AiSoulAdapter.h"
#include "AiSoulCoordination.h"
#include "AiSoulDuelCore.h"
#include "AiSoulLeaseGate.h"
#include "AiSoulNativeTime.h"

#include "Config.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "LFGMgr.h"
#include "Log.h"
#include "Map.h"
#include "PhaseShift.h"
#include "Player.h"
#include "ScriptMgr.h"
#include "Spell.h"
#include "SpellInfo.h"
#include "Unit.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Api/PlayerbotAPI.h"
#include "Bot/BotRegistry.h"
#include "Fleet/OwnerRegistry.h"
#include "Services.h"
#endif

#include <rapidjson/document.h>

#include <sys/stat.h>

#include <algorithm>
#include <atomic>
#include <list>
#include <mutex>
#include <optional>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace AiSoul::Duel
{

namespace
{

using DuelCore::Ledger;
using DuelCore::Request;

// ---------- configuration (adapter.config soul_duel) ----------

std::atomic<bool> g_enabled{ false };
std::mutex g_cohortMtx;
std::unordered_set<std::uint64_t> g_cohort;

bool Enabled() { return g_enabled.load(std::memory_order_acquire); }

bool Selected(std::uint64_t guid)
{
    std::lock_guard<std::mutex> lock(g_cohortMtx);
    return g_cohort.count(guid) != 0;
}

// ---------- ledgers ----------

// One ledger per body, scoped to its native generation (3.3.5: Player::soulDuel, one per login).
struct Body
{
    std::uint64_t native_generation = 0;
    Ledger        ledger;
    std::string   holder;   // the duel_pair lease id holding both bodies' soul slots
};

std::recursive_mutex g_mtx;
std::unordered_map<std::uint64_t, Body> g_bodies;
DuelCore::Boot g_boot;

std::uint64_t Guid(Player const* p) { return p->GetGUID().GetCounter(); }

/** The body's current ledger, nullptr when it has none for this login. */
Body* Find(Player const* p)
{
    if (!p)
        return nullptr;
    auto it = g_bodies.find(Guid(p));
    if (it == g_bodies.end() || it->second.native_generation != Adapter::NativeGenerationOf(p))
        return nullptr;
    return &it->second;
}

/** The body's ledger for this login, created (or reset for a new login) on demand. */
Body& Of(Player const* p)
{
    Body& b = g_bodies[Guid(p)];
    std::uint64_t const native = Adapter::NativeGenerationOf(p);
    if (b.native_generation != native)
        b = Body{ native, {}, {} };
    return b;
}

std::uint64_t Fold(ObjectGuid const& g)
{
    if (g.IsEmpty())
        return 0;
    std::uint64_t const t = g.GetRawValue(0) ^ (g.GetRawValue(1) * 0x9E3779B97F4A7C15ULL);
    return t ? t : 1;
}

std::uint64_t Arbiter(Player const* p) { return Fold(*p->m_playerData->DuelArbiter); }

/** Forever's phase mask: the lowest phase id, 1 when unphased (chat_context's convention). */
std::uint32_t PhaseMask(WorldObject const* o)
{
    auto const& phases = o->GetPhaseShift().GetPhases();
    std::uint32_t const id = phases.empty() ? 0u : static_cast<std::uint32_t>(phases.begin()->Id);
    return id ? id : 1u;
}

bool BotSession(Player const* p) { return p && p->GetSession() && p->GetSession()->IsBot(); }

/** mod-playerbots !IsRealPlayer && !HasRealPlayerMaster: a registered PlayerbotV2 bot with no owner account. */
bool WorldBot(Player const* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return BotSession(p) && Playerbot::Services::Initialized() &&
        Playerbot::Services::Registry().ai(Guid(p)) != nullptr &&
        Playerbot::Services::Owners().GetOwner(Guid(p)).account_id == 0;
#else
    (void)p;
    return false;
#endif
}

DuelCore::BodyFacts BodyOf(Player* p, std::string const& holder)
{
    DuelCore::BodyFacts f;
    if (!p)
        return f;
    f.world_bot = WorldBot(p);
    f.selected = Selected(Guid(p));
    f.bot_session = BotSession(p);
    f.in_world = p->IsInWorld();
    f.alive = p->IsAlive();
    f.in_combat = p->IsInCombat();
    f.grouped = p->GetGroup() != nullptr;
    f.trading = p->GetTradeData() != nullptr;
    f.flying = p->IsInFlight();
    f.teleporting = p->IsBeingTeleported();
    f.in_battleground = p->InBattleground();
    f.in_bg_queue = p->InBattlegroundQueue();
    f.has_map = p->GetMap() != nullptr;
    f.dungeon_map = f.has_map && p->GetMap()->IsDungeon();
    f.instance_id = p->GetInstanceId();
    f.held_by_other = SoulHeldByOther(Guid(p), holder);
    f.lfg_none = sLFGMgr->GetState(p->GetGUID()) == lfg::LFG_STATE_NONE;
    return f;
}

bool Safe(Player* p, bool combat, std::string const& holder)
{
    return p && DuelCore::Safe(BodyOf(p, holder), combat);
}

DuelCore::NativePairFacts NativeFacts(Player* a, Player* b)
{
    DuelCore::NativePairFacts f;
    f.duels = a->duel && b->duel && a->duel->Opponent == b && b->duel->Opponent == a;
    f.a_guid = static_cast<std::uint32_t>(Guid(a));
    f.b_guid = static_cast<std::uint32_t>(Guid(b));
    f.a_arbiter = Arbiter(a);
    f.b_arbiter = Arbiter(b);
    f.same_map = a->GetMap() == b->GetMap();
    f.a_generation = Adapter::NativeGenerationOf(a);
    f.b_generation = Adapter::NativeGenerationOf(b);
    f.a_map = a->GetMapId();
    f.b_map = b->GetMapId();
    f.a_phase = PhaseMask(a);
    f.b_phase = PhaseMask(b);
    return f;
}

/** AiMmoContinuousDuelReceipt.h CurrentNativePair. */
bool CurrentNativePair(Player* a, Player* b, std::uint64_t now, bool requireBoot = true)
{
    Body* la = Find(a);
    Body* lb = Find(b);
    return a && b && la && lb && DuelCore::CurrentNativePair(la->ledger, lb->ledger, NativeFacts(a, b), now, g_boot, requireBoot);
}

/** AiMmoContinuousDuelNative.h NearbyPair (observation and admission: no soul hold at all). */
bool NearbyPair(Player* a, Player* b)
{
    if (!a || !b || a == b)
        return false;
    DuelCore::PairFacts f;
    f.a = BodyOf(a, {});
    f.b = BodyOf(b, {});
    f.a_duel = a->duel != nullptr;
    f.b_duel = b->duel != nullptr;
    f.a_casting = a->IsNonMeleeSpellCast(false);
    f.b_casting = b->IsNonMeleeSpellCast(false);
    f.a_looting = !a->GetLootGUID().IsEmpty();
    f.b_looting = !b->GetLootGUID().IsEmpty();
    f.same_map = a->GetMap() == b->GetMap();
    f.same_phase = a->InSamePhase(b) && PhaseMask(a) == PhaseMask(b);
    f.distance = f.same_map ? a->GetDistance(b) : 1e9;
    f.los = f.same_map && a->IsWithinLOSInMap(b);
    f.a_health_pct = a->GetHealthPct();
    f.b_health_pct = b->GetHealthPct();
    Body const* la = Find(a);
    Body const* lb = Find(b);
    f.a_ledger_active = la && la->ledger.Active();
    f.b_ledger_active = lb && lb->ledger.Active();
    return DuelCore::NearbyPair(f);
}

/** AiMmoContinuousDuelNative.h Stop: only the native duel of this exact consumed pair, never a forfeit. */
void Stop(Player* a, Player* b, char const* reason)
{
    std::uint64_t const now = Adapter::EpochMs();
    Body* la = Find(a);
    Body* lb = Find(b);
    // Never the forfeit opcode: it reports WON and could fabricate fight completion.
    bool const exact = a && b && la && lb &&
        DuelCore::CurrentNativePair(la->ledger, lb->ledger, NativeFacts(a, b),
                                    std::min(now, la->ledger.request.expires - 1), g_boot, false);
    if (exact)
        a->DuelComplete(DUEL_INTERRUPTED);
    if (la)
        la->ledger.Fail(now, reason);
    if (lb && la && DuelCore::Reciprocal(la->ledger.request, lb->ledger.request))
        lb->ledger.Fail(now, reason);
}

DuelCore::DuelState StateOf(Player const* p)
{
    if (!p->duel)
        return DuelCore::DuelState::None;
    switch (p->duel->State)
    {
        case DUEL_STATE_CHALLENGED:  return DuelCore::DuelState::Challenged;
        case DUEL_STATE_COUNTDOWN:   return DuelCore::DuelState::Countdown;
        case DUEL_STATE_IN_PROGRESS: return DuelCore::DuelState::InProgress;
        default:                     return DuelCore::DuelState::Completed;
    }
}

/** AiMmoContinuousDuelNative.h Drive, for one body (world thread). */
void Drive(Player* p)
{
    Body* self = Find(p);
    if (!self || !self->ledger.Active())
        return;
    Ledger& lease = self->ledger;
    std::string const holder = self->holder;
    Player* peer = Adapter::Instance().FindPlayer(lease.request.peer);
    std::uint64_t const now = Adapter::EpochMs();
    bool const running = DuelCore::Running(lease);
    Body* other = Find(peer);

    DuelCore::DriveFacts f;
    f.enabled = Enabled();
    f.boot_matches = g_boot.Matches(lease.request.boot);
    f.peer_found = peer != nullptr;
    f.safe_body = Safe(p, running, holder);
    f.safe_peer = Safe(peer, running, holder);
    f.same_map = peer && p->GetMap() == peer->GetMap();
    f.load_ready = WorldLoadReady();
    f.current_pair = peer && other && DuelCore::CurrentPair(lease, other->ledger, now,
        Adapter::NativeGenerationOf(p), Adapter::NativeGenerationOf(peer), p->GetMapId(), peer->GetMapId(),
        PhaseMask(p), PhaseMask(peer));
    f.native_pair = peer && CurrentNativePair(p, peer, now);
    f.body_duel = p->duel != nullptr;
    f.peer_duel = peer && peer->duel;
    f.distance = f.same_map ? p->GetDistance(peer) : 1e9;
    f.los = f.same_map && p->IsWithinLOSInMap(peer);
    f.body_casting = p->IsNonMeleeSpellCast(false);
    f.peer_casting = peer && peer->IsNonMeleeSpellCast(false);
    f.body_initiator = p->duel && p->duel->Initiator == p;
    f.body_state = StateOf(p);
    f.body_in_combat = p->IsInCombat();

    DuelCore::DriveDecision const d = DuelCore::Drive(lease, f, now);
    switch (d.action)
    {
        case DuelCore::DriveAction::Stop:
            Stop(p, peer, d.reason);
            break;
        case DuelCore::DriveAction::Cast:
            p->CastSpell(peer, DuelCore::kDuelSpell);   // the normal request; its receipt is OnDuelRequest
            break;
        case DuelCore::DriveAction::Accept:
            // The normal accept handler (3.3.5: HandleDuelAcceptedOpcode with the arbiter).
            p->GetSession()->HandleDuelAccepted(*p->m_playerData->DuelArbiter);
            break;
        case DuelCore::DriveAction::Attack:
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
            Playerbot::API(p).start_attack(peer->GetGUID());   // "attack duel opponent"; class combat then owns it
#else
            p->Attack(peer, true);
#endif
            break;
        case DuelCore::DriveAction::None:
            break;
    }
}

void Tick(std::uint64_t /*now*/)
{
    if (!Adapter::Instance().Enabled())
        return;
    std::lock_guard<std::recursive_mutex> lock(g_mtx);
    std::vector<std::uint64_t> active;
    for (auto const& [guid, body] : g_bodies)
        if (body.ledger.Active())
            active.push_back(guid);
    for (std::uint64_t guid : active)
        if (Player* p = Adapter::Instance().FindPlayer(guid))
            Drive(p);
}

// ---------- receipt sites (map threads) ----------

void NativeRequested(Player* challenger, Player* target)
{
    std::lock_guard<std::recursive_mutex> lock(g_mtx);
    std::uint64_t const now = Adapter::EpochMs();
    if (Enabled() && CurrentNativePair(challenger, target, now))
        DuelCore::RequestedPair(Find(challenger)->ledger, Find(target)->ledger, now, Arbiter(challenger));
}

void NativeStarted(Player* a, Player* b)
{
    std::lock_guard<std::recursive_mutex> lock(g_mtx);
    std::uint64_t const now = Adapter::EpochMs();
    if (Enabled() && CurrentNativePair(a, b, now))
        DuelCore::StartedPair(Find(a)->ledger, Find(b)->ledger, now, NativeTime::SteadyMs());
}

void NativeDamageFinish(Player* loser)
{
    std::lock_guard<std::recursive_mutex> lock(g_mtx);
    Player* winner = loser && loser->duel ? loser->duel->Opponent : nullptr;
    if (!Enabled() || !winner || !CurrentNativePair(loser, winner, Adapter::EpochMs()))
        return;
    Ledger& l = Find(loser)->ledger;
    Ledger& w = Find(winner)->ledger;
    if (l.phase == "started" && w.phase == "started")
        l.damageFinish = w.damageFinish = true;
}

void NativeEnded(Player* loser, Player* winner, int type)
{
    std::lock_guard<std::recursive_mutex> lock(g_mtx);
    std::uint64_t const now = Adapter::EpochMs();
    if (Enabled() && CurrentNativePair(loser, winner, now))
        DuelCore::EndPair(Find(loser)->ledger, Find(winner)->ledger, now, type, static_cast<std::uint32_t>(Guid(winner)));
}

class ai_soul_duel_player : public PlayerScript
{
public:
    ai_soul_duel_player() : PlayerScript("ai_soul_duel_player") { }

    void OnDuelRequest(Player* target, Player* challenger) override { NativeRequested(challenger, target); }
    void OnDuelStart(Player* player1, Player* player2) override { NativeStarted(player1, player2); }
    void OnDuelEnd(Player* winner, Player* loser, DuelCompleteType type) override
    {
        NativeEnded(loser, winner, static_cast<int>(type));
    }
};

// ---------- params ----------

std::uint64_t UintOf(rapidjson::Value const& o, char const* key)
{
    auto it = o.FindMember(key);
    return it != o.MemberEnd() && it->value.IsUint64() ? it->value.GetUint64() : 0;
}

std::string StringOf(rapidjson::Value const& o, char const* key)
{
    auto it = o.FindMember(key);
    return it != o.MemberEnd() && it->value.IsString() ? std::string(it->value.GetString(), it->value.GetStringLength()) : std::string();
}

bool Parse(rapidjson::Document& d, std::string const& json)
{
    return !d.Parse(json.c_str()).HasParseError() && d.IsObject();
}

DuelCore::Observation ObservationOf(Player* a, Player* b)
{
    DuelCore::Observation o;
    o.character_guid = static_cast<std::uint32_t>(Guid(a));
    o.peer_character_guid = static_cast<std::uint32_t>(Guid(b));
    o.native_generation = Adapter::NativeGenerationOf(a);
    o.peer_native_generation = Adapter::NativeGenerationOf(b);
    o.map_id = a->GetMapId();
    o.actor_phase_mask = PhaseMask(a);
    o.peer_phase_mask = PhaseMask(b);
    o.distance_yards = a->GetDistance(b);
    return o;
}

/** ReadSoulDuelObservation: nullopt when the pair is not executable now. */
std::optional<DuelCore::Observation> Observe(Player* a, Player* b)
{
    if (!Enabled() || !NearbyPair(a, b) || !WorldLoadReady())
        return std::nullopt;
    return ObservationOf(a, b);
}

// ---------- reader duel_peers ----------

ReaderResult ReadDuelPeers(ReaderCall const& call)
{
    std::lock_guard<std::recursive_mutex> lock(g_mtx);
    ReaderResult r;
    rapidjson::Document params;
    if (!call.params || !Parse(params, *call.params))
        params.SetObject();
    Player* body = call.body;
    std::string const observed = std::to_string(call.now_ms);
    if (std::uint64_t const peerGuid = UintOf(params, "peer"))
    {
        Player* peer = peerGuid != call.guid ? Adapter::Instance().FindPlayer(peerGuid) : nullptr;
        std::optional<DuelCore::Observation> const o = peer ? Observe(body, peer) : std::nullopt;
        if (!o)
        {
            r.json = "{\"observed_at_ms\":" + observed + ",\"available\":false}";
            return r;
        }
        r.snapshot = DuelCore::ObservationSnapshot(*o);
        std::string row = DuelCore::ObservationJson(*o);
        row.pop_back();
        r.json = row + ",\"available\":true,\"observed_at_ms\":" + observed + ",\"snapshot\":\"" + r.snapshot + "\"}";
        return r;
    }
    // D.opportunities: the players within range sorted by guid, the first max of them; rows only for exact cohort
    // peers whose native pair is executable now. Enumerating is not sampling: nothing outside the cohort is read.
    double range = DuelCore::kPairRange;
    if (auto it = params.FindMember("range"); it != params.MemberEnd() && it->value.IsNumber())
        range = std::clamp(it->value.GetDouble(), 0.0, double(DuelCore::kPairRange));
    std::size_t max = DuelCore::kPeerScanMax;
    if (std::uint64_t const m = UintOf(params, "max"))
        max = std::min<std::size_t>(m, DuelCore::kPeerScanMax);
    std::string rows;
    if (Enabled() && body && Selected(call.guid))
    {
        std::list<Player*> near;
        body->GetPlayerListInGrid(near, static_cast<float>(range));
        std::vector<Player*> sorted(near.begin(), near.end());
        std::sort(sorted.begin(), sorted.end(), [](Player const* x, Player const* y) { return Guid(x) < Guid(y); });
        if (sorted.size() > max)
            sorted.resize(max);
        for (Player* peer : sorted)
        {
            if (peer == body || !Selected(Guid(peer)))
                continue;
            if (std::optional<DuelCore::Observation> const o = Observe(body, peer))
            {
                if (!rows.empty())
                    rows += ',';
                rows += DuelCore::ObservationJson(*o);
            }
        }
    }
    r.json = "{\"observed_at_ms\":" + observed + ",\"peers\":[" + rows + "]}";
    return r;
}

// ---------- durable consume-before-dispatch markers (3.3.5 *.once directories) ----------

bool ConsumeOnce(std::string const& name)
{
    std::string dir = sConfigMgr->GetStringDefault("LogsDir", "");
    if (!dir.empty() && dir.back() != '/')
        dir += '/';
    return mkdir((dir + "ai-mmo-duel-" + name + ".once").c_str(), 0700) == 0;
}

// ---------- lease duel_pair ----------

class DuelPairLease : public SoulHeldLease
{
public:
    ~DuelPairLease() override { ReleasePeer(); }

    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        std::lock_guard<std::recursive_mutex> lock(g_mtx);
        rapidjson::Document a;
        if (!Parse(a, paramsJson))
            return Denied("invalid_params");
        Player* p = call.body;
        std::uint64_t const now = call.now_ms;
        std::string const pair = StringOf(a, "pair_id");
        std::string const peerLease = StringOf(a, "peer_lease_id");
        std::string const& lease = *call.lease_id;
        std::string const boot = Adapter::Instance().BootId();
        std::uint64_t const peerGuid = UintOf(a, "peer");
        std::uint64_t const native = UintOf(a, "native_generation"), peerNative = UintOf(a, "peer_native_generation");
        std::uint64_t const map = UintOf(a, "map_id"), phase = UintOf(a, "actor_phase_mask"), peerPhase = UintOf(a, "peer_phase_mask");
        if (!Enabled() || !g_boot.Matches(boot))
            return Denied("native_duel_unavailable");
        Player* peer = peerGuid && peerGuid != call.guid ? Adapter::Instance().FindPlayer(peerGuid) : nullptr;
        // resolve(): the peer is the same login the pair was claimed for.
        if (!peer || Adapter::Instance().GenerationOf(peerGuid) != UintOf(a, "peer_generation"))
            return Denied("native_duel_peer_unavailable");
        if (!NearbyPair(p, peer) || !WorldLoadReady() || !DuelCore::ExpiryInBounds(call.expires_at_ms, now) ||
            Adapter::NativeGenerationOf(p) != native || Adapter::NativeGenerationOf(peer) != peerNative ||
            p->GetMapId() != map || PhaseMask(p) != phase || PhaseMask(peer) != peerPhase)
            return Denied("native_duel_scope_changed");
        Request ra{ pair, lease, peerLease, boot, static_cast<std::uint32_t>(call.guid), static_cast<std::uint32_t>(peerGuid),
                    static_cast<std::uint32_t>(map), static_cast<std::uint32_t>(phase), static_cast<std::uint32_t>(peerPhase),
                    native, peerNative, call.expires_at_ms };
        Request rb{ pair, peerLease, lease, boot, static_cast<std::uint32_t>(peerGuid), static_cast<std::uint32_t>(call.guid),
                    static_cast<std::uint32_t>(map), static_cast<std::uint32_t>(peerPhase), static_cast<std::uint32_t>(phase),
                    peerNative, native, call.expires_at_ms };
        Of(p);
        Of(peer);
        Body& la = *Find(p);
        Body& lb = *Find(peer);
        if (!la.ledger.CanAdmit(ra, now, true) || !lb.ledger.CanAdmit(rb, now, true))
            return Denied("native_duel_ledger_refused");
        // Both bodies' PlayerbotV2 soul slots: no autonomous class runs (the motor class included) while the pair
        // holds them; one holder per body stands in for 3.3.5's mutual exclusion between native motors.
        if (std::optional<AdmitResult> denied = TakeHold(call, SoulClass::kAll))
            return *denied;
        if (std::string const held = AcquireSoulHold(peer, lease, *call.adapter, SoulClass::kAll); !held.empty())
        {
            DropHold();
            return Denied(held);
        }
        peerGuid_ = peerGuid;
        peerHold_ = lease;
        // Both independently claimed plans are consumed before either participant can request/accept. Each lease
        // has persistent replay protection across a native restart; a partial marker failure stays uncertain,
        // never replayed.
        if (!ConsumeOnce("pair-" + pair) || !ConsumeOnce("lease-" + lease) || !ConsumeOnce("lease-" + peerLease))
        {
            DropHold();
            ReleasePeer();
            return Denied("native_duel_replay_marker_failed");
        }
        bool const admitted = la.ledger.Admit(ra, now, true) && lb.ledger.Admit(rb, now, true);
        if (!admitted)
        {
            Stop(p, peer, "native_duel_pair_admission_failed");
            DropHold();
            ReleasePeer();
            return Denied("native_duel_pair_admission_failed");
        }
        la.holder = lb.holder = lease;
        AdmitResult ok;
        ok.admitted = true;
        ok.native_reason = "native_duel_pair_admitted";   // admission is not request/start/end proof
        ok.phase = "admitted";
        return ok;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& call) override
    {
        std::lock_guard<std::recursive_mutex> lock(g_mtx);
        Body* self = Find(call.body);
        if (!self || self->ledger.request.lease != *call.lease_id)
            return Ended("failed", "native_duel_ledger_lost", "{}");
        Ledger const& l = self->ledger;
        if (l.Active())
        {
            if (l.phase == phase_)
                return std::nullopt;
            phase_ = l.phase;
            return LeaseOutcome{ l.phase, false, {}, {} };
        }
        // ReadSoulDuelReceipt on both bodies: the peer's only while it is the same in-world bot login.
        std::string peerReceipt = "null";
        Player* peer = Adapter::Instance().FindPlayer(l.request.peer);
        Body* other = Find(peer);
        if (peer && BotSession(peer) && peer->IsInWorld() && other && other->ledger.request.lease == l.request.peerLease &&
            Adapter::NativeGenerationOf(peer) == other->ledger.request.generation)
            peerReceipt = DuelCore::ReceiptJson(other->ledger);
        return Ended(l.phase, l.reason,
                     "{\"duel_receipt\":" + DuelCore::ReceiptJson(l) + ",\"peer_duel_receipt\":" + peerReceipt + "}");
    }

    void Cancel(LeaseCall const& call, std::string const& /*reason*/) override
    {
        std::lock_guard<std::recursive_mutex> lock(g_mtx);
        // A revoked or cancelled lease cannot leave a pair running without its holds.
        if (Body* self = Find(call.body); self && self->ledger.Active() && self->ledger.request.lease == *call.lease_id)
            Stop(call.body, Adapter::Instance().FindPlayer(self->ledger.request.peer), "native_duel_scope_or_readiness_changed");
        DropHold();
        ReleasePeer();
    }

private:
    static AdmitResult Denied(std::string reason)
    {
        AdmitResult r;
        r.admitted = false;
        r.native_reason = std::move(reason);
        return r;
    }

    std::optional<LeaseOutcome> Ended(std::string phase, std::string reason, std::string receipt)
    {
        ReleasePeer();
        return Terminal(std::move(phase), std::move(reason), std::move(receipt));
    }

    void ReleasePeer()
    {
        if (!peerHold_.empty())
            ReleaseSoulHold(peerGuid_, peerHold_);
        peerHold_.clear();
        peerGuid_ = 0;
    }

    std::uint64_t peerGuid_ = 0;
    std::string   peerHold_;
    std::string   phase_ = "admitted";
};

// ---------- action bot.duel_revoke ----------

Adapter::ActionOutcome Revoke(std::string const& json)
{
    Adapter::ActionOutcome out;
    rapidjson::Document a;
    if (!Parse(a, json))
    {
        out.error = "invalid_action";
        return out;
    }
    std::lock_guard<std::recursive_mutex> lock(g_mtx);
    Player* p = Adapter::Instance().FindPlayer(UintOf(a, "bot"));
    std::string const id = StringOf(a, "lease_id");
    std::uint64_t const generation = UintOf(a, "native_generation");
    Body* self = Find(p);
    bool const exact = self && self->ledger.Active() && self->ledger.request.lease == id &&
        Adapter::NativeGenerationOf(p) == generation && self->ledger.request.generation == generation;
    if (exact)
        Stop(p, Adapter::Instance().FindPlayer(self->ledger.request.peer), "soul_duel_plan_revoked");
    out.data_json = std::string("{\"revoked\":") + (exact ? "true" : "false") + "}";
    return out;
}

// ---------- duel time ----------

DuelCore::DuelTimeFacts TimeFacts(Player* p, Player* peer, NativeTime::Sample const& s)
{
    DuelCore::DuelTimeFacts t;
    t.sample_eligible = s.eligible;
    t.has_peer = peer != nullptr;
    if (!peer)
        return t;
    Body* self = Find(p);
    Body* other = Find(peer);
    std::string const holder = self ? self->holder : std::string();
    t.enabled = Enabled();
    t.safe_body = Safe(p, true, holder);
    t.safe_peer = Safe(peer, true, holder);
    t.native_pair = CurrentNativePair(p, peer, s.wall);
    t.body_started = self && self->ledger.phase == "started";
    t.peer_started = other && other->ledger.phase == "started";
    t.body_in_progress = p->duel && p->duel->State == DUEL_STATE_IN_PROGRESS;
    t.peer_in_progress = peer->duel && peer->duel->State == DUEL_STATE_IN_PROGRESS;
    t.body_started_steady = self ? self->ledger.startedSteady : 0;
    t.peer_started_steady = other ? other->ledger.startedSteady : 0;
    t.moving = p->isMoving();
    t.los = p->IsWithinLOSInMap(peer);
    return t;
}

void Scope(NativeTime::Sample& s, Request const& r)
{
    s.lease = r.lease; s.adapter = "duel"; s.target = r.peer; s.expires = r.expires;
    s.pair = r.pair; s.peerLease = r.peerLease; s.peerGeneration = r.peerGeneration;
}

void CaptureDuelCast(Player* p, NativeTime::Sample& s)
{
    std::lock_guard<std::recursive_mutex> lock(g_mtx);
    Player* peer = p && p->duel ? p->duel->Opponent : nullptr;
    if (!s.eligible || !peer)
        return;
    DuelCore::DuelTimeFacts const t = TimeFacts(p, peer, s);
    Spell const* cast = p->GetCurrentSpell(CURRENT_GENERIC_SPELL);
    DuelCore::DuelCastFacts c;
    c.has_cast = cast != nullptr;
    if (cast)
    {
        c.preparing = cast->getState() == SPELL_STATE_PREPARING;
        c.has_info = cast->GetSpellInfo() != nullptr;
        c.positive = c.has_info && cast->GetSpellInfo()->IsPositive();
        c.caster_is_body = cast->GetCaster() == p;
        c.original_is_body = cast->GetOriginalCaster() == p;
        c.triggered = cast->IsTriggered();
        c.targets_peer = cast->m_targets.GetUnitTargetGUID() == peer->GetGUID();
        c.remaining = cast->GetRemainingCastTime();
        c.created_steady = cast->AiSoulCreatedSteadyMs();
    }
    if (!DuelCore::DuelCastCredited(t, c, s.steady))
        return;
    Scope(s, Find(p)->ledger.request);
    s.casting = true;
    s.cast = Fold(cast->m_castId);   // the same native Spell observation, not just the same spell id
    s.spell = cast->GetSpellInfo()->Id;
    s.remaining = static_cast<std::uint64_t>(cast->GetRemainingCastTime());
}

void CaptureDuelMelee(Player* p, NativeTime::Sample& s)
{
    std::lock_guard<std::recursive_mutex> lock(g_mtx);
    Player* peer = p && p->duel ? p->duel->Opponent : nullptr;
    if (!s.eligible || !s.lease.empty() || !peer)
        return;
    DuelCore::DuelTimeFacts const t = TimeFacts(p, peer, s);
    DuelCore::DuelMeleeFacts m;
    m.lease_empty = s.lease.empty();
    m.casting = p->IsNonMeleeSpellCast(false);
    m.victim_is_peer = p->GetVictim() == peer;
    m.melee_attacking = p->HasUnitState(UNIT_STATE_MELEE_ATTACKING);
    m.in_melee_range = p->IsWithinMeleeRange(peer);
    if (!DuelCore::DuelMeleeCredited(t, m))
        return;
    Scope(s, Find(p)->ledger.request);
    s.enemy = Coordination::GuidToken(peer);   // the damage observer's victim token
    s.melee = true;
}

} // namespace

void Configure(std::string const& configJson)
{
    rapidjson::Document a;
    if (!Parse(a, configJson))
        return;
    bool enabled = false;
    std::unordered_set<std::uint64_t> cohort;
    if (auto d = a.FindMember("soul_duel"); d != a.MemberEnd() && d->value.IsObject())
    {
        if (auto e = d->value.FindMember("enabled"); e != d->value.MemberEnd() && e->value.IsBool())
            enabled = e->value.GetBool();
        if (auto g = d->value.FindMember("guids"); g != d->value.MemberEnd() && g->value.IsArray())
            for (auto const& guid : g->value.GetArray())
                if (guid.IsUint64() && guid.GetUint64() > 0 && guid.GetUint64() <= 0xffffffffULL && cohort.size() < 100)
                    cohort.insert(guid.GetUint64());
    }
    // The 3.3.5 cohort is exact or empty (AiMmoContinuousDuel::Cohort); the sidecar sends it that way.
    enabled = enabled && !cohort.empty();
    bool changed = false;
    {
        std::lock_guard<std::mutex> lock(g_cohortMtx);
        changed = enabled != Enabled() || cohort != g_cohort;
        g_cohort = std::move(cohort);
    }
    g_enabled.store(enabled, std::memory_order_release);
    if (changed)
        TC_LOG_INFO("server.worldserver", "[ai-soul-duel] continuous duels {} ({} cohort bodies)", enabled ? "on" : "off",
                    [] { std::lock_guard<std::mutex> lock(g_cohortMtx); return g_cohort.size(); }());
}

void Register(Adapter& adapter)
{
    // A fresh boot fences predecessor duel motors before the sidecar can retire their plans (09_native_sessions.lua).
    g_boot.Bind(adapter.BootId());
    SoulProtocol& protocol = adapter.Protocol();
    protocol.RegisterReader("duel_peers", &ReadDuelPeers);
    LeaseAdapterSpec spec;
    spec.reader = "duel_peers";
    spec.make = [] { return std::make_unique<DuelPairLease>(); };
    protocol.RegisterLeaseAdapter("duel_pair", std::move(spec));
    adapter.RegisterAction("bot.duel_revoke", &Revoke);
    adapter.RegisterTick(&Tick);
    NativeTime::RegisterContributor(NativeTime::Stage::DuelCast, &CaptureDuelCast);
    NativeTime::RegisterContributor(NativeTime::Stage::DuelMelee, &CaptureDuelMelee);
    // 3.3.5 AcceptDuelAction: an enabled cohort body never auto-accepts; its duels are the paired motor's.
    RegisterFenceClasses([](Player* p) -> std::uint32_t {
        return p && Enabled() && Selected(Guid(p)) ? SoulClass::kSocial : 0u;
    });
    SetAiSoulDuelFinishObserver(&NativeDamageFinish);
}

void AddScripts()
{
    new ai_soul_duel_player();
}

} // namespace AiSoul::Duel
