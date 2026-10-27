#pragma once
#include "AiMmoQuestActivity.h"
#include "Playerbots.h"
#include "Group.h"
#include "MotionMaster.h"

namespace LuaPlayer
{
inline void PushOwnedQuestTimestamp(lua_State* L, uint64_t value)
{
    // ALE::Push(uint64_t) creates userdata. The Lua witness consumers require
    // numeric milliseconds; never round an out-of-range value into evidence.
    if (value > 9007199254740991ULL) lua_pushnil(L);
    else lua_pushnumber(L, static_cast<double>(value));
}
inline int RevokeOwnedQuestExecution(lua_State* L, Player* p)
{
    auto request = AiMmoQuestActivity::Parse(ALE::CHECKVAL<std::string>(L, 2));
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    if (!request || !ai || ai->IsRealPlayer() || ai->HasRealPlayerMaster() || !p->IsInWorld() ||
        !p->GetSession() || !p->GetSession()->IsBot() || request->group != 0 || p->GetGroup())
    { ALE::Push(L, false); return 1; }
    if (!ai->questActivity.Revoke(*request)) { ALE::Push(L, false); return 1; }
    auto const* owned = std::get_if<NewRpgInfo::DoQuest>(&ai->rpgInfo.data);
    if (owned && owned->commitmentId == request->commitment && owned->questId == request->quest)
    {
        ai->rpgInfo.ChangeToIdle();
        if (ai->HasStrategy("new rpg", BOT_STATE_NON_COMBAT)) ai->ChangeStrategy("-new rpg", BOT_STATE_NON_COMBAT);
        // Combat survival remains native. Stop only the revoked outdoor route,
        // never a newer objective, transport, teleport or combat movement.
        if (!p->IsInCombat() && !p->IsInFlight() && !p->IsBeingTeleported())
        { p->StopMoving(); p->GetMotionMaster()->Clear(); }
    }
    ALE::Push(L, true); return 1;
}
inline int ReadOwnedQuestExecution(lua_State* L, Player* p)
{
    auto command = ALE::CHECKVAL<std::string>(L, 2);
    auto request = AiMmoQuestActivity::Parse(command);
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    if (!request || !ai || ai->IsRealPlayer() || !p->IsInWorld() ||
        !p->GetSession() || !p->GetSession()->IsBot())
    { lua_pushnil(L); return 1; }
    // No Active(), Admit(), command dispatch or lease renewal on a read.
    ALE::Push(L, ai->questActivity.Observe(*request));
    // Additional return preserves the existing phase-only API. Reading never
    // reevaluates or retires authority and exposes no peer or mutable pointer.
    ALE::Push(L, ai->questActivity.ObserveRetirementReason(*request));
    PushOwnedQuestTimestamp(L, ai->questActivity.ObserveObjectiveClearAt(*request));
    auto trace=ai->questActivity.ObserveAcquisition(*request);
    if(!trace)lua_pushnil(L);
    else
    {
        lua_newtable(L);
        lua_pushstring(L,request->commitment.c_str());lua_setfield(L,-2,"lease_id");
        lua_pushnumber(L,request->quest);lua_setfield(L,-2,"quest_id");
        lua_pushnumber(L,request->expires);lua_setfield(L,-2,"expires_at_ms");
        lua_pushnumber(L,trace->observed);lua_setfield(L,-2,"observed_at_ms");
        lua_pushstring(L,AiMmoQuestActivity::AcquisitionStageName(trace->stage));lua_setfield(L,-2,"stage");
        lua_pushnumber(L,trace->giver);lua_setfield(L,-2,"giver_guid");
        lua_pushnumber(L,trace->entry);lua_setfield(L,-2,"giver_entry");
        lua_pushnumber(L,trace->distanceMilli);lua_setfield(L,-2,"distance_milliyards");
        lua_newtable(L);
        for(std::size_t i=0;i<trace->counts.size();++i)
        {lua_pushnumber(L,trace->counts[i]);lua_rawseti(L,-2,int(i+1));}
        lua_setfield(L,-2,"counts");
    }
    PushOwnedQuestTimestamp(L, ai->questActivity.ObserveObjectiveCompleteAt(*request));
    return 5;
}
}
