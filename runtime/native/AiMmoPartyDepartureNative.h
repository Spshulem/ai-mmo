#pragma once
#include "AiMmoPartyDeparture.h"
#include "AiMmoContinuousDuel.h"
#include "AiMmoInstanceExitNative.h"
#include "GroupMgr.h"
#include "ObjectAccessor.h"
#include "Opcodes.h"
#include "LFGMgr.h"
#include "Map.h"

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
// Only the existing LFG hook may perform travel. Ordinary grouped dungeon
// departure has delayed homebind evacuation and is not a scoped motor here.
inline bool Destination(Player* p, Request& r)
{
    r.travel = p->GetMap()->IsDungeon();
    if (!r.travel) return true;
    auto* group = p->GetGroup();
    if (!group || !group->isLFGGroup() || p->HasEntryPointTaxiPath() ||
        !sLFGMgr->isOptionEnabled(lfg::LFG_OPTION_ENABLE_DUNGEON_FINDER | lfg::LFG_OPTION_ENABLE_RAID_BROWSER |
            lfg::LFG_OPTION_ENABLE_SEASONAL_BOSSES) || p->GetMapId() != sLFGMgr->GetDungeonMapId(group->GetGUID())) return false;
    auto const& entry = p->GetEntryPoint();
    bool home = entry.m_mapId == MAPID_INVALID;
    r.destinationMap = home ? p->m_homebindMapId : entry.m_mapId;
    r.x = home ? p->m_homebindX : entry.GetPositionX();
    r.y = home ? p->m_homebindY : entry.GetPositionY();
    r.z = home ? p->m_homebindZ : entry.GetPositionZ();
    r.orientation = home ? p->GetOrientation() : entry.GetOrientation();
    auto const* map = sMapStore.LookupEntry(r.destinationMap);
    return map && !map->IsDungeon() && !map->IsBattlegroundOrArena() &&
        std::isfinite(r.x) && std::isfinite(r.y) && std::isfinite(r.z) && std::isfinite(r.orientation);
}
inline bool SameDestination(Request const& a, Request const& b)
{
    return a.travel == b.travel && (!a.travel || (a.destinationMap == b.destinationMap &&
        a.x == b.x && a.y == b.y && a.z == b.z && a.orientation == b.orientation));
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
        !group || group->GetMembersCount() < 3 || group->GetMembersCount() > 40 || ai->partyDeparture.phase == "admitted" ||
        ai->instanceExit.Active() || ai->auctionTravel.Active() || ai->rendezvousTarget || ai->reagentTravel.valid ||
        std::holds_alternative<NewRpgInfo::DoQuest>(ai->rpgInfo.data) || !AiMmoInstanceExit::LoadReady()) return false;
    Request destination;
    if (!Destination(p, destination)) return false;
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
    Request destination;
    if (!Destination(p, destination) || !SameDestination(r, destination)) return false;
    if (!ai->partyDeparture.Admit(r, now)) return false;
    auto own = p->GetGUID();
    for (auto const& member : p->GetGroup()->GetMemberSlots())
        if (member.guid != own) ai->partyDeparture.retainedPeers.insert(member.guid.GetCounter());
    WorldPacket packet(CMSG_GROUP_DISBAND);
    p->GetSession()->HandleGroupDisbandOpcode(packet); // Normal self-leave opcode, not Group::Disband.
    // Resolve the group afresh: no pre-dispatch Group pointer survives native hooks.
    auto* remaining = sGroupMgr->GetGroupByGUID(r.group);
    std::set<uint32_t> after;
    if (remaining) for (auto const& member : remaining->GetMemberSlots()) after.insert(member.guid.GetCounter());
    bool removed = !p->GetGroup() && !after.count(own.GetCounter());
    bool retained = remaining && after == ai->partyDeparture.retainedPeers;
    if (r.travel && removed && retained) return true; // Pending until real world-thread arrival, never HTTP success.
    ai->partyDeparture.Finish(AiMmoInstanceExit::Now(), p->soulChatAuthority.Generation(), p->GetMapId(),
        p->GetInstanceId(), p->GetPhaseMask(), removed, retained, static_cast<uint32_t>(after.size()),
        p->GetPositionX(), p->GetPositionY(), p->GetPositionZ(), p->HasAura(lfg::LFG_SPELL_DUNGEON_DESERTER));
    return true; // Actual completion is read from the native membership receipt.
}
inline bool Drive(PlayerbotAI* ai)
{
    auto& ledger = ai->partyDeparture;
    if (ledger.phase != "admitted") return false;
    Player* p = ai->GetBot(); auto const& r = ledger.request; auto now = AiMmoInstanceExit::Now();
    bool identity = AiMmoContinuousDuel::BootMatches(r.boot) && p->GetGUID().GetCounter() == r.body &&
        p->soulChatAuthority.Generation() == r.generation;
    if (identity && now < r.expires && p->IsBeingTeleported()) return true;
    auto* group = sGroupMgr->GetGroupByGUID(r.group);
    std::set<uint32_t> peers;
    if (group) for (auto const& member : group->GetMemberSlots()) peers.insert(member.guid.GetCounter());
    bool removed = !p->GetGroup() && !peers.count(r.body);
    bool retained = group && peers == ledger.retainedPeers;
    // An absent or redirected teleport becomes failure at its finite deadline.
    bool arrived = p->IsInWorld() && !p->IsBeingTeleported() && !p->IsInFlight() &&
        p->GetMapId() == r.destinationMap && p->GetInstanceId() == 0;
    if (identity && now < r.expires && removed && retained && !arrived) return true;
    ledger.Finish(now, identity ? r.generation : 0, p->GetMapId(), p->GetInstanceId(), p->GetPhaseMask(),
        removed && arrived, retained, peers.size(), p->GetPositionX(), p->GetPositionY(), p->GetPositionZ(),
        p->HasAura(lfg::LFG_SPELL_DUNGEON_DESERTER));
    return false;
}
}
