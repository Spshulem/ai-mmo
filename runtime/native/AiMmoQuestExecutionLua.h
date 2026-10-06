#pragma once
#include "AiMmoQuestActivity.h"
#include "Playerbots.h"
#include "Group.h"
#include "MotionMaster.h"

namespace LuaPlayer
{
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
    ALE::Push(L, ai->questActivity.ObserveObjectiveClearAt(*request));
    return 3;
}
}
