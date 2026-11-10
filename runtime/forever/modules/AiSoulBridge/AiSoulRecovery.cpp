// SPDX-License-Identifier: GPL-2.0-or-later
// F19 recovery / instance exit on WoW Forever (docs/ADAPTER_PROTOCOL_V2.md).
//
//   reader  recovery_state   AiMmoRecoveryLua.h ReadSoulRecovery
//   lease   return_home      ExecuteSoulRecovery: the real hearthstone (6948) through the normal use-item path
//   lease   leave_instance   ExecuteSoulExit + AiMmoInstanceExit::Drive: walk to the exit area trigger, never a teleport
//
// Completion is the engine's (12_continuous_recovery.lua R.drive): the terminal
// lease.update carries the recovery_state the predicate saw, verbatim.

#include "AiSoulLeaseGate.h"
#include "AiSoulAdapter.h"
#include "AiSoulRecoveryCore.h"

#include "DB2Stores.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "Group.h"
#include "Item.h"
#include "Log.h"
#include "Map.h"
#include "MotionMaster.h"
#include "ObjectMgr.h"
#include "PathGenerator.h"
#include "Player.h"
#include "Spell.h"
#include "SpellHistory.h"
#include "SpellMgr.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Api/PlayerbotAPI.h"
#include "Bot/BotRegistry.h"
#include "Fleet/OwnerRegistry.h"
#include "Services.h"
#endif

#include <rapidjson/document.h>
#include <rapidjson/stringbuffer.h>
#include <rapidjson/writer.h>

#include <algorithm>
#include <cmath>
#include <unordered_map>
#include <vector>

namespace AiSoul
{

namespace
{

using Writer = rapidjson::Writer<rapidjson::StringBuffer>;
using Recovery::State;

// The last walking exit per body (AiMmoInstanceExit::Lease on the PlayerbotAI); its native generation scopes it to one
// BotAI lifetime, as the 3.3.5 member was.
std::unordered_map<std::uint64_t, Recovery::ExitLease> g_exits;

bool IsBotSession(Player const* p)
{
    return p && p->GetSession() && p->GetSession()->IsBot();
}

// SoulRecoveryBody: a PlayerbotV2 bot body in the world.
bool RecoveryBody(Player* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return IsBotSession(p) && p->IsInWorld() && Playerbot::Services::Initialized() &&
           Playerbot::Services::Registry().ai(p->GetGUID().GetCounter()) != nullptr;
#else
    (void)p;
    return false;
#endif
}

// HasRealPlayerMaster: a companion a player owns.
bool OwnedCompanion(Player const* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return Playerbot::Services::Owners().GetOwner(p->GetGUID().GetCounter()).account_id != 0;
#else
    (void)p;
    return true;
#endif
}

std::uint64_t Native(Player const* p)
{
    return Adapter::NativeGenerationOf(p);
}

Recovery::ExitLease const* ExitOf(Player const* p)
{
    auto it = g_exits.find(p->GetGUID().GetCounter());
    return it != g_exits.end() && it->second.native_generation == Native(p) ? &it->second : nullptr;
}

bool ExitActive(Player const* p)
{
    Recovery::ExitLease const* e = ExitOf(p);
    return e && e->Active();
}

// AiMmoInstanceExit::Safe. `holder` may hold the body's soul lease (the exit's own lease); anyone else's hold is
// another native commitment (3.3.5: rendezvous, reagent travel, soul duel, auction travel, owned quest).
bool Safe(Player* p, std::string const& holder)
{
    return RecoveryBody(p) && !OwnedCompanion(p) && p->IsAlive() && !p->IsInCombat() && !p->duel && !p->GetGroup() &&
           !p->GetTradeData() && !p->IsInFlight() && !p->InBattleground() && !p->InBattlegroundQueue() &&
           !SoulHeldByOther(p->GetGUID().GetCounter(), holder);
}

bool DestinationOpen(std::uint32_t mapId)
{
    MapEntry const* m = sMapStore.LookupEntry(mapId);
    return m && !m->IsDungeon() && !m->IsBattlegroundOrArena();
}

AreaTriggerTeleport const* TeleportOf(std::uint32_t trigger)
{
    return sObjectMgr->GetAreaTrigger(trigger);
}

// AiMmoInstanceExit::Segment: the next walkable segment toward the trigger.
bool Segment(Player* p, AreaTriggerEntry const* at, G3D::Vector3& endpoint)
{
    if (!at || at->ContinentID != p->GetMapId())
        return false;
    if (p->IsInAreaTrigger(at))
    {
        endpoint = G3D::Vector3(at->Pos.X, at->Pos.Y, at->Pos.Z);
        return true;
    }
    PathGenerator path(p);
    if (!path.CalculatePath(at->Pos.X, at->Pos.Y, at->Pos.Z, false) ||
        (path.GetPathType() & (PATHFIND_NOPATH | PATHFIND_SHORTCUT | PATHFIND_NOT_USING_PATH | PATHFIND_FARFROMPOLY)) ||
        path.GetPath().size() < 2 || path.GetPathLength() < 1)
        return false;
    // Long paths may legitimately end at the mmap segment limit. Follow only the calculated segment, then re-evaluate
    // under the same finite lease.
    endpoint = path.GetActualEndPosition();
    return p->GetDistance(endpoint.x, endpoint.y, endpoint.z) >= 1;
}

// AiMmoInstanceExit::FindExit: the nearest area trigger on this dungeon map that teleports to an open-world map and
// has a walkable path segment.
std::uint32_t FindExit(Player* p, std::string const& holder)
{
    if (!Safe(p, holder) || !WorldLoadReady() || ExitActive(p) || p->IsBeingTeleported() || p->IsNonMeleeSpellCast(false) ||
        !p->GetMap() || !p->GetMap()->IsDungeon() || !p->GetInstanceId())
        return 0;
    std::vector<std::pair<float, std::uint32_t>> candidates;
    for (AreaTriggerEntry const* at : sAreaTriggerStore)
    {
        if (!at || at->ContinentID != p->GetMapId())
            continue;
        AreaTriggerTeleport const* tele = TeleportOf(at->ID);
        if (tele && DestinationOpen(tele->Loc.GetMapId()))
            candidates.emplace_back(p->GetDistance(at->Pos.X, at->Pos.Y, at->Pos.Z), at->ID);
    }
    std::sort(candidates.begin(), candidates.end());
    for (auto const& candidate : candidates)
    {
        G3D::Vector3 endpoint;
        if (Segment(p, sAreaTriggerStore.LookupEntry(candidate.second), endpoint))
            return candidate.second;
    }
    return 0;
}

bool HearthstoneReady(Player* p)
{
    Item* item = p->GetItemByEntry(Recovery::kHearthstoneItem);
    SpellInfo const* spell = sSpellMgr->GetSpellInfo(Recovery::kHearthstoneSpell, DIFFICULTY_NONE);
    return item && p->CanUseItem(item) == EQUIP_ERR_OK && spell &&
           p->GetSpellHistory()->IsReady(spell, Recovery::kHearthstoneItem);
}

// SoulRecoveryReady: a hearthstone use from inside an instance, ungrouped, with nothing else holding the body.
bool ReturnHomeReady(Player* p)
{
    return RecoveryBody(p) && !SoulHeldByOther(p->GetGUID().GetCounter()) && !ExitActive(p) && !OwnedCompanion(p) &&
           p->IsAlive() && !p->IsInCombat() && !p->IsNonMeleeSpellCast(false) && !p->GetGroup() && !p->GetTradeData() &&
           !p->IsInFlight() && !p->IsBeingTeleported() && !p->InBattleground() && !p->InBattlegroundQueue() &&
           p->GetMap() && p->GetMap()->IsDungeon() && p->GetInstanceId() && HearthstoneReady(p) && WorldLoadReady();
}

State Read(Player* p, std::uint32_t generation, std::string const& holder)
{
    State s;
    s.map_id = p->GetMapId();
    s.instance_id = p->GetInstanceId();
    s.generation = generation;
    s.native_generation = Native(p);
    s.home_map_id = p->m_homebind.GetMapId();
    s.in_dungeon = p->GetMap() && p->GetMap()->IsDungeon();
    s.grouped = p->GetGroup() != nullptr;
    s.can_return_home = ReturnHomeReady(p);
    s.at_home = p->GetMapId() == p->m_homebind.GetMapId() && !p->GetInstanceId() && !p->IsBeingTeleported() &&
                p->GetDistance(p->m_homebind.GetPositionX(), p->m_homebind.GetPositionY(), p->m_homebind.GetPositionZ()) < Recovery::kAtHomeYards;
    if (std::uint32_t const exit = FindExit(p, holder))
    {
        AreaTriggerEntry const* at = sAreaTriggerStore.LookupEntry(exit);
        Recovery::Exit e;
        e.trigger_id = exit;
        e.destination_map_id = TeleportOf(exit)->Loc.GetMapId();
        e.distance_yards = p->GetDistance(at->Pos.X, at->Pos.Y, at->Pos.Z);
        s.exit = e;
    }
    if (Recovery::ExitLease const* lease = ExitOf(p); lease && !lease->id.empty())
        s.exit_receipt = Recovery::ExitReceipt{ lease->id, lease->phase, lease->trigger, lease->destination };
    return s;
}

double Finite(float v)
{
    return std::isfinite(v) ? static_cast<double>(v) : 0.0;
}

void WriteState(Writer& w, State const& s)
{
    w.StartObject();
    w.Key("map_id");            w.Uint(s.map_id);
    w.Key("instance_id");       w.Uint(s.instance_id);
    w.Key("generation");        w.Uint(s.generation);
    w.Key("home_map_id");       w.Uint(s.home_map_id);
    w.Key("native_generation"); w.Uint64(s.native_generation);
    w.Key("in_dungeon");        w.Bool(s.in_dungeon);
    w.Key("grouped");           w.Bool(s.grouped);
    w.Key("can_return_home");   w.Bool(s.can_return_home);
    w.Key("at_home");           w.Bool(s.at_home);
    if (s.exit)
    {
        w.Key("exit");
        w.StartObject();
        w.Key("trigger_id");         w.Uint(s.exit->trigger_id);
        w.Key("destination_map_id"); w.Uint(s.exit->destination_map_id);
        w.Key("distance_yards");     w.Double(Finite(s.exit->distance_yards));
        w.EndObject();
    }
    if (s.exit_receipt)
    {
        w.Key("exit_receipt");
        w.StartObject();
        w.Key("lease_id");           w.String(s.exit_receipt->lease_id.c_str());
        w.Key("phase");              w.String(s.exit_receipt->phase.c_str());
        w.Key("trigger_id");         w.Uint(s.exit_receipt->trigger_id);
        w.Key("destination_map_id"); w.Uint(s.exit_receipt->destination_map_id);
        w.EndObject();
    }
    w.EndObject();
}

std::string StateJson(State const& s)
{
    rapidjson::StringBuffer buf;
    Writer w(buf);
    WriteState(w, s);
    return std::string(buf.GetString(), buf.GetSize());
}

std::string Receipt(State const& s, char const* adapter, std::string const& extraKey = {}, std::uint64_t extra = 0)
{
    std::string out = "{\"recovery\":" + StateJson(s) + ",\"recovery_adapter\":\"" + adapter + "\"";
    if (!extraKey.empty())
        out += ",\"" + extraKey + "\":" + std::to_string(extra);
    return out + "}";
}

std::string ParamAdapter(std::string const* params)
{
    rapidjson::Document d;
    if (!params || d.Parse(params->c_str()).HasParseError() || !d.IsObject())
        return {};
    auto it = d.FindMember("adapter");
    return it != d.MemberEnd() && it->value.IsString() ? std::string(it->value.GetString()) : std::string();
}

struct Params
{
    std::uint32_t map = 0, instance = 0, trigger = 0;
    std::uint64_t native_generation = 0;
    bool          ok = false;
};

Params ParseParams(std::string const& json)
{
    Params out;
    rapidjson::Document d;
    if (d.Parse(json.c_str()).HasParseError() || !d.IsObject())
        return out;
    auto u = [&](char const* key, bool required) -> std::optional<std::uint64_t> {
        auto it = d.FindMember(key);
        if (it == d.MemberEnd() || !it->value.IsUint64())
            return required ? std::nullopt : std::optional<std::uint64_t>(0);
        return it->value.GetUint64();
    };
    auto map = u("map_id", true), instance = u("instance_id", true), native = u("native_generation", true), trigger = u("trigger_id", false);
    if (!map || !instance || !native || !trigger || *map > 0xFFFFFFFFull || *instance > 0xFFFFFFFFull || *trigger > 0xFFFFFFFFull)
        return out;
    out.map = static_cast<std::uint32_t>(*map);
    out.instance = static_cast<std::uint32_t>(*instance);
    out.native_generation = *native;
    out.trigger = static_cast<std::uint32_t>(*trigger);
    out.ok = true;
    return out;
}

AdmitResult Denied(char const* reason)
{
    AdmitResult r;
    r.admitted = false;
    r.native_reason = reason;
    return r;
}

ReaderResult ReadRecovery(ReaderCall const& call)
{
    ReaderResult r;
    if (!RecoveryBody(call.body))
    {
        r.ok = false;
        r.error = "actor_unavailable";
        return r;
    }
    State const s = Read(call.body, call.generation, {});
    r.snapshot = Recovery::Snapshot(s, ParamAdapter(call.params));
    std::string state = StateJson(s);
    state.pop_back();   // reopen the object for the protocol fields
    r.json = state + ",\"observed_at_ms\":" + std::to_string(call.now_ms) + ",\"snapshot\":" + JsonQuote(r.snapshot) + "}";
    return r;
}

// ---------- return_home --------------------------------------------------------

class ReturnHomeLease : public SoulHeldLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Player* p = call.body;
        Params const params = ParseParams(paramsJson);
        if (!FamilyConfig().execution)
            return Denied("execution_disabled");
        if (!params.ok || call.expires_at_ms <= call.now_ms || call.expires_at_ms - call.now_ms > Recovery::kReturnHomeMaxMs)
            return Denied("invalid_lease");
        if (!ReturnHomeReady(p) || p->GetMapId() != params.map || p->GetInstanceId() != params.instance ||
            Native(p) != params.native_generation)
            return Denied("native_state_changed");
        if (std::optional<AdmitResult> denied = TakeHold(call, SoulClass::kLeaseDefault | SoulClass::kMotor))
            return *denied;
        homeMap_ = p->m_homebind.GetMapId();
        // Use the real inventory item through the normal use-item path: no CastSpell, cooldown reset, LFG teleport,
        // item creation or administrator relocation. Dispatch is not arrival evidence.
        bool issued = false;
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
        Playerbot::API api(p);
        api.stop_movement(true);
        issued = api.hearth() == Playerbot::Result::Ok && p->FindCurrentSpellBySpellId(Recovery::kHearthstoneSpell);
#endif
        if (!issued)
        {
            DropHold();
            return Denied("native_use_rejected");
        }
        AdmitResult r;
        r.admitted = true;
        r.native_reason = "hearthstone_cast";
        r.phase = "casting";
        return r;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& call) override
    {
        Player* p = call.body;
        State const s = Read(p, call.generation, *call.lease_id);
        if (Recovery::ReturnHomeCompleted(s, homeMap_))
            return Terminal("completed", "native_home_arrival", Receipt(s, "return_home", "origin_home_map_id", homeMap_));
        if (call.now_ms >= call.expires_at_ms)
            return Terminal("failed", "arrival_not_observed", Receipt(s, "return_home", "origin_home_map_id", homeMap_));
        char const* phase = p->FindCurrentSpellBySpellId(Recovery::kHearthstoneSpell) ? "casting"
                          : p->IsBeingTeleported() ? "teleporting" : "awaiting_arrival";
        return LeaseOutcome{ phase, false, {}, {} };
    }

    void Cancel(LeaseCall const& /*call*/, std::string const& /*reason*/) override { DropHold(); }

private:
    std::uint32_t homeMap_ = 0;
};

// ---------- leave_instance -----------------------------------------------------

class LeaveInstanceLease : public SoulHeldLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Player* p = call.body;
        Params const params = ParseParams(paramsJson);
        if (!FamilyConfig().execution)
            return Denied("execution_disabled");
        if (!params.ok || !params.trigger || call.expires_at_ms <= call.now_ms ||
            call.expires_at_ms - call.now_ms > Recovery::kLeaveInstanceMaxMs)
            return Denied("invalid_lease");
        if (!RecoveryBody(p) || p->GetMapId() != params.map || p->GetInstanceId() != params.instance ||
            Native(p) != params.native_generation || FindExit(p, {}) != params.trigger)
            return Denied("native_state_changed");
        AreaTriggerTeleport const* portal = TeleportOf(params.trigger);
        if (!portal)
            return Denied("native_state_changed");
        if (std::optional<AdmitResult> denied = TakeHold(call, SoulClass::kLeaseDefault | SoulClass::kMotor))
            return *denied;
        Recovery::ExitLease lease;
        lease.id = *call.lease_id;
        lease.phase = "walking";
        lease.map = params.map;
        lease.instance = params.instance;
        lease.trigger = params.trigger;
        lease.destination = portal->Loc.GetMapId();
        lease.native_generation = params.native_generation;
        lease.expires = call.expires_at_ms;
        lease.progress_at = call.now_ms;
        lease.x = p->GetPositionX();
        lease.y = p->GetPositionY();
        lease.z = p->GetPositionZ();
        g_exits[call.guid] = lease;
        trigger_ = lease.trigger;
        destination_ = lease.destination;
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
        Playerbot::API(p).stop_movement(true);
#endif
        AdmitResult r;
        r.admitted = true;
        r.native_reason = "walking";
        r.phase = "walking";   // the poll owns traversal; admission only starts it
        return r;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& call) override
    {
        Player* p = call.body;
        Drive(p, call);
        State const s = Read(p, call.generation, *call.lease_id);
        Recovery::ExitLease const* lease = ExitOf(p);
        if (lease && lease->id == *call.lease_id && lease->phase == "failed")
            return Terminal("failed", "native_exit_failed", Receipt(s, "leave_instance"));
        if (Recovery::LeaveInstanceCompleted(s, *call.lease_id, trigger_, destination_))
            return Terminal("completed", "native_exit_arrival", Receipt(s, "leave_instance"));
        if (call.now_ms >= call.expires_at_ms)
            return Terminal("failed", "arrival_not_observed", Receipt(s, "leave_instance"));
        if (lease && lease->id == *call.lease_id && (lease->phase == "walking" || lease->phase == "crossing"))
            return LeaseOutcome{ lease->phase, false, {}, {} };
        return std::nullopt;
    }

    void Cancel(LeaseCall const& call, std::string const& /*reason*/) override
    {
        auto it = g_exits.find(call.guid);
        if (it != g_exits.end() && it->second.id == *call.lease_id && it->second.Active())
        {
            it->second.phase = "failed";
            if (call.body)
            {
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
                Playerbot::API(call.body).stop_movement(true);
#endif
            }
        }
        DropHold();
    }

private:
    void Drive(Player* p, LeaseCall const& call)
    {
        auto it = g_exits.find(call.guid);
        if (it == g_exits.end() || it->second.id != *call.lease_id)
            return;
        Recovery::ExitLease& lease = it->second;
        AreaTriggerEntry const* at = sAreaTriggerStore.LookupEntry(lease.trigger);
        AreaTriggerTeleport const* portal = TeleportOf(lease.trigger);
        Recovery::ExitView v;
        v.now = call.now_ms;
        v.native_generation = Native(p);
        v.safe = Safe(p, *call.lease_id);
        v.teleporting = p->IsBeingTeleported();
        v.map = p->GetMapId();
        v.instance = p->GetInstanceId();
        v.trigger_valid = at && portal && at->ContinentID == lease.map && portal->Loc.GetMapId() == lease.destination;
        v.in_trigger = at && p->IsInAreaTrigger(at);
        v.x = p->GetPositionX();
        v.y = p->GetPositionY();
        v.z = p->GetPositionZ();
        v.moving = p->isMoving();
        switch (Recovery::DriveStep(lease, v))
        {
            case Recovery::ExitAction::Failed:
                p->StopMoving();
                p->GetMotionMaster()->Clear();
                break;
            case Recovery::ExitAction::Cross:
            {
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
                // The normal area trigger opcode path; only the later native map transition is completion.
                Playerbot::API api(p);
                api.stop_movement(true);
                api.enter_area_trigger(lease.trigger);
#endif
                break;
            }
            case Recovery::ExitAction::Segment:
            {
                G3D::Vector3 endpoint;
                if (!Segment(p, at, endpoint))
                {
                    lease.phase = "failed";
                    p->StopMoving();
                    p->GetMotionMaster()->Clear();
                    break;
                }
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
                if (Playerbot::API(p).move_to(endpoint.x, endpoint.y, endpoint.z, true) != Playerbot::Result::Ok)
#endif
                    p->GetMotionMaster()->MovePoint(0, endpoint.x, endpoint.y, endpoint.z);
                break;
            }
            default:
                break;
        }
    }

    std::uint32_t trigger_ = 0;
    std::uint32_t destination_ = 0;
};

} // namespace

void RegisterRecoveryFamily(SoulProtocol& protocol)
{
    protocol.RegisterReader("recovery_state", &ReadRecovery);
    {
        LeaseAdapterSpec spec;
        spec.reader = "recovery_state";
        spec.make = [] { return std::make_unique<ReturnHomeLease>(); };
        protocol.RegisterLeaseAdapter("return_home", std::move(spec));
    }
    {
        LeaseAdapterSpec spec;
        spec.reader = "recovery_state";
        spec.make = [] { return std::make_unique<LeaveInstanceLease>(); };
        protocol.RegisterLeaseAdapter("leave_instance", std::move(spec));
    }
}

} // namespace AiSoul
