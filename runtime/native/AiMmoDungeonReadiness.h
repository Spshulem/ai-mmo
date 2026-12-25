#pragma once
#include "AiMmoDungeonRole.h"
#include "AiMmoDungeonProposal.h"

namespace AiMmoDungeonAuthority
{
inline bool ReadyForPreparation(Player* p, Request const& r)
{
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    if (!NativeDungeonEnabled() || !ai || ai->IsRealPlayer() || ai->HasRealPlayerMaster() ||
        !p->GetSession() || !p->GetSession()->IsBot() || p->GetSession()->isLogingOut() ||
        !p->IsInWorld() || p->IsDuringRemoveFromWorld() ||
        p->GetGUID().GetCounter() != r.body || !AiMmoContinuousDuel::Selected(r.body) ||
        !AiMmoContinuousDuel::BootMatches(r.boot) || p->GetTeamId() != r.team ||
        r.dungeon != 6 || r.map != 36) return false;
    auto const* dungeon = sLFGDungeonStore.LookupEntry(6);
    if (!dungeon || dungeon->MapID != 36 || dungeon->Difficulty != 0 ||
        dungeon->TypeID != lfg::LFG_TYPE_DUNGEON || p->GetLevel() < dungeon->MinLevel || p->GetLevel() > dungeon->MaxLevel)
        return false;
    for (auto const& lock : sLFGMgr->GetLockedDungeons(p->GetGUID()))
        if ((lock.first & 0x00FFFFFF) == 6) return false;
    Member const* owner = nullptr;
    for (auto const& member : r.roster) if (member.body == r.body) owner = &member;
    auto tabs = AiFactory::GetPlayerSpecTabs(p);
    if (!owner || p->soulChatAuthority.Generation() != owner->generation ||
        SoulDungeonRoleReader(ai).Read() != owner->role || tabs[0] + tabs[1] + tabs[2] == 0) return false;
    auto const* quest = std::get_if<NewRpgInfo::DoQuest>(&ai->rpgInfo.data);
    return p->IsAlive() && !p->IsInCombat() && !p->IsNonMeleeSpellCast(false) && !p->GetGroup() &&
        !p->InBattleground() && !p->InBattlegroundQueue() && !p->GetTradeData() && !p->GetLootGUID() &&
        !p->IsInFlight() && !p->IsBeingTeleported() && p->GetMap() && !p->GetMap()->IsDungeon() &&
        !ai->auctionTravel.Active() && !ai->rendezvousTarget && !ai->reagentTravel.valid &&
        !p->soulDuel.Active() && !p->soulGathering.Active() && (!quest || quest->commitmentId.empty());
}
inline bool ReadyForQueue(Player* p, Request const& r)
{
    return ReadyForPreparation(p,r) && p->GetSession()->GetPacketQueue().empty() &&
        sLFGMgr->GetState(p->GetGUID()) == lfg::LFG_STATE_NONE && sLFGMgr->GetSelectedDungeons(p->GetGUID()).empty();
}
inline bool ReadyWhileQueued(Player* p, Request const& r, uint64_t now, uint64_t queuedAt)
{
    if (!ReadyForPreparation(p,r) || !queuedAt || now < queuedAt) return false;
    auto state = sLFGMgr->GetState(p->GetGUID());
    auto const& selected = sLFGMgr->GetSelectedDungeons(p->GetGUID());
    if (state == lfg::LFG_STATE_NONE)
        return selected.empty() && now-queuedAt <= 5000 && !p->GetSession()->GetPacketQueue().empty();
    return (state == lfg::LFG_STATE_QUEUED || state == lfg::LFG_STATE_ROLECHECK || state == lfg::LFG_STATE_PROPOSAL) &&
        selected.size() == 1 && *selected.begin() == 6;
}
}
