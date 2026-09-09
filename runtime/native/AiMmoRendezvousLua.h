#pragma once
#include "AiMmoRendezvousTarget.h"
#include "Playerbots.h"
#include <chrono>

namespace LuaPlayer
{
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
    if (!AiMmoRendezvousAuthorized(a, command) || !AiMmoRendezvousAuthorized(b, command) ||
        !a->rendezvousTarget || !b->rendezvousTarget) return reject();
    for (auto* ai : {a, b})
        if (ai->rendezvousTarget->operation != operation || ai->rendezvousTarget->spawnId != spawn) return reject();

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
        auto const& leg = ai->rendezvousTarget->leg;
        lua_newtable(L);
        number("character_guid", player->GetGUID().GetCounter());
        number("checked_ms", epoch - uint32(tick - leg.checked));
        text("state", leg.Name());
        lua_pushboolean(L, AiMmoRendezvousTarget::Eligible(ai)); lua_setfield(L, -2, "eligible");
        lua_newtable(L);
        number("map_id", player->GetMapId()); number("phase_mask", player->GetPhaseMask());
        number("x", player->GetPositionX()); number("y", player->GetPositionY()); number("z", player->GetPositionZ());
        lua_setfield(L, -2, "position");
        lua_rawseti(L, -2, ++index);
    }
    lua_setfield(L, -2, "actors");
    return 1;
}
}
