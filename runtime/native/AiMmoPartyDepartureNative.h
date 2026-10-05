#pragma once
#include "AiMmoPartyDeparture.h"
#include "AiMmoContinuousDuel.h"
#include "AiMmoInstanceExitNative.h"
#include "GroupMgr.h"
#include "ObjectAccessor.h"
#include "Opcodes.h"
#include "LFGMgr.h"

namespace AiMmoPartyDeparture
{
inline bool Enabled()
{
    auto const* value = std::getenv("AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED");
    return value && std::string(value) == "1";
}
inline bool Selected(uint32_t guid)
{
    static std::set<uint32_t> const cohort = AiMmoContinuousDuel::Cohort(std::getenv("AI_MMO_SOUL_PARTY_DEPARTURE_GUIDS"));
    return cohort.count(guid) != 0;
}
inline bool Ready(Player* p)
{
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    auto* group = p ? p->GetGroup() : nullptr;
    if (!Enabled() || !ai || ai->IsRealPlayer() || ai->HasRealPlayerMaster() || !Selected(p->GetGUID().GetCounter()) ||
        !p->GetSession() || !p->GetSession()->IsBot() || !p->IsInWorld() || !p->IsAlive() ||
        p->IsInCombat() || p->IsNonMeleeSpellCast(false) || p->isMoving() || p->duel || p->soulDuel.Active() ||
        p->soulGathering.Active() || p->GetLootGUID() || p->GetTradeData() || p->IsInFlight() ||
        p->IsBeingTeleported() || p->InBattleground() || p->InBattlegroundQueue() ||
        !group || p->GetMap()->IsDungeon() || group->GetMembersCount() < 3 || group->GetMembersCount() > 40 ||
        ai->instanceExit.Active() || ai->auctionTravel.Active() || ai->rendezvousTarget || ai->reagentTravel.valid ||
        std::holds_alternative<NewRpgInfo::DoQuest>(ai->rpgInfo.data) || !AiMmoInstanceExit::LoadReady()) return false;
    // Native LFG self-leave teleports dungeon occupants to the entry point;
    // ordinary instance departure can also schedule homebind evacuation.
    // A self-membership-only lease authorizes neither travel side effect.
    // Reject before the opcode, not after an irreversible failed receipt.
    auto state = sLFGMgr->GetState(p->GetGUID());
    if (state != lfg::LFG_STATE_NONE && state != lfg::LFG_STATE_DUNGEON && state != lfg::LFG_STATE_FINISHED_DUNGEON) return false;
    // Never abandon a live human's group or an ongoing fight. Offline members
    // cannot be identified here and therefore are not inferred to be bots.
    bool ownMember = false;
    for (auto const& member : group->GetMemberSlots())
    {
        if (member.guid == p->GetGUID()) ownMember = true;
        auto* peer = ObjectAccessor::FindPlayer(member.guid);
        auto* peerAI = peer ? GET_PLAYERBOT_AI(peer) : nullptr;
        if (!peerAI || peerAI->IsRealPlayer() || peerAI->HasRealPlayerMaster() || !peer->GetSession() ||
            !peer->GetSession()->IsBot() || !peer->IsInWorld() || peer->IsInCombat() || peer->IsBeingTeleported()) return false;
    }
    return ownMember;
}
// Called synchronously on the native world thread after the durable claim.
// A pending-invite branch is impossible: exact existing group is mandatory.
inline bool Execute(Player* p, Request const& r, uint64_t now)
{
    if (!Ready(p) || !AiMmoContinuousDuel::BootMatches(r.boot) || p->GetGUID().GetCounter() != r.body ||
        p->soulChatAuthority.Generation() != r.generation || p->GetMapId() != r.map ||
        p->GetInstanceId() != r.instance || p->GetPhaseMask() != r.phase ||
        p->GetGroup()->GetGUID().GetCounter() != r.group || p->GetGroup()->GetMembersCount() != r.members) return false;
    auto* ai = GET_PLAYERBOT_AI(p);
    if (!ai->partyDeparture.Admit(r, now)) return false;
    auto own = p->GetGUID();
    std::set<ObjectGuid> peers;
    for (auto const& member : p->GetGroup()->GetMemberSlots()) if (member.guid != own) peers.insert(member.guid);
    WorldPacket packet(CMSG_GROUP_DISBAND);
    p->GetSession()->HandleGroupDisbandOpcode(packet); // Normal self-leave opcode, not Group::Disband.
    // Resolve the group afresh: no pre-dispatch Group pointer survives native hooks.
    auto* remaining = sGroupMgr->GetGroupByGUID(r.group);
    std::set<ObjectGuid> after;
    if (remaining) for (auto const& member : remaining->GetMemberSlots()) after.insert(member.guid);
    bool removed = !p->GetGroup() && !after.count(own);
    bool retained = remaining && after == peers;
    ai->partyDeparture.Finish(AiMmoInstanceExit::Now(), p->soulChatAuthority.Generation(), p->GetMapId(),
        p->GetInstanceId(), p->GetPhaseMask(), removed, retained, static_cast<uint32_t>(after.size()));
    return true; // Actual completion is read from the native membership receipt.
}
}
