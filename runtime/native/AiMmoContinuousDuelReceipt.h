#pragma once
#include "Player.h"

namespace AiMmoContinuousDuel
{
inline bool CurrentNativePair(Player* a, Player* b, uint64_t now, bool requireBoot = true)
{
    return a && b && a->duel && b->duel && a->duel->Opponent == b && b->duel->Opponent == a &&
        (!requireBoot || BootMatches(a->soulDuel.request.boot)) &&
        a->GetGUID().GetCounter() == a->soulDuel.request.body && b->GetGUID().GetCounter() == b->soulDuel.request.body &&
        a->GetGuidValue(PLAYER_DUEL_ARBITER) && a->GetGuidValue(PLAYER_DUEL_ARBITER) == b->GetGuidValue(PLAYER_DUEL_ARBITER) &&
        (!a->soulDuel.arbiter || a->soulDuel.arbiter == a->GetGuidValue(PLAYER_DUEL_ARBITER).GetRawValue()) &&
        (!b->soulDuel.arbiter || b->soulDuel.arbiter == b->GetGuidValue(PLAYER_DUEL_ARBITER).GetRawValue()) &&
        a->GetMap() == b->GetMap() && CurrentPair(a->soulDuel,b->soulDuel,now,
            a->soulChatAuthority.Generation(),b->soulChatAuthority.Generation(),a->GetMapId(),b->GetMapId(),
            a->GetPhaseMask(),b->GetPhaseMask());
}
inline void NativeRequested(Player* a, Player* b)
{
    auto now = Now();
    if (Enabled() && CurrentNativePair(a,b,now))
        RequestedPair(a->soulDuel,b->soulDuel,now,a->GetGuidValue(PLAYER_DUEL_ARBITER).GetRawValue());
}
inline void NativeStarted(Player* a, Player* b)
{
    auto now = Now();
    if (Enabled() && CurrentNativePair(a,b,now)) StartedPair(a->soulDuel,b->soulDuel,now);
}
inline void NativeDamageFinish(Player* loser)
{
    auto* winner = loser && loser->duel ? loser->duel->Opponent : nullptr;
    if (Enabled() && CurrentNativePair(loser,winner,Now()) && loser->soulDuel.phase == "started" &&
        winner->soulDuel.phase == "started") loser->soulDuel.damageFinish = winner->soulDuel.damageFinish = true;
}
inline void NativeEnded(Player* loser, Player* winner, int type)
{
    auto now = Now();
    if (Enabled() && CurrentNativePair(loser,winner,now))
        EndPair(loser->soulDuel,winner->soulDuel,now,type,winner->GetGUID().GetCounter());
}
}
