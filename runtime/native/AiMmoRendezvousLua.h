#pragma once
#include "AiMmoRendezvousTarget.h"
#include "AiMmoMeetingSite.h"
#include "Playerbots.h"
#include <chrono>
#include <sys/stat.h>

namespace LuaPlayer
{
inline bool AiMmoMeetingSiteReachable(Player* player, CreatureData const& spawn)
{
    if (!player || player->GetMapId() != spawn.mapid) return false;
    float const remaining = player->GetDistance(spawn.posX, spawn.posY, spawn.posZ);
    if (!std::isfinite(remaining)) return false;
    if (remaining <= 5.0f || player->IsFlying()) return true;
    if (remaining <= 250.0f)
    {
        PathGenerator path(player);
        path.CalculatePath(spawn.posX, spawn.posY, spawn.posZ, false);
        auto const& points = path.GetPath();
        if (path.GetPathType() != PATHFIND_NORMAL || points.size() < 2) return false;
        auto const& end = points.back();
        return std::hypot(std::hypot(end.x - spawn.posX, end.y - spawn.posY), end.z - spawn.posZ) <= 5.0f;
    }
    // Core path generation is range-bounded, so asking it to solve a
    // multi-zone route can report no path even when the next native segment is
    // valid. Probe the same bounded first segments used by the travel target.
    float const heading = std::atan2(spawn.posY - player->GetPositionY(), spawn.posX - player->GetPositionX());
    constexpr float offsets[] = {0.0f, 0.78539816339f, -0.78539816339f};
    for (float const offset : offsets)
    {
        float x = player->GetPositionX() + std::cos(heading + offset) * 250.0f;
        float y = player->GetPositionY() + std::sin(heading + offset) * 250.0f;
        float z = player->GetPositionZ() + (spawn.posZ - player->GetPositionZ()) * (250.0f / remaining);
        player->UpdateAllowedPositionZ(x, y, z);
        PathGenerator path(player);
        path.CalculatePath(x, y, z, false);
        PathType const type = path.GetPathType();
        auto const& points = path.GetPath();
        if ((type != PATHFIND_NORMAL && type != PATHFIND_INCOMPLETE) || points.size() < 2) continue;
        auto const& end = points.back();
        float const traveled = std::hypot(std::hypot(end.x - player->GetPositionX(), end.y - player->GetPositionY()),
            end.z - player->GetPositionZ());
        float const left = std::hypot(std::hypot(end.x - spawn.posX, end.y - spawn.posY), end.z - spawn.posZ);
        if (std::isfinite(traveled) && std::isfinite(left) && traveled >= 5.0f && remaining - left >= 5.0f)
            return true;
    }
    return false;
}

// Internal map-callback capability installation. The controller must first
// verify a durable plan and both independent choices. No movement or transfer.
inline int InstallRendezvousPermit(lua_State* L, Player* first)
{
    Player* second = ALE::CHECKOBJ<Player>(L, 2);
    std::string operation = ALE::CHECKVAL<std::string>(L, 3);
    uint32 spawnId = ALE::CHECKVAL<uint32>(L, 4);
    double expiryValue = ALE::CHECKVAL<double>(L, 5);
    // Return a bounded machine reason as the second Lua value. The coordinator
    // logs only this allowlisted stage, never actor data or private payloads.
    auto reject = [&](char const* reason) { lua_pushnil(L); lua_pushstring(L, reason); return 2; };
    if (!std::isfinite(expiryValue) || expiryValue <= 0 || expiryValue > 9007199254740991.0 || std::floor(expiryValue) != expiryValue)
        return reject("invalid_expiry");
    uint64 const expires = static_cast<uint64>(expiryValue);
    char const* enabled = std::getenv("AI_MMO_DYNAMIC_MEETINGS_ENABLED");
    char const* evidence = std::getenv("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED");
    if (!enabled || std::string(enabled) != "1" || !evidence || std::string(evidence) != "1") return reject("gate_disabled");
    if (!first || !second || first == second || !first->IsInWorld() || !second->IsInWorld()) return reject("actor_unavailable");
    if (first->GetMap() != second->GetMap()) return reject("actor_map_mismatch");
    auto* a = GET_PLAYERBOT_AI(first); auto* b = GET_PLAYERBOT_AI(second);
    if (!a || !b) return reject("ai_unavailable");
    // Preserve terminal evidence until a new, fully revalidated plan reaches
    // permit installation. Retire the old pair together; an active or
    // unstarted leg on either actor keeps both old targets intact.
    if (!CanRetireAiMmoRendezvous(a) || !CanRetireAiMmoRendezvous(b)) return reject("active_rendezvous");
    if (!RetireAiMmoRendezvous(a) || !RetireAiMmoRendezvous(b)) return reject("active_rendezvous");
    // Combat and spell casts are transient: the installed leg remains paused
    // until Eligible() becomes true. Hard-invalid journeys still fail here,
    // and the permit's absolute expiry is never renewed by the pause.
    if (!AiMmoRendezvousTarget::JourneyIntact(a, true) || !AiMmoRendezvousTarget::JourneyIntact(b, true)) return reject("actor_ineligible");
    if (!AiMmoRendezvous::LoadReady(sWorldUpdateTime.GetLastUpdateTime(),
        sWorldUpdateTime.GetPercentile(95))) return reject("load_unready");
    auto const* spawn = sObjectMgr->GetCreatureData(spawnId);
    auto const* info = spawn ? sObjectMgr->GetCreatureTemplate(spawn->id1) : nullptr;
    auto const* faction = info ? sFactionTemplateStore.LookupEntry(info->faction) : nullptr;
    if (!spawn) return reject("site_missing");
    if (!faction) return reject("site_faction_missing");
    if (!WorldPosition(first).isOverworld()) return reject("actor_not_overworld");
    auto point = [](Player* p) { return AiMmoRendezvous::SitePoint{p->GetMapId(),p->GetPhaseMask(),p->GetPositionX(),p->GetPositionY(),p->GetPositionZ()}; };
    if (!AiMmoRendezvous::SharedSite(point(first),point(second),{spawn->mapid,spawn->phaseMask,spawn->posX,spawn->posY,spawn->posZ},
        Unit::GetFactionReactionTo(first->GetFactionTemplateEntry(),faction) >= REP_NEUTRAL,
        Unit::GetFactionReactionTo(second->GetFactionTemplateEntry(),faction) >= REP_NEUTRAL)) return reject("site_incompatible");
    if (!AiMmoMeetingSiteReachable(first, *spawn) || !AiMmoMeetingSiteReachable(second, *spawn))
        return reject("site_unreachable");
    auto const now = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
    AiMmoRendezvous::MeetingPermit permit{operation,first->GetGUID().GetCounter(),second->GetGUID().GetCounter(),spawnId,
        reinterpret_cast<uintptr_t>(first),reinterpret_cast<uintptr_t>(second),expires};
    auto granted = AiMmoRendezvous::MeetingPermitRegistry().Grant(permit,now,[&]() {
        return mkdir(("/azerothcore/env/dist/logs/ai-mmo-meeting-permit-" + operation + ".once").c_str(),0700) == 0;
    });
    if (granted == AiMmoRendezvous::MeetingPermits::GrantResult::Rejected) return reject("permit_rejected");
    if (granted == AiMmoRendezvous::MeetingPermits::GrantResult::Granted)
    { a->rendezvousCancellation = {}; b->rendezvousCancellation = {}; }
    lua_newtable(L);
    lua_pushstring(L,operation.c_str()); lua_setfield(L,-2,"operation_id");
    lua_pushnumber(L,spawnId); lua_setfield(L,-2,"spawn_id");
    lua_pushnumber(L,expires); lua_setfield(L,-2,"expires_ms");
    lua_pushboolean(L,granted == AiMmoRendezvous::MeetingPermits::GrantResult::Duplicate); lua_setfield(L,-2,"duplicate");
    lua_pushboolean(L,false); lua_setfield(L,-2,"command_authorized");
    return 1;
}
// Execute an already-authorized bilateral dispatch on one owning world
// callback. This removes lossy self-whisper command delivery from the native
// control path while retaining the exact permit, identity and load checks.
inline int StartRendezvousPair(lua_State* L, Player* first)
{
    Player* second = ALE::CHECKOBJ<Player>(L, 2);
    std::string operation = ALE::CHECKVAL<std::string>(L, 3);
    uint32 spawn = ALE::CHECKVAL<uint32>(L, 4);
    auto* a = first ? GET_PLAYERBOT_AI(first) : nullptr;
    auto* b = second ? GET_PLAYERBOT_AI(second) : nullptr;
    std::string command = "go rendezvous " + operation + " " + std::to_string(spawn);
    bool const ready = first && second && first != second && first->GetMap() == second->GetMap() &&
        a && b && !a->rendezvousTarget && !b->rendezvousTarget &&
        ReadAiMmoRendezvousReadiness(a, command) && ReadAiMmoRendezvousReadiness(b, command);
    bool const started = ready && InstallAiMmoRendezvous(a, command) && InstallAiMmoRendezvous(b, command);
    // A random bot may be carrying a long idle delay even while its read-only
    // snapshot remains fresh. Wake only this already-authorized pair after both
    // targets install, so full-population scheduling cannot starve movement.
    if (started)
    {
        a->SetNextCheckDelay(0);
        b->SetNextCheckDelay(0);
    }
    lua_pushboolean(L, started);
    return 1;
}
// Read-only world-data observation, independent of any trial or movement lease.
// Called on the owning map callback; no target installation or actor reservation.
inline int ReadMeetingSite(lua_State* L, Player* first)
{
    Player* second = ALE::CHECKOBJ<Player>(L, 2);
    uint32 spawnId = ALE::CHECKVAL<uint32>(L, 3);
    auto reject = [&]() { lua_pushnil(L); return 1; };
    char const* enabled = std::getenv("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED");
    if (!enabled || std::string(enabled) != "1" || !first || !second || first == second ||
        !first->IsInWorld() || !second->IsInWorld() || first->GetMap() != second->GetMap() ||
        !GET_PLAYERBOT_AI(first) || !GET_PLAYERBOT_AI(second) || !WorldPosition(first).isOverworld()) return reject();
    auto const* spawn = sObjectMgr->GetCreatureData(spawnId);
    auto const* info = spawn ? sObjectMgr->GetCreatureTemplate(spawn->id1) : nullptr;
    auto const* faction = info ? sFactionTemplateStore.LookupEntry(info->faction) : nullptr;
    if (!spawn || !faction) return reject();
    auto point = [](Player* p) { return AiMmoRendezvous::SitePoint{p->GetMapId(),p->GetPhaseMask(),p->GetPositionX(),p->GetPositionY(),p->GetPositionZ()}; };
    AiMmoRendezvous::SitePoint site{spawn->mapid,spawn->phaseMask,spawn->posX,spawn->posY,spawn->posZ};
    if (!AiMmoRendezvous::SharedSite(point(first),point(second),site,
        Unit::GetFactionReactionTo(first->GetFactionTemplateEntry(),faction) >= REP_NEUTRAL,
        Unit::GetFactionReactionTo(second->GetFactionTemplateEntry(),faction) >= REP_NEUTRAL)) return reject();
    if (!AiMmoMeetingSiteReachable(first, *spawn) || !AiMmoMeetingSiteReachable(second, *spawn)) return reject();
    auto number = [&](char const* key, double value) { lua_pushnumber(L,value); lua_setfield(L,-2,key); };
    lua_newtable(L);
    number("first_guid",first->GetGUID().GetCounter()); number("second_guid",second->GetGUID().GetCounter());
    number("observed_ms",std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count());
    number("spawn_id",spawnId); number("map_id",site.map); number("phase_mask",site.phase);
    number("x",site.x); number("y",site.y); number("z",site.z);
    auto distance = [&](Player* p) { auto v=point(p); return std::hypot(std::hypot(v.x-site.x,v.y-site.y),v.z-site.z); };
    number("first_distance",distance(first)); number("second_distance",distance(second));
    return 1;
}
// Read in the actor's owning game callback. This is native capability evidence,
// not soul consent: the coordinator must still record each actor's decision.
inline int ReadRendezvousReadiness(lua_State* L, Player* player)
{
    std::string operation = ALE::CHECKVAL<std::string>(L, 2);
    uint32 spawnId = ALE::CHECKVAL<uint32>(L, 3);
    auto* ai = player ? GET_PLAYERBOT_AI(player) : nullptr;
    auto const* spawn = ReadAiMmoRendezvousReadiness(ai,
        "go rendezvous " + operation + " " + std::to_string(spawnId));
    if (!spawn) { lua_pushnil(L); return 1; }
    auto number = [&](char const* key, double value) { lua_pushnumber(L, value); lua_setfield(L, -2, key); };
    lua_newtable(L);
    lua_pushstring(L, operation.c_str()); lua_setfield(L, -2, "operation_id");
    number("character_guid", player->GetGUID().GetCounter());
    number("observed_ms", std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count());
    lua_pushboolean(L, true); lua_setfield(L, -2, "eligible");
    lua_pushboolean(L, false); lua_setfield(L, -2, "attempted");
    lua_newtable(L);
    number("map_id", player->GetMapId()); number("phase_mask", player->GetPhaseMask());
    number("x", player->GetPositionX()); number("y", player->GetPositionY()); number("z", player->GetPositionZ());
    lua_setfield(L, -2, "position");
    lua_newtable(L);
    number("spawn_id", spawnId); number("map_id", spawn->mapid); number("phase_mask", spawn->phaseMask);
    number("x", spawn->posX); number("y", spawn->posY); number("z", spawn->posZ);
    lua_setfield(L, -2, "meeting");
    return 1;
}

// Internal read-only pair sample. Invoke on the owning map's Lua callback;
// never cache Player pointers or call this from a network worker.
inline int ReadRendezvousPair(lua_State* L, Player* first)
{
    Player* second = ALE::CHECKOBJ<Player>(L, 2);
    std::string operation = ALE::CHECKVAL<std::string>(L, 3);
    uint32 spawn = ALE::CHECKVAL<uint32>(L, 4);
    auto reject = [&]() { lua_pushnil(L); return 1; };
    if (!first || !second || first == second || !first->IsInWorld() || !second->IsInWorld() ||
        first->GetMap() != second->GetMap() || !AiMmoRendezvous::Uuid(operation) || !spawn) return reject();
    auto* a = GET_PLAYERBOT_AI(first);
    auto* b = GET_PLAYERBOT_AI(second);
    std::string command = "go rendezvous " + operation + " " + std::to_string(spawn);
    if (!AiMmoRendezvousScopeAuthorized(a, command) || !AiMmoRendezvousScopeAuthorized(b, command)) return reject();
    for (auto* ai : {a, b})
        if (!ai->rendezvousCancellation.Matches(operation, spawn) &&
            (!ai->rendezvousTarget || ai->rendezvousTarget->operation != operation ||
                ai->rendezvousTarget->spawnId != spawn)) return reject();

    auto const epoch = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
    uint32 const tick = getMSTime();
    auto number = [&](char const* key, double value) { lua_pushnumber(L, value); lua_setfield(L, -2, key); };
    auto text = [&](char const* key, char const* value) { lua_pushstring(L, value); lua_setfield(L, -2, key); };
    lua_newtable(L);
    text("operation_id", operation.c_str()); number("spawn_id", spawn); number("observed_ms", epoch);
    lua_newtable(L);
    int index = 0;
    for (auto* ai : {a, b})
    {
        auto* player = ai->GetBot();
        bool const cancelled = ai->rendezvousCancellation.Matches(operation, spawn);
        uint32 const checked = cancelled ? ai->rendezvousCancellation.checked : ai->rendezvousTarget->leg.checked;
        lua_newtable(L);
        number("character_guid", player->GetGUID().GetCounter());
        number("checked_ms", epoch - uint32(tick - checked));
        text("state", cancelled ? "cancelled" : ai->rendezvousTarget->leg.Name());
        lua_pushboolean(L, !cancelled && AiMmoRendezvousTarget::Eligible(ai)); lua_setfield(L, -2, "eligible");
        lua_newtable(L);
        number("map_id", player->GetMapId()); number("phase_mask", player->GetPhaseMask());
        number("x", player->GetPositionX()); number("y", player->GetPositionY()); number("z", player->GetPositionZ());
        lua_setfield(L, -2, "position");
        lua_rawseti(L, -2, ++index);
    }
    lua_setfield(L, -2, "actors");
    return 1;
}

// Call only on the same owning world callback as pair dispatch. Record both
// fences before touching travel. A missing target alone never proves cancellation.
inline int CancelRendezvousPair(lua_State* L, Player* first)
{
    Player* second = ALE::CHECKOBJ<Player>(L, 2);
    std::string operation = ALE::CHECKVAL<std::string>(L, 3);
    uint32 spawn = ALE::CHECKVAL<uint32>(L, 4);
    auto reject = [&]() { lua_pushboolean(L, false); return 1; };
    if (!first || !second || first == second || !first->IsInWorld() || !second->IsInWorld() ||
        first->GetMap() != second->GetMap()) return reject();
    auto* a = GET_PLAYERBOT_AI(first);
    auto* b = GET_PLAYERBOT_AI(second);
    std::string command = "go rendezvous " + operation + " " + std::to_string(spawn);
    for (auto* ai : {a, b})
        if (!AiMmoRendezvousScopeAuthorized(ai, command) ||
            !ai->rendezvousCancellation.CanRecord(operation, spawn) ||
            (ai->rendezvousTarget && (ai->rendezvousTarget->operation != operation ||
                ai->rendezvousTarget->spawnId != spawn))) return reject();
    uint32 const now = getMSTime();
    for (auto* ai : {a, b}) ai->rendezvousCancellation.Record(operation, spawn, now);
    for (auto* ai : {a, b})
    {
        auto const meeting = ai->rendezvousTarget;
        if (!meeting) continue;
        auto* target = ai->GetAiObjectContext()->GetValue<TravelTarget*>("travel target")->Get();
        // Do not interrupt a newer activity's movement or selection.
        bool const active = meeting->leg.state == AiMmoRendezvous::Leg::State::Traveling ||
            meeting->leg.state == AiMmoRendezvous::Leg::State::Waiting;
        if (active && target && target->getDestination() == &meeting->destination) ai->GetBot()->StopMoving();
        meeting->Observe(ai); // Revocation interrupts and restores only its owned solo pause.
    }
    lua_pushboolean(L, true);
    return 1;
}
}
