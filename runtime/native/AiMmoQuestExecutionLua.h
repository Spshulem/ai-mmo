#pragma once
#include "AiMmoQuestActivity.h"
#include "Playerbots.h"

namespace LuaPlayer
{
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
    return 1;
}
}
