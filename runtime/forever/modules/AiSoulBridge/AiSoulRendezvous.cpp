// SPDX-License-Identifier: GPL-2.0-or-later
// F16 meetings and rendezvous on WoW Forever. See AiSoulRendezvous.h for the reader / lease map.
//
// Ported from the 3.3.5 realm's runtime/native/AiMmoRendezvous.h, AiMmoRendezvousTarget.h, AiMmoRendezvousLua.h,
// AiMmoMeetingSite.h, AiMmoMeetingPermit.h (AiSoulRendezvousCore.h) and the mod-playerbots-rendezvous(-activity,
// -cancellation-upgrade, -load-gate-upgrade, -selection, -solo-pause) / mod-ale-rendezvous* / mod-ale-meeting-*
// patches. The sidecar (adapter/meetings/*) owns consent, durable agreement, dispatch authorization, observation
// publishing and failure reconciliation exactly as lua/scripts/30-38_*.lua did.
//
// How the 3.3.5 mod-playerbots pieces map onto PlayerbotV2:
//   PlayerbotAI::rendezvousTarget / rendezvousCancellation   g_bodies[guid] scoped to the BotAI instance serial
//   travel target + MoveToTravelTarget + priority multiplier   the body's soul hold (lease classes + motor) and
//                                                               this family's ground motor (DriveLeg)
//   "new rpg" suppression / PausedSoloQuest + ResumeSolo       the hold suppresses PlayerbotV2's own quest pursuit
//                                                               while the leg is active; releasing it resumes it
//   travel target forced / auction travel / owned quest        another soul hold on the body (SoulHeldByOther)
//   HasRealPlayerMaster / travel strategy                      an owned companion / an owner order (manual mode)
//   TravelNodeMap::getFullPath (walking nodes only)            UnifiedTravelGraph::FindRoute (Walk legs only)
//   flying mount leg (mod-playerbots-rendezvous-flying)        none: Classic has no flying, every leg walks

#include "AiSoulRendezvous.h"
#include "AiSoulAdapter.h"
#include "AiSoulLeaseGate.h"
#include "AiSoulMaterialTrade.h"
#include "AiSoulRendezvousCore.h"
#include "AiSoulSnapshots.h"
#include "AiSoulWorldTick.h"

#include "Bag.h"
#include "CellImpl.h"
#include "Creature.h"
#include "CreatureData.h"
#include "DB2Stores.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "GridNotifiers.h"
#include "GridNotifiersImpl.h"
#include "Item.h"
#include "Log.h"
#include "Map.h"
#include "MotionMaster.h"
#include "ObjectAccessor.h"
#include "ObjectMgr.h"
#include "PathGenerator.h"
#include "PhasingHandler.h"
#include "Player.h"
#include "QuestDef.h"
#include "Timer.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Api/PlayerbotAPI.h"
#include "Bot/BotAI.h"
#include "Bot/BotRegistry.h"
#include "Bot/BotSnapshot.h"
#include "Fleet/OwnerRegistry.h"
#include "GameTime.h"
#include "Services.h"
#include "Threading/SnapshotPublisher.h"
#include "Travel/UnifiedTravelGraph.h"
#endif

#include <rapidjson/document.h>

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <list>
#include <optional>
#include <sstream>
#include <sys/stat.h>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace AiSoul
{

namespace
{

using namespace Rendezvous;

// The leg's soul hold: every autonomous class plus the motor (the body is driven by DriveLeg). Survival, upkeep and
// fighting back stay with PlayerbotV2, as combat actions kept their precedence over the 3.3.5 rendezvous multiplier.
constexpr std::uint32_t kLegMask = SoulClass::kLeaseDefault | SoulClass::kMotor;
constexpr float kCandidateRange = 100.0f;
constexpr std::size_t kCandidatesPerActor = 32;
constexpr std::uint32_t kRouteRecheckMs = 15000;
constexpr float kWaypointReach = 10.0f;
constexpr float kRouteReach = 250.0f;

bool Configured(char const* key, char const* expected)
{
    char const* value = std::getenv(key);
    return value && std::string(value) == expected;
}

bool EvidenceEnabled()
{
    return Configured("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED", "1");
}

bool DynamicEnabled()
{
    return Configured("AI_MMO_DYNAMIC_MEETINGS_ENABLED", "1");
}

std::string ClaimPath(std::string const& name)
{
    std::string dir = sLog->GetLogsDir();
    if (!dir.empty() && dir.back() != '/')
        dir += '/';
    return dir + name;
}

std::string Bool(bool v)
{
    return v ? "true" : "false";
}

std::string Num(double v)
{
    if (!std::isfinite(v))
        return "null";
    std::ostringstream out;
    out.precision(9);
    out << v;
    return out.str();
}

// ---------- params -------------------------------------------------------------------

struct Json
{
    rapidjson::Document doc;
    bool ok = false;

    explicit Json(std::string const* text) { ok = text && !doc.Parse(text->c_str()).HasParseError() && doc.IsObject(); }
    explicit Json(std::string const& text) : Json(&text) { }

    std::optional<std::uint64_t> U(char const* key, std::uint64_t max = 0xFFFFFFFFull) const
    {
        if (!ok)
            return std::nullopt;
        auto it = doc.FindMember(key);
        if (it == doc.MemberEnd() || !it->value.IsUint64() || it->value.GetUint64() > max)
            return std::nullopt;
        return it->value.GetUint64();
    }
    std::optional<std::string> S(char const* key) const
    {
        if (!ok)
            return std::nullopt;
        auto it = doc.FindMember(key);
        if (it == doc.MemberEnd() || !it->value.IsString())
            return std::nullopt;
        return std::string(it->value.GetString(), it->value.GetStringLength());
    }
};

ReaderResult ReaderError(char const* error)
{
    ReaderResult r;
    r.ok = false;
    r.error = error;
    return r;
}

AdmitResult Denied(char const* reason)
{
    AdmitResult r;
    r.admitted = false;
    r.native_reason = reason;
    return r;
}

// ---------- bodies ---------------------------------------------------------------------

bool IsBotSession(Player const* p)
{
    return p && p->GetSession() && p->GetSession()->IsBot();
}

/** GET_PLAYERBOT_AI(p) != nullptr: a PlayerbotV2 bot body in the world. */
bool BotBody(Player const* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return IsBotSession(p) && p->IsInWorld() && Playerbot::Services::Initialized() &&
           Playerbot::Services::Registry().ai(p->GetGUID().GetCounter()) != nullptr;
#else
    (void)p;
    return false;
#endif
}

/** HasRealPlayerMaster (an owned companion) or a standing owner order (3.3.5: the travel strategy is not running). */
bool OwnerDriven(Player const* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    std::uint64_t const id = p->GetGUID().GetCounter();
    if (Playerbot::Services::Owners().GetOwner(id).account_id != 0)
        return true;
    Playerbot::BotAI* ai = Playerbot::Services::Registry().ai(id);
    return !ai || ai->is_manual_mode(GameTime::GetGameTimeMS());
#else
    (void)p;
    return true;
#endif
}

/** The PlayerbotV2 quest the body is pursuing on its own (3.3.5: NewRpgInfo::DoQuest without a commitment). */
std::uint32_t SoloQuest(Player const* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    auto snap = Playerbot::Services::Snapshots().latest(p->GetGUID().GetCounter());
    return snap ? snap->quest_log.current_quest_id : 0;
#else
    (void)p;
    return 0;
#endif
}

/** WorldPosition::isOverworld: an open-world continent. */
bool Overworld(Player const* p)
{
    MapEntry const* map = p->GetMap() ? p->GetMap()->GetEntry() : nullptr;
    return map && map->IsContinent() && !p->GetInstanceId();
}

/** The phase reported for a body or spawn: its lowest phase id, 1 when unphased (3.3.5's default phase mask). */
std::uint32_t PhaseValue(PhaseShift const& shift)
{
    auto const& phases = shift.GetPhases();
    return phases.empty() ? 1u : static_cast<std::uint32_t>(phases.begin()->Id);
}

PhaseShift SpawnPhase(CreatureData const& spawn)
{
    PhaseShift shift;
    PhasingHandler::InitDbPhaseShift(shift, spawn.phaseUseFlags, std::uint16_t(spawn.phaseId), spawn.phaseGroup);
    return shift;
}

std::uint64_t LoginOf(Player const* p)
{
    return Adapter::Instance().GenerationOf(p->GetGUID().GetCounter());
}

std::uint32_t LastTick()
{
    return WorldTicks().GetLastUpdateTime();
}

std::uint32_t P95Tick()
{
    return WorldTicks().GetPercentile(95);
}

bool LoadIsReady()
{
    return LoadReady(LastTick(), P95Tick());
}

double Distance(Player const* p, double x, double y, double z)
{
    return std::hypot(std::hypot(p->GetPositionX() - x, p->GetPositionY() - y), p->GetPositionZ() - z);
}

// ---------- the per-body leg (AiMmoRendezvousTarget) -------------------------------------

struct Target
{
    std::string   operation;
    std::uint32_t spawn = 0;
    std::uint32_t map = 0;
    float         x = 0, y = 0, z = 0;           // the meeting point (the spawn's position)
    std::uint32_t phase = 0;                     // the body's phase at installation (Destination::phase)
    float         wx = 0, wy = 0, wz = 0;        // the current waypoint
    Leg           leg;
    std::uint32_t routeChecked = 0;
    bool          routeAttempted = false;
    std::vector<G3D::Vector3> groundRoute;
    std::size_t   groundRouteCursor = 0;
    std::string   holder;                        // the pair lease that took the soul hold
    bool          held = false;                  // the hold is still ours
    bool          handedOff = false;             // material trade took over at the meeting (no motor, hold released)
    bool          moveIssued = false;
    float         mx = 0, my = 0, mz = 0;        // the last commanded waypoint
};

struct BodyRecord
{
    std::uint64_t native = 0;                    // the PlayerbotV2 BotAI instance serial (one PlayerbotAI lifetime)
    std::optional<Target> target;
    Cancellation  cancellation;
};

std::unordered_map<std::uint64_t, BodyRecord> g_bodies;

/** The body's record for its current BotAI; a new BotAI (relog) starts empty, as a new PlayerbotAI did. */
BodyRecord& RecordOf(Player const* p)
{
    std::uint64_t const native = Adapter::NativeGenerationOf(p);
    BodyRecord& r = g_bodies[p->GetGUID().GetCounter()];
    if (r.native != native)
    {
        r = BodyRecord{};
        r.native = native;
    }
    return r;
}

BodyRecord* FindRecord(Player const* p)
{
    auto it = g_bodies.find(p->GetGUID().GetCounter());
    return it != g_bodies.end() && it->second.native == Adapter::NativeGenerationOf(p) ? &it->second : nullptr;
}

void ReleaseHold(Player const* p, Target& t)
{
    if (t.held)
        ReleaseSoulHold(p->GetGUID().GetCounter(), t.holder);
    t.held = false;
}

/** AiMmoRendezvousScopeAuthorized: the body's installed meeting permit, else the configured operator trial. */
bool ScopeAuthorized(Player const* p, std::string const& operation, std::uint32_t spawn)
{
    if (!p || !EvidenceEnabled() || !Uuid(operation) || !spawn)
        return false;
    std::uint64_t const guid = p->GetGUID().GetCounter();
    if (MeetingPermitRegistry().HasActor(guid))
        return MeetingPermitRegistry().Allows(guid, LoginOf(p), operation, spawn, 0, false);
    char const* trial = std::getenv("AI_MMO_RENDEZVOUS_TRIAL_ID");
    char const* spawnText = std::getenv("AI_MMO_RENDEZVOUS_SPAWN_ID");
    std::uint32_t configured = 0;
    return trial && spawnText && Number(spawnText, configured) && operation == trial && spawn == configured &&
           Selected(std::getenv("AI_MMO_RENDEZVOUS_FIRST_GUID"), std::getenv("AI_MMO_RENDEZVOUS_SECOND_GUID"), guid);
}

/** AiMmoRendezvousAuthorized: in scope, not cancelled, and (dynamic) an unexpired permit for this body. */
bool Authorized(Player const* p, BodyRecord const& r, std::string const& operation, std::uint32_t spawn)
{
    if (!ScopeAuthorized(p, operation, spawn) || r.cancellation.Matches(operation, spawn))
        return false;
    std::uint64_t const guid = p->GetGUID().GetCounter();
    if (!MeetingPermitRegistry().HasActor(guid))
        return true;
    return DynamicEnabled() && MeetingPermitRegistry().Allows(guid, LoginOf(p), operation, spawn, Adapter::EpochMs(), true);
}

/**
 * AiMmoRendezvousTarget::JourneyIntact. `holder` is the leg's own hold (any other holder is another native motor:
 * auction travel, an owned quest, reagent travel, a duel); a handed-off leg ignores the trade's hold, as the 3.3.5 leg
 * only saw the trade window itself. `allowSoloQuest`: the body may be pursuing its own incomplete quest (readiness).
 */
bool JourneyIntact(Player* p, std::string const& holder, bool allowSoloQuest, bool handedOff = false)
{
    if (!BotBody(p) || (!handedOff && SoulHeldByOther(p->GetGUID().GetCounter(), holder)) || !p->IsAlive() || p->GetGroup() ||
        p->InBattleground() || p->InBattlegroundQueue() || p->IsBeingTeleported() || p->IsInFlight() || p->GetTradeData() ||
        OwnerDriven(p) || !Overworld(p))
        return false;
    if (!allowSoloQuest)
        return true;
    std::uint32_t const quest = SoloQuest(p);
    return !quest || p->GetQuestStatus(quest) == QUEST_STATUS_INCOMPLETE;
}

bool Eligible(Player* p, std::string const& holder, bool allowSoloQuest = false, bool handedOff = false)
{
    return JourneyIntact(p, holder, allowSoloQuest, handedOff) && !p->IsInCombat() && !p->IsNonMeleeSpellCast(false);
}

/** The spawn's faction reacts at least neutral to the body (3.3.5: Unit::GetFactionReactionTo >= REP_NEUTRAL). */
bool Friendly(Player const* p, FactionTemplateEntry const* faction)
{
    return WorldObject::GetFactionReactionTo(faction, p) >= REP_NEUTRAL;
}

FactionTemplateEntry const* SpawnFaction(CreatureData const* spawn)
{
    CreatureTemplate const* info = spawn ? sObjectMgr->GetCreatureTemplate(spawn->id) : nullptr;
    return info ? sFactionTemplateStore.LookupEntry(info->faction) : nullptr;
}

/** AiMmoMeetingSiteReachable, ground only: arrived, a distant leg for the bounded waypoint motor, or an exact path. */
bool SiteReachable(Player* p, CreatureData const& spawn)
{
    if (!p || p->GetMapId() != spawn.mapId)
        return false;
    float const remaining = p->GetDistance(spawn.spawnPoint.GetPositionX(), spawn.spawnPoint.GetPositionY(), spawn.spawnPoint.GetPositionZ());
    if (!std::isfinite(remaining))
        return false;
    if (remaining <= kArrivalYards)
        return true;
    // No whole-continent path oracle: distant legs are admitted to the bounded waypoint motor, which proves progress
    // segment by segment and requires an exact navmesh path for the final leg.
    if (remaining > kRouteReach)
        return true;
    PathGenerator path(p);
    path.CalculatePath(spawn.spawnPoint.GetPositionX(), spawn.spawnPoint.GetPositionY(), spawn.spawnPoint.GetPositionZ(), false);
    auto const& points = path.GetPath();
    if (path.GetPathType() != PATHFIND_NORMAL || points.size() < 2)
        return false;
    auto const& end = points.back();
    return std::hypot(std::hypot(end.x - spawn.spawnPoint.GetPositionX(), end.y - spawn.spawnPoint.GetPositionY()),
                      end.z - spawn.spawnPoint.GetPositionZ()) <= kArrivalYards;
}

SitePoint PointOf(Player const* p)
{
    return SitePoint{ p->GetMapId(), p->GetPositionX(), p->GetPositionY(), p->GetPositionZ() };
}

SitePoint PointOf(CreatureData const& spawn)
{
    return SitePoint{ spawn.mapId, spawn.spawnPoint.GetPositionX(), spawn.spawnPoint.GetPositionY(), spawn.spawnPoint.GetPositionZ() };
}

/** ReadAiMmoRendezvousReadiness: read-only preflight; never installs, reserves or consumes the attempt. */
CreatureData const* Readiness(Player* p, std::string const& operation, std::uint32_t spawnId)
{
    if (!p || !BotBody(p) || !LoadIsReady())
        return nullptr;
    BodyRecord const* r = FindRecord(p);
    BodyRecord const empty{};
    if (!Authorized(p, r ? *r : empty, operation, spawnId) || !JourneyIntact(p, {}, true) || (r && r->target))
        return nullptr;
    // The 3.3.5 travel strategy and an unforced travel target: an owner order or another native motor holds the body.
    if (OwnerDriven(p) || SoulHeldByOther(p->GetGUID().GetCounter()))
        return nullptr;
    CreatureData const* spawn = sObjectMgr->GetCreatureData(spawnId);
    if (!spawn || spawn->mapId != p->GetMapId() || !p->GetPhaseShift().CanSee(SpawnPhase(*spawn)))
        return nullptr;
    FactionTemplateEntry const* faction = SpawnFaction(spawn);
    if (!faction || !Friendly(p, faction))
        return nullptr;
    double const distance = Distance(p, spawn->spawnPoint.GetPositionX(), spawn->spawnPoint.GetPositionY(), spawn->spawnPoint.GetPositionZ());
    if (!std::isfinite(distance) || distance > kMaxSiteYards)
        return nullptr;
    return spawn;
}

// AiMmoRendezvousTarget::AdvanceWaypoint, ground only.
void AdvanceWaypoint(Player* p, Target& t)
{
    if (!p || p->GetMapId() != t.map)
        return;
    t.routeChecked = getMSTime();
    double const remaining = Distance(p, t.x, t.y, t.z);
    if (!std::isfinite(remaining) || remaining <= kArrivalYards)
    {
        t.wx = t.x; t.wy = t.y; t.wz = t.z;
        return;
    }
    t.wx = p->GetPositionX(); t.wy = p->GetPositionY(); t.wz = p->GetPositionZ();
    if (!t.routeAttempted)
    {
        t.routeAttempted = true;
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
        // PlayerbotV2's travel graph supplies the non-greedy detours a local path cannot find around cliffs, buildings
        // and zone boundaries. Only walking legs on this map: the rendezvous owns walking and never becomes a teleport,
        // a taxi, a ship or a hearth.
        using namespace Playerbot::V2::Travel;
        if (Playerbot::Services::Initialized() && Playerbot::Services::TravelGraph().IsInitialized())
        {
            RouteRequest req;
            req.bot = p;
            req.from_map = p->GetMapId();
            req.from_x = p->GetPositionX(); req.from_y = p->GetPositionY(); req.from_z = p->GetPositionZ();
            req.to_map = t.map;
            req.to_x = t.x; req.to_y = t.y; req.to_z = t.z;
            req.allow_hearth = false;
            req.validate_source_walk = true;
            Route const route = Playerbot::Services::TravelGraph().FindRoute(req);
            if (route.ok && !route.legs.empty() && route.legs.size() <= 20000)
            {
                RouteLeg const& last = route.legs.back();
                bool walking = last.to_map == t.map &&
                               std::hypot(std::hypot(last.to_x - t.x, last.to_y - t.y), last.to_z - t.z) <= kArrivalYards;
                for (RouteLeg const& leg : route.legs)
                    walking = walking && leg.kind == EdgeKind::Walk && leg.to_map == t.map;
                if (walking)
                    for (RouteLeg const& leg : route.legs)
                        t.groundRoute.emplace_back(leg.to_x, leg.to_y, leg.to_z);
            }
        }
#endif
    }
    if (!t.groundRoute.empty())
    {
        std::function<float(G3D::Vector3 const&)> distanceTo = [p](G3D::Vector3 const& v) {
            return float(Distance(p, v.x, v.y, v.z));
        };
        std::size_t const selected = SelectWaypoint(t.groundRoute, t.groundRouteCursor, distanceTo);
        if (selected < t.groundRoute.size())
        {
            G3D::Vector3 const& w = t.groundRoute[selected];
            t.wx = w.x; t.wy = w.y; t.wz = w.z;
            return;
        }
    }
    // The fallback is local and exact. It never guesses a distant point: require a complete native path ending inside
    // the arrival envelope.
    PathGenerator path(p);
    path.CalculatePath(t.x, t.y, t.z, false);
    auto const& points = path.GetPath();
    if (path.GetPathType() != PATHFIND_NORMAL || points.size() < 2)
        return;
    auto const& end = points.back();
    double const left = std::hypot(std::hypot(t.x - end.x, t.y - end.y), t.z - end.z);
    if (std::isfinite(left) && left <= kArrivalYards)
    {
        t.wx = end.x; t.wy = end.y; t.wz = end.z;
    }
}

/** The leg still owns the body's movement: its hold, or a deliberate handoff to the material trade at the meeting. */
bool OwnsDestination(Player const* p, Target const& t)
{
    if (t.handedOff)
        return true;
    std::optional<SoulHoldInfo> hold = QuerySoulHold(p->GetGUID().GetCounter());
    return t.held && hold && hold->holder == t.holder;
}

/** The leg ended: release the soul hold (3.3.5 ResumeSolo: the body's own quest pursuit resumes). */
void EndLeg(Player* p, Target& t)
{
    ReleaseHold(p, t);
}

// AiMmoRendezvousTarget::Observe.
Leg::State Observe(Player* p, BodyRecord& r)
{
    Target& t = *r.target;
    if (!t.leg.Active())
        return t.leg.state;
    if (p->GetMapId() == t.map && Distance(p, t.x, t.y, t.z) > kArrivalYards && Distance(p, t.wx, t.wy, t.wz) <= kWaypointReach)
        AdvanceWaypoint(p, t);
    else if (p->GetMapId() == t.map && !p->isMoving() && Distance(p, t.x, t.y, t.z) > kArrivalYards &&
             Distance(p, t.wx, t.wy, t.wz) > kWaypointReach && std::uint32_t(getMSTime() - t.routeChecked) >= kRouteRecheckMs)
        AdvanceWaypoint(p, t);
    Leg::State const before = t.leg.state;
    t.leg.CheckOwnership(getMSTime(), Authorized(p, r, t.operation, t.spawn), OwnsDestination(p, t));
    bool const journeyIntact = JourneyIntact(p, t.holder, false, t.handedOff) && p->GetMapId() == t.map &&
                               PhaseValue(p->GetPhaseShift()) == t.phase;
    bool const temporarilyBusy = journeyIntact && (p->IsInCombat() || p->IsNonMeleeSpellCast(false));
    Leg::State const state = temporarilyBusy ? t.leg.Pause(getMSTime())
                                             : t.leg.Observe(getMSTime(), float(Distance(p, t.x, t.y, t.z)), journeyIntact);
    if (before == Leg::State::Traveling && state == Leg::State::Waiting)
    {
        p->StopMoving();
        t.moveIssued = false;
    }
    if (!t.leg.Active())
        EndLeg(p, t);
    return state;
}

// The ground motor: the 3.3.5 travel strategy's scheduled "move to travel target" toward the waypoint, under the same
// gate (ShouldScheduleTravel). Waiting legs stand still: the hold's motor class keeps PlayerbotV2 from moving them.
void DriveLeg(Player* p, Target& t)
{
    if (t.handedOff || !ShouldScheduleTravel(t.leg.state, Eligible(p, t.holder), OwnsDestination(p, t), LoadIsReady(), true))
        return;
    bool const sameGoal = t.moveIssued && t.mx == t.wx && t.my == t.wy && t.mz == t.wz;
    if (sameGoal && p->isMoving())
        return;
    if (Distance(p, t.wx, t.wy, t.wz) < 1.0)
        return;
    t.moveIssued = true;
    t.mx = t.wx; t.my = t.wy; t.mz = t.wz;
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (Playerbot::API(p).move_to(t.wx, t.wy, t.wz, true) == Playerbot::Result::Ok)
        return;
#endif
    p->GetMotionMaster()->MovePoint(0, t.wx, t.wy, t.wz);
}

/** CanRetireAiMmoRendezvous: no leg, or one Observe has proved terminal. */
bool CanRetire(Player* p)
{
    BodyRecord* r = FindRecord(p);
    if (!r || !r->target)
        return true;
    Observe(p, *r);
    return r->target->leg.Terminal();
}

bool Retire(Player* p)
{
    if (!CanRetire(p))
        return false;
    BodyRecord* r = FindRecord(p);
    if (r && r->target)
    {
        ReleaseHold(p, *r->target);
        r->target.reset();
    }
    return true;
}

/** InstallAiMmoRendezvous: the leg and its soul hold. */
bool Install(Player* p, std::string const& operation, std::uint32_t spawnId, std::string const& holder)
{
    CreatureData const* spawn = Readiness(p, operation, spawnId);
    if (!spawn)
        return false;
    Target t;
    t.operation = operation;
    t.spawn = spawnId;
    t.map = spawn->mapId;
    t.x = spawn->spawnPoint.GetPositionX();
    t.y = spawn->spawnPoint.GetPositionY();
    t.z = spawn->spawnPoint.GetPositionZ();
    t.phase = PhaseValue(p->GetPhaseShift());
    t.wx = t.x; t.wy = t.y; t.wz = t.z;
    t.holder = holder;
    AdvanceWaypoint(p, t);
    if (!t.leg.Start(getMSTime(), float(Distance(p, t.x, t.y, t.z))) || t.leg.state != Leg::State::Traveling)
        return false;
    // The hold is the 3.3.5 PausedSoloQuest + the rendezvous travel priority: PlayerbotV2's own quest pursuit, travel
    // and errands stop for this body until the leg ends.
    if (!AcquireSoulHold(p, holder, "rendezvous", kLegMask).empty())
        return false;
    t.held = true;
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    Playerbot::API(p).stop_movement(true);
#endif
    RecordOf(p).target = std::move(t);
    return true;
}

/** The per-second pair sample (ReadRendezvousPair); "" when the pair is not readable. */
std::string PairSample(Player* first, Player* second, std::string const& operation, std::uint32_t spawn, std::uint64_t epoch)
{
    if (!first || !second || first == second || !first->IsInWorld() || !second->IsInWorld() || first->GetMap() != second->GetMap() ||
        !Uuid(operation) || !spawn || !BotBody(first) || !BotBody(second))
        return {};
    if (!ScopeAuthorized(first, operation, spawn) || !ScopeAuthorized(second, operation, spawn))
        return {};
    for (Player* p : { first, second })
    {
        BodyRecord const* r = FindRecord(p);
        if (!r || (!r->cancellation.Matches(operation, spawn) &&
                   (!r->target || r->target->operation != operation || r->target->spawn != spawn)))
            return {};
    }
    std::uint32_t const tick = getMSTime();
    std::string actors;
    for (Player* p : { first, second })
    {
        BodyRecord const& r = *FindRecord(p);
        bool const cancelled = r.cancellation.Matches(operation, spawn);
        std::uint32_t const checked = cancelled ? r.cancellation.checked : r.target->leg.checked;
        bool const eligible = !cancelled && r.target && Eligible(p, r.target->holder, false, r.target->handedOff);
        if (!actors.empty())
            actors += ',';
        actors += "{\"character_guid\":" + std::to_string(p->GetGUID().GetCounter()) +
                  ",\"checked_ms\":" + std::to_string(epoch - std::uint32_t(tick - checked)) +
                  ",\"state\":" + JsonQuote(cancelled ? "cancelled" : r.target->leg.Name()) + ",\"eligible\":" + Bool(eligible) +
                  ",\"position\":{\"map_id\":" + std::to_string(p->GetMapId()) + ",\"phase_mask\":" +
                  std::to_string(PhaseValue(p->GetPhaseShift())) + ",\"x\":" + Num(p->GetPositionX()) + ",\"y\":" +
                  Num(p->GetPositionY()) + ",\"z\":" + Num(p->GetPositionZ()) + "}}";
    }
    return "{\"operation_id\":" + JsonQuote(operation) + ",\"spawn_id\":" + std::to_string(spawn) + ",\"observed_ms\":" +
           std::to_string(epoch) + ",\"actors\":[" + actors + "]}";
}

std::string PositionJson(Player const* p)
{
    return "{\"map_id\":" + std::to_string(p->GetMapId()) + ",\"phase_mask\":" + std::to_string(PhaseValue(p->GetPhaseShift())) +
           ",\"x\":" + Num(p->GetPositionX()) + ",\"y\":" + Num(p->GetPositionY()) + ",\"z\":" + Num(p->GetPositionZ()) + "}";
}

std::string SpawnPointJson(std::uint32_t spawnId, CreatureData const& spawn)
{
    return "{\"spawn_id\":" + std::to_string(spawnId) + ",\"map_id\":" + std::to_string(spawn.mapId) + ",\"phase_mask\":" +
           std::to_string(PhaseValue(SpawnPhase(spawn))) + ",\"x\":" + Num(spawn.spawnPoint.GetPositionX()) + ",\"y\":" +
           Num(spawn.spawnPoint.GetPositionY()) + ",\"z\":" + Num(spawn.spawnPoint.GetPositionZ()) + "}";
}

/** Shared ReadMeetingSite / InstallRendezvousPermit site checks; "" = compatible, else the 3.3.5 reject stage. */
char const* SiteCheck(Player* first, Player* second, CreatureData const* spawn)
{
    FactionTemplateEntry const* faction = SpawnFaction(spawn);
    if (!spawn)
        return "site_missing";
    if (!faction)
        return "site_faction_missing";
    if (!Overworld(first))
        return "actor_not_overworld";
    PhaseShift const phase = SpawnPhase(*spawn);
    bool const sharedPhase = first->GetPhaseShift().CanSee(phase) && second->GetPhaseShift().CanSee(phase);
    if (!SharedSite(PointOf(first), PointOf(second), PointOf(*spawn), sharedPhase, Friendly(first, faction), Friendly(second, faction)))
        return "site_incompatible";
    if (!SiteReachable(first, *spawn) || !SiteReachable(second, *spawn))
        return "site_unreachable";
    return "";
}

// ---------- readers ---------------------------------------------------------------------

// 30_meeting_sites.lua: the configured anchor is the sidecar's; these are the bounded nearby candidates. Native range
// queries are limited to local grids, never a realm-wide scan. Anchors may be neutral to both actors: no reaction filter
// here (meeting_site validates map, phase, spawn and both distances before a candidate can become a plan).
ReaderResult ReadSiteCandidates(ReaderCall const& call)
{
    Json j(call.params);
    auto peer = j.U("peer", 0xFFFFFFFFFFFFull);
    if (!peer || !*peer)
        return ReaderError("invalid_params");
    Player* first = call.body;
    Player* second = Adapter::Instance().FindPlayer(*peer);
    if (!second)
        return ReaderError("peer_unavailable");
    bool const sameMap = first != second && first->GetMapId() == second->GetMapId();
    bool const openWorld = !first->GetInstanceId() && !second->GetInstanceId();
    std::string out;
    if (sameMap && openWorld)
    {
        std::unordered_set<std::uint64_t> seen;
        for (Player* p : { first, second })
        {
            std::list<Creature*> nearby;
            Trinity::AnyUnitInObjectRangeCheck check(p, kCandidateRange, true, true);
            Trinity::CreatureListSearcher<Trinity::AnyUnitInObjectRangeCheck> searcher(p, nearby, check);
            Cell::VisitGridObjects(p, searcher, kCandidateRange);
            std::size_t examined = 0;
            for (Creature* creature : nearby)
            {
                if (examined++ >= kCandidatesPerActor)
                    break;
                std::uint64_t const spawn = creature->GetSpawnId();
                if (!spawn || spawn > 0xFFFFFFFFull || !seen.insert(spawn).second)
                    continue;
                Position const& home = creature->GetHomePosition();
                double const score = std::max(Distance(first, home.GetPositionX(), home.GetPositionY(), home.GetPositionZ()),
                                              Distance(second, home.GetPositionX(), home.GetPositionY(), home.GetPositionZ()));
                if (!std::isfinite(score))
                    continue;
                if (!out.empty())
                    out += ',';
                out += "{\"spawn_id\":" + std::to_string(spawn) + ",\"score\":" + Num(score) + "}";
            }
        }
    }
    ReaderResult r;
    r.json = "{\"observed_at_ms\":" + std::to_string(call.now_ms) + ",\"first_guid\":" + std::to_string(call.guid) +
             ",\"second_guid\":" + std::to_string(*peer) + ",\"same_map\":" + Bool(sameMap) + ",\"open_world\":" + Bool(openWorld) +
             ",\"candidates\":[" + out + "]}";
    return r;
}

// ReadMeetingSite: read-only world data, independent of any trial or movement lease.
ReaderResult ReadMeetingSite(ReaderCall const& call)
{
    Json j(call.params);
    auto peer = j.U("peer", 0xFFFFFFFFFFFFull);
    auto spawnId = j.U("spawn_id");
    if (!peer || !*peer || !spawnId || !*spawnId)
        return ReaderError("invalid_params");
    Player* first = call.body;
    Player* second = Adapter::Instance().FindPlayer(*peer);
    std::string site = "null";
    if (EvidenceEnabled() && first && second && first != second && first->IsInWorld() && second->IsInWorld() &&
        first->GetMap() == second->GetMap() && BotBody(first) && BotBody(second) && Overworld(first))
    {
        CreatureData const* spawn = sObjectMgr->GetCreatureData(*spawnId);
        char const* reject = spawn && SpawnFaction(spawn) ? SiteCheck(first, second, spawn) : "site_missing";
        if (!*reject)
        {
            double const sx = spawn->spawnPoint.GetPositionX(), sy = spawn->spawnPoint.GetPositionY(), sz = spawn->spawnPoint.GetPositionZ();
            site = "{\"first_guid\":" + std::to_string(call.guid) + ",\"second_guid\":" + std::to_string(*peer) +
                   ",\"observed_ms\":" + std::to_string(Adapter::EpochMs()) + ",\"spawn_id\":" + std::to_string(*spawnId) +
                   ",\"map_id\":" + std::to_string(spawn->mapId) + ",\"phase_mask\":" + std::to_string(PhaseValue(SpawnPhase(*spawn))) +
                   ",\"x\":" + Num(sx) + ",\"y\":" + Num(sy) + ",\"z\":" + Num(sz) + ",\"first_distance\":" + Num(Distance(first, sx, sy, sz)) +
                   ",\"second_distance\":" + Num(Distance(second, sx, sy, sz)) + "}";
        }
    }
    ReaderResult r;
    r.json = "{\"observed_at_ms\":" + std::to_string(call.now_ms) + ",\"site\":" + site + "}";
    return r;
}

// ReadRendezvousReadiness: native capability evidence, not soul consent. `position` is the body's own position (the
// decline offer of 30_rendezvous_offers.lua observes it without a readiness claim).
ReaderResult ReadReadiness(ReaderCall const& call)
{
    Json j(call.params);
    auto operation = j.S("operation_id");
    auto spawnId = j.U("spawn_id");
    if (!operation || !spawnId)
        return ReaderError("invalid_params");
    Player* p = call.body;
    CreatureData const* spawn = Readiness(p, *operation, std::uint32_t(*spawnId));
    std::string sample = "null";
    if (spawn)
        sample = "{\"operation_id\":" + JsonQuote(*operation) + ",\"character_guid\":" + std::to_string(call.guid) +
                 ",\"observed_ms\":" + std::to_string(Adapter::EpochMs()) + ",\"eligible\":true,\"attempted\":false,\"position\":" +
                 PositionJson(p) + ",\"meeting\":" + SpawnPointJson(std::uint32_t(*spawnId), *spawn) + "}";
    ReaderResult r;
    r.json = "{\"observed_at_ms\":" + std::to_string(call.now_ms) + ",\"position\":" + PositionJson(p) + ",\"sample\":" + sample + "}";
    return r;
}

// ReadRendezvousPair: the internal read-only pair sample of the watch.
ReaderResult ReadPair(ReaderCall const& call)
{
    Json j(call.params);
    auto peer = j.U("peer", 0xFFFFFFFFFFFFull);
    auto operation = j.S("operation_id");
    auto spawn = j.U("spawn_id");
    if (!peer || !*peer || !operation || !spawn)
        return ReaderError("invalid_params");
    std::string const sample = PairSample(call.body, Adapter::Instance().FindPlayer(*peer), *operation, std::uint32_t(*spawn), Adapter::EpochMs());
    ReaderResult r;
    r.json = "{\"observed_at_ms\":" + std::to_string(call.now_ms) + ",\"sample\":" + (sample.empty() ? std::string("null") : sample) + "}";
    return r;
}

// The backpack, then the four equipped bags, in slot order (the 3.3.5 scan over bags 255, 19..22; Forever 255 and 30..33).
template <class Fn>
void ForEachCarried(Player* p, Fn&& fn)
{
    std::uint8_t const backpackEnd = std::uint8_t(std::min<unsigned>(INVENTORY_SLOT_ITEM_END, INVENTORY_SLOT_ITEM_START + p->GetInventorySlotCount()));
    for (std::uint8_t slot = INVENTORY_SLOT_ITEM_START; slot < backpackEnd; ++slot)
        if (!fn(INVENTORY_SLOT_BAG_0, slot, p->GetItemByPos(INVENTORY_SLOT_BAG_0, slot)))
            return;
    for (std::uint8_t bag = INVENTORY_SLOT_BAG_START; bag < INVENTORY_SLOT_BAG_END; ++bag)
        if (Bag* container = p->GetBagByPos(bag))
            for (std::uint32_t slot = 0; slot < container->GetBagSize() && slot < 36; ++slot)
                if (!fn(bag, std::uint8_t(slot), p->GetItemByPos(bag, std::uint8_t(slot))))
                    return;
}

// 31_meeting_site_publish.lua hasDeliveryStock (one tradeable, unbound, non-quest stack of at least `count`) and
// 38_dynamic_delivery.lua stack(): the first exact stack, else the first larger one, plus the counted holdings.
ReaderResult ReadDeliveryStock(ReaderCall const& call)
{
    Json j(call.params);
    auto item = j.U("item_id");
    auto count = j.U("count", 100000);
    if (!item || !*item || !count || !*count)
        return ReaderError("invalid_params");
    Player* p = call.body;
    std::uint32_t const entry = std::uint32_t(*item), want = std::uint32_t(*count);
    bool const quest = p->HasQuestForItem(entry);
    std::string exact = "null", larger = "null";
    bool available = false;
    auto position = [](std::uint8_t bag, std::uint8_t slot, Item* it) {
        return "{\"bag\":" + std::to_string(bag) + ",\"slot\":" + std::to_string(slot) + ",\"guid\":" +
               std::to_string(it->GetGUID().GetCounter()) + ",\"count\":" + std::to_string(it->GetCount()) + "}";
    };
    ForEachCarried(p, [&](std::uint8_t bag, std::uint8_t slot, Item* it) {
        if (!it || it->GetEntry() != entry || !it->CanBeTraded(false, false) || it->IsSoulBound() || it->IsBoundAccountWide() || quest)
            return true;
        if (it->GetCount() >= want)
            available = true;
        if (it->GetCount() == want && exact == "null")
            exact = position(bag, slot, it);
        else if (it->GetCount() > want && larger == "null")
            larger = position(bag, slot, it);
        return true;
    });
    ReaderResult r;
    r.json = "{\"observed_at_ms\":" + std::to_string(call.now_ms) + ",\"item_id\":" + std::to_string(entry) + ",\"count\":" +
             std::to_string(want) + ",\"available\":" + Bool(available) + ",\"exact\":" + exact + ",\"larger\":" + larger +
             ",\"item_count\":" + std::to_string(p->GetItemCount(entry, false)) + ",\"money\":" + std::to_string(p->GetMoney()) + "}";
    return r;
}

// ---------- leases ------------------------------------------------------------------------

struct PairParams
{
    std::uint64_t peer = 0;
    std::uint32_t peerGeneration = 0;
    std::string   operation;
    std::uint32_t spawn = 0;
};

std::optional<PairParams> ParsePair(Json const& j)
{
    auto peer = j.U("peer", 0xFFFFFFFFFFFFull);
    auto peerGeneration = j.U("peer_generation");
    auto operation = j.S("operation_id");
    auto spawn = j.U("spawn_id");
    if (!peer || !*peer || !peerGeneration || !operation || !spawn)
        return std::nullopt;
    return PairParams{ *peer, std::uint32_t(*peerGeneration), *operation, std::uint32_t(*spawn) };
}

/** The peer of a lease, current for the generation the sidecar saw. */
Player* Peer(PairParams const& p)
{
    Player* peer = Adapter::Instance().FindPlayer(p.peer);
    return peer && Adapter::Instance().GenerationOf(p.peer) == p.peerGeneration ? peer : nullptr;
}

AdmitResult Immediate(char const* reason, std::string receipt)
{
    AdmitResult r;
    r.admitted = true;
    r.native_reason = reason;
    r.phase = reason;
    r.immediate = true;
    r.outcome = LeaseOutcome{ "completed", true, reason, std::move(receipt) };
    return r;
}

// InstallRendezvousPermit: the capability for one discovered plan, after the sidecar verified the durable plan and both
// independent choices. No movement or transfer.
class PermitLease : public NativeLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Json j(paramsJson);
        std::optional<PairParams> params = ParsePair(j);
        auto expiresValue = j.U("expires_ms", 9007199254740991ull);
        if (!params)
            return Denied("invalid_lease");
        if (!expiresValue || !*expiresValue)
            return Denied("invalid_expiry");
        std::uint64_t const expires = *expiresValue;
        if (!DynamicEnabled() || !EvidenceEnabled())
            return Denied("gate_disabled");
        Player* first = call.body;
        Player* second = Peer(*params);
        if (!first || !second || first == second || !first->IsInWorld() || !second->IsInWorld())
            return Denied("actor_unavailable");
        if (first->GetMap() != second->GetMap())
            return Denied("actor_map_mismatch");
        if (!BotBody(first) || !BotBody(second))
            return Denied("ai_unavailable");
        // Preserve terminal evidence until a new, fully revalidated plan reaches permit installation. Retire the old
        // pair together; an active leg on either actor keeps both old targets intact.
        if (!CanRetire(first) || !CanRetire(second))
            return Denied("active_rendezvous");
        if (!Retire(first) || !Retire(second))
            return Denied("active_rendezvous");
        // Combat and casts are transient (the installed leg pauses); hard-invalid journeys fail here. The permit's
        // absolute expiry is never renewed by a pause.
        if (!JourneyIntact(first, {}, true) || !JourneyIntact(second, {}, true))
            return Denied("actor_ineligible");
        if (!LoadIsReady())
            return Denied("load_unready");
        CreatureData const* spawn = sObjectMgr->GetCreatureData(params->spawn);
        if (char const* reject = SiteCheck(first, second, spawn); *reject)
            return Denied(reject);
        MeetingPermit permit{ params->operation, first->GetGUID().GetCounter(), second->GetGUID().GetCounter(), params->spawn,
                              LoginOf(first), LoginOf(second), expires };
        MeetingPermits::GrantResult const granted = MeetingPermitRegistry().Grant(permit, call.now_ms, [&]() {
            return mkdir(ClaimPath("ai-mmo-meeting-permit-" + params->operation + ".once").c_str(), 0700) == 0;
        });
        if (granted == MeetingPermits::GrantResult::Rejected)
            return Denied("permit_rejected");
        if (granted == MeetingPermits::GrantResult::Granted)
        {
            RecordOf(first).cancellation = {};
            RecordOf(second).cancellation = {};
        }
        return Immediate("permit_installed",
            "{\"operation_id\":" + JsonQuote(params->operation) + ",\"spawn_id\":" + std::to_string(params->spawn) +
            ",\"expires_ms\":" + std::to_string(expires) + ",\"duplicate\":" +
            Bool(granted == MeetingPermits::GrantResult::Duplicate) + ",\"command_authorized\":false}");
    }
    std::optional<LeaseOutcome> Poll(LeaseCall const& /*call*/) override { return std::nullopt; }
    void Cancel(LeaseCall const& /*call*/, std::string const& /*reason*/) override { }
};

// CancelRendezvousPair: record both fences before touching travel. A missing target alone never proves cancellation.
class CancelLease : public NativeLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Json j(paramsJson);
        std::optional<PairParams> params = ParsePair(j);
        if (!params)
            return Denied("invalid_lease");
        Player* first = call.body;
        Player* second = Peer(*params);
        if (!first || !second || first == second || !first->IsInWorld() || !second->IsInWorld() || first->GetMap() != second->GetMap() ||
            !BotBody(first) || !BotBody(second))
            return Denied("cancellation_rejected");
        for (Player* p : { first, second })
        {
            BodyRecord const& r = RecordOf(p);
            if (!ScopeAuthorized(p, params->operation, params->spawn) || !r.cancellation.CanRecord(params->operation, params->spawn) ||
                (r.target && (r.target->operation != params->operation || r.target->spawn != params->spawn)))
                return Denied("cancellation_rejected");
        }
        std::uint32_t const now = getMSTime();
        for (Player* p : { first, second })
            RecordOf(p).cancellation.Record(params->operation, params->spawn, now);
        for (Player* p : { first, second })
        {
            BodyRecord& r = RecordOf(p);
            if (!r.target)
                continue;
            // Do not interrupt a newer activity's movement.
            if (r.target->leg.Active() && OwnsDestination(p, *r.target) && !r.target->handedOff)
                p->StopMoving();
            Observe(p, r);   // revocation interrupts the leg and releases only its own hold
        }
        return Immediate("cancelled", "{\"operation_id\":" + JsonQuote(params->operation) + ",\"spawn_id\":" + std::to_string(params->spawn) + "}");
    }
    std::optional<LeaseOutcome> Poll(LeaseCall const& /*call*/) override { return std::nullopt; }
    void Cancel(LeaseCall const& /*call*/, std::string const& /*reason*/) override { }
};

// StartRendezvousPair: execute an already-authorized bilateral dispatch in one world-thread call, with the exact permit,
// identity and load checks. The legs then live in g_bodies (one per body, like PlayerbotAI::rendezvousTarget) and are
// observed and driven every world update; the lease reports them and ends once neither leg is active.
class PairLease : public NativeLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Json j(paramsJson);
        std::optional<PairParams> params = ParsePair(j);
        if (!params)
            return Denied("invalid_lease");
        params_ = *params;
        Player* first = call.body;
        Player* second = Peer(*params);
        auto noTarget = [](Player* p) { BodyRecord const* r = FindRecord(p); return !r || !r->target; };
        bool const ready = first && second && first != second && first->GetMap() == second->GetMap() && BotBody(first) &&
                           BotBody(second) && noTarget(first) && noTarget(second) && Readiness(first, params->operation, params->spawn) &&
                           Readiness(second, params->operation, params->spawn);
        bool const started = ready && Install(first, params->operation, params->spawn, *call.lease_id) &&
                             Install(second, params->operation, params->spawn, *call.lease_id);
        if (!started)
            return Denied("not_started");
        AdmitResult r;
        r.admitted = true;
        r.native_reason = "commands_submitted";
        r.phase = "traveling";
        phase_ = "traveling";
        return r;
    }

    StepResult Step(LeaseCall const& call, std::string const& step, std::string const& /*paramsJson*/) override
    {
        StepResult r;
        if (step != "handoff")
        {
            r.ok = false;
            r.error = "unknown_step";
            return r;
        }
        // The material trade's authenticated handoff (28_material_trade.lua rendezvous-handoff, before its dispatch):
        // the legs keep their native state, but their holds end here so the trade lease can hold both bodies.
        unsigned handed = 0;
        for (Player* p : Bodies(call))
        {
            BodyRecord* rec = FindRecord(p);
            if (!rec || !rec->target || rec->target->holder != *call.lease_id || rec->target->handedOff)
                continue;
            rec->target->handedOff = true;
            ReleaseHold(p, *rec->target);
            ++handed;
        }
        r.data_json = "{\"handed_off\":" + std::to_string(handed) + "}";
        r.outcome = LeaseOutcome{ "handed_off", false, {}, {} };
        phase_ = "handed_off";
        return r;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& call) override
    {
        bool active = false, waiting = true;
        for (Player* p : Bodies(call))
        {
            BodyRecord* rec = FindRecord(p);
            if (!rec || !rec->target || rec->target->holder != *call.lease_id)
                continue;
            active = active || rec->target->leg.Active();
            waiting = waiting && rec->target->leg.state == Leg::State::Waiting;
        }
        if (!active)
        {
            std::string const sample = PairSample(call.body, Peer(params_), params_.operation, params_.spawn, Adapter::EpochMs());
            return LeaseOutcome{ "completed", true, "legs_ended", "{\"pair\":" + (sample.empty() ? std::string("null") : sample) + "}" };
        }
        std::string const phase = phase_ == "handed_off" ? phase_ : waiting ? "waiting" : "traveling";
        if (phase == phase_)
            return std::nullopt;
        phase_ = phase;
        return LeaseOutcome{ phase, false, {}, {} };
    }

    void Cancel(LeaseCall const& call, std::string const& reason) override
    {
        // The first body left or relogged: its leg went with its BotAI; the peer's leg runs on (3.3.5: nothing cancelled it).
        if (reason == "actor_unavailable" || reason == "stale_generation")
            return;
        // A sidecar cancel or the lease's expiry: nothing drives these legs any more.
        for (Player* p : Bodies(call))
        {
            BodyRecord* rec = FindRecord(p);
            if (!rec || !rec->target || rec->target->holder != *call.lease_id || !rec->target->leg.Active())
                continue;
            if (!rec->target->handedOff)
                p->StopMoving();
            rec->target->leg.CheckOwnership(getMSTime(), false, false);
            EndLeg(p, *rec->target);
        }
    }

private:
    std::vector<Player*> Bodies(LeaseCall const& call) const
    {
        std::vector<Player*> out;
        if (call.body)
            out.push_back(call.body);
        if (Player* peer = Adapter::Instance().FindPlayer(params_.peer))
            out.push_back(peer);
        return out;
    }

    PairParams  params_;
    std::string phase_;
};

// ---------- the family tick ---------------------------------------------------------------

// Every world update: observe and drive the installed legs (3.3.5: the travel strategy observed them on every AI tick).
void Tick()
{
    for (auto it = g_bodies.begin(); it != g_bodies.end();)
    {
        std::uint64_t const guid = it->first;
        BodyRecord& r = it->second;
        Player* p = Adapter::Instance().FindPlayer(guid);
        if (!p)
        {
            // Gone with its BotAI (logout); a far teleport keeps the same login and is observed when it lands.
            Player* connected = ObjectAccessor::FindConnectedPlayer(ObjectGuid::Create<HighGuid::Player>(guid));
            bool const transit = connected && connected->IsBeingTeleportedFar() && connected->GetSession() &&
                                 !connected->GetSession()->PlayerLogout();
            if (!transit)
            {
                it = g_bodies.erase(it);
                continue;
            }
            ++it;
            continue;
        }
        if (r.native != Adapter::NativeGenerationOf(p))
        {
            // A new BotAI (relog): the old leg, tombstone and hold died with the old one.
            r = BodyRecord{};
            r.native = Adapter::NativeGenerationOf(p);
            ++it;
            continue;
        }
        if (r.target && r.target->leg.Active())
        {
            Observe(p, r);
            if (r.target->leg.Active())
                DriveLeg(p, *r.target);
        }
        ++it;
    }
}

// mod-playerbots-rendezvous.patch objective snapshot fields (diagnostic only; never dispatches or advances a leg).
void ObjectiveFields(Player* bot, std::string& line)
{
    BodyRecord const* r = FindRecord(bot);
    if (!r || !r->target)
        return;
    Target const& t = *r->target;
    std::ostringstream out;
    out << " rendezvous_operation=" << t.operation << " rendezvous_spawn=" << t.spawn << " rendezvous_state=" << t.leg.Name()
        << " rendezvous_checked_ms=" << t.leg.checked
        << " rendezvous_distance=" << (bot->GetMapId() == t.map ? float(Distance(bot, t.x, t.y, t.z)) : -1.0f);
    line += out.str();
}

} // namespace

void RegisterRendezvousFamily(Adapter& adapter)
{
    SoulProtocol& protocol = adapter.Protocol();
    protocol.RegisterReader("meeting_site_candidates", &ReadSiteCandidates);
    protocol.RegisterReader("meeting_site", &ReadMeetingSite);
    protocol.RegisterReader("rendezvous_readiness", &ReadReadiness);
    protocol.RegisterReader("rendezvous_pair", &ReadPair);
    protocol.RegisterReader("delivery_stock", &ReadDeliveryStock);
    {
        LeaseAdapterSpec spec;
        spec.make = [] { return std::make_unique<PermitLease>(); };
        protocol.RegisterLeaseAdapter("rendezvous_permit", std::move(spec));
    }
    {
        LeaseAdapterSpec spec;
        spec.steps = { { "handoff", {} } };
        spec.make = [] { return std::make_unique<PairLease>(); };
        protocol.RegisterLeaseAdapter("rendezvous_pair", std::move(spec));
    }
    {
        LeaseAdapterSpec spec;
        spec.make = [] { return std::make_unique<CancelLease>(); };
        protocol.RegisterLeaseAdapter("rendezvous_cancel", std::move(spec));
    }
    adapter.RegisterTick([](std::uint64_t) { Tick(); });
    Snapshots::AddObjectiveFields(&ObjectiveFields);
    // 3.3.5 AiMmoRendezvous::MeetingPermitRegistry().Allows(guid, body, meetingOperation, spawn, now, true): the material
    // trade's dynamic permit and dynamic stack preparation need both bodies' current meeting permit.
    MaterialTrade::SetMeetingPermitCheck([](Player* body, std::string const& meetingOperation, std::uint32_t spawn, std::uint64_t now) {
        return body && MeetingPermitRegistry().Allows(body->GetGUID().GetCounter(), LoginOf(body), meetingOperation, spawn, now, true);
    });
}

} // namespace AiSoul
