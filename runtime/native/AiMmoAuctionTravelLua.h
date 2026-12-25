#pragma once
#include "AiMmoAuctionTravelNative.h"
#include "AiMmoSoulAuthority.h"
#include <sys/stat.h>

namespace LuaPlayer
{
inline int ReadOwnedAuctioneer(lua_State* L, Player* p)
{
    auto const* spawn = p ? AiMmoAuctionTravel::Find(GET_PLAYERBOT_AI(p)) : nullptr;
    if (!spawn) { lua_pushnil(L); return 1; }
    lua_newtable(L);
    lua_pushnumber(L, spawn->spawnId); lua_setfield(L, -2, "spawn_id");
    lua_pushnumber(L, p->GetDistance(spawn->posX, spawn->posY, spawn->posZ)); lua_setfield(L, -2, "distance_yards");
    lua_pushstring(L, AiMmoAuctionTravel::Snapshot(p, spawn).c_str()); lua_setfield(L, -2, "snapshot");
    return 1;
}
inline int StartOwnedAuctionTrip(lua_State* L, Player* p)
{
    auto id = ALE::CHECKVAL<std::string>(L, 2), snapshot = ALE::CHECKVAL<std::string>(L, 3);
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    auto const* spawn = AiMmoAuctionTravel::Find(ai);
    if (!spawn || !AiMmoSoulAuthority::ValidId(id) || snapshot != AiMmoAuctionTravel::Snapshot(p, spawn) ||
        mkdir(("/azerothcore/env/dist/logs/ai-mmo-auction-trip-" + id + ".once").c_str(), 0700) != 0)
    { ALE::Push(L, false); return 1; }
    auto now = AiMmoInstanceExit::Now();
    ai->auctionTravel = {id, "walking", spawn->spawnId, p->GetMapId(), p->GetPhaseMask(), 0,
        p->soulChatAuthority.Generation(), now + 300000, now, p->GetPositionX(), p->GetPositionY(), p->GetPositionZ(), 0};
    ai->rpgInfo.ChangeToIdle(); p->StopMoving(); p->GetMotionMaster()->Clear(); ai->SetNextCheckDelay(0);
    ALE::Push(L, true); return 1;
}
inline int ReadOwnedAuctionTrip(lua_State* L, Player* p)
{
    auto id = ALE::CHECKVAL<std::string>(L, 2);
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    if (!ai || !p->IsInWorld() || ai->auctionTravel.id != id ||
        (ai->auctionTravel.phase == "arrived" && !AiMmoAuctionTravel::Safe(ai)) ||
        ai->auctionTravel.generation != p->soulChatAuthority.Generation())
    { lua_pushnil(L); return 1; }
    lua_newtable(L);
    lua_pushstring(L, ai->auctionTravel.phase.c_str()); lua_setfield(L, -2, "phase");
    lua_pushnumber(L, ai->auctionTravel.arrivalGuid); lua_setfield(L, -2, "auctioneer_guid");
    return 1;
}
inline int EndOwnedAuctionTrip(lua_State* L, Player* p)
{
    auto id = ALE::CHECKVAL<std::string>(L, 2);
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    if (!ai || ai->auctionTravel.id != id || !ai->auctionTravel.Active() ||
        ai->auctionTravel.generation != p->soulChatAuthority.Generation())
    { ALE::Push(L, false); return 1; }
    AiMmoAuctionTravel::Stop(ai, ai->auctionTravel.phase == "arrived" ? "finished" : "cancelled");
    ALE::Push(L, true); return 1;
}
}
