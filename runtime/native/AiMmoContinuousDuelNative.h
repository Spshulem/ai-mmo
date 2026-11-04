#pragma once
#include "AiMmoContinuousDuelReceipt.h"
#include "AiMmoGatheringNative.h"
#include "ObjectAccessor.h"
#include "Opcodes.h"
#include "LFGMgr.h"

namespace AiMmoContinuousDuel
{
inline bool Safe(Player* p, bool combat = false)
{
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    return ai && !ai->IsRealPlayer() && !ai->HasRealPlayerMaster() && Selected(p->GetGUID().GetCounter()) &&
        p->GetSession() && p->GetSession()->IsBot() && p->IsInWorld() && p->IsAlive() &&
        (combat || !p->IsInCombat()) && !p->GetGroup() && !p->GetTradeData() && !p->IsInFlight() &&
        !p->IsBeingTeleported() && !p->InBattleground() && !p->InBattlegroundQueue() &&
        p->GetMap() && !p->GetMap()->IsDungeon() && !p->GetInstanceId() &&
        !ai->rendezvousTarget && !ai->reagentTravel.valid && !ai->auctionTravel.Active() && !ai->instanceExit.Active() &&
        !p->soulGathering.Active() && !std::holds_alternative<NewRpgInfo::DoQuest>(ai->rpgInfo.data) &&
        sLFGMgr->GetState(p->GetGUID()) == lfg::LFG_STATE_NONE;
}
inline bool NearbyPair(Player* a, Player* b)
{
    return a && b && a != b && Safe(a) && Safe(b) && !a->duel && !b->duel &&
        !a->IsNonMeleeSpellCast(false) && !b->IsNonMeleeSpellCast(false) && !a->GetLootGUID() && !b->GetLootGUID() &&
        a->GetMap() == b->GetMap() && a->InSamePhase(b) && a->GetDistance(b) <= 15.0f && a->IsWithinLOSInMap(b) &&
        a->GetHealthPct() >= 90 && b->GetHealthPct() >= 90 && !a->soulDuel.Active() && !b->soulDuel.Active();
}
inline void Stop(Player* a, Player* b, char const* reason)
{
    auto now = Now();
    // Stop only the native duel matching this exact consumed pair. Never send
    // the forfeit opcode: it reports WON and could fabricate fight completion.
    bool exact = a && b && CurrentNativePair(a,b,std::min(now,a->soulDuel.request.expires - 1),false);
    if (exact) a->DuelComplete(DUEL_INTERRUPTED);
    if (a) a->soulDuel.Fail(now,reason);
    if (b && a && Reciprocal(a->soulDuel.request,b->soulDuel.request)) b->soulDuel.Fail(now,reason);
}
inline bool Drive(PlayerbotAI* ai)
{
    Player* p = ai->GetBot(); auto& lease = p->soulDuel;
    if (!lease.Active()) return false;
    auto* peer = ObjectAccessor::FindPlayer(ObjectGuid::Create<HighGuid::Player>(lease.request.peer));
    auto now = Now();
    bool const running = lease.phase == "started";
    if (!Enabled() || !BootMatches(lease.request.boot) || !peer || !Safe(p,running) || !Safe(peer,running) || p->GetMap() != peer->GetMap() ||
        !AiMmoGathering::LoadReady() || !CurrentPair(lease,peer->soulDuel,now,
            p->soulChatAuthority.Generation(),peer->soulChatAuthority.Generation(),p->GetMapId(),peer->GetMapId(),
            p->GetPhaseMask(),peer->GetPhaseMask()))
    { Stop(p,peer,"native_duel_scope_or_readiness_changed"); return false; }
    if (lease.phase == "admitted")
    {
        if (now - lease.admittedAt > 10000) { Stop(p,peer,"native_duel_request_not_observed"); return false; }
        // Only the stable lower GUID sends the normal request, once. The other
        // actor cannot initiate a second challenge while its receipt is pending.
        if (lease.request.body < lease.request.peer && !lease.castAttempted)
        {
            lease.castAttempted = true;
            if (!p->duel && !peer->duel && p->GetDistance(peer) <= 15 && p->IsWithinLOSInMap(peer) &&
                !p->IsNonMeleeSpellCast(false) && !peer->IsNonMeleeSpellCast(false))
                p->CastSpell(peer,7266,false);
        }
        return true;
    }
    if (!CurrentNativePair(p,peer,now)) { Stop(p,peer,"native_duel_identity_changed"); return false; }
    if (lease.phase == "requested")
    {
        if (now - lease.requestedAt > 10000) { Stop(p,peer,"native_duel_start_not_observed"); return false; }
        if (p != p->duel->Initiator && p->duel->State == DUEL_STATE_CHALLENGED && !lease.acceptanceAttempted)
        {
            lease.acceptanceAttempted = true;
            WorldPacket packet(CMSG_DUEL_ACCEPTED,8); packet << p->GetGuidValue(PLAYER_DUEL_ARBITER); packet.rpos(0);
            p->GetSession()->HandleDuelAcceptedOpcode(packet);
        }
        return true; // Acceptance/countdown is not native start evidence.
    }
    if (p->duel->State != DUEL_STATE_IN_PROGRESS)
    { Stop(p,peer,"native_duel_state_changed"); return false; }
    ActivityType const types[] = { ALL_ACTIVITY, PARTY_ACTIVITY, RPG_ACTIVITY, GRIND_ACTIVITY, DETAILED_MOVE_ACTIVITY };
    for (auto type : types)
        if (!ai->AllowActivity(type))
            ai->AllowActivity(type,true);
    if (!p->IsInCombat() && !p->IsNonMeleeSpellCast(false))
    {
        if (ai->GetState() != BOT_STATE_COMBAT) ai->SetNextCheckDelay(0);
        ai->DoSpecificAction("attack duel opponent",Event(),true);
    }
    return false; // Normal native class combat and survival reactions own combat.
}
inline bool ActiveCombat(Player* p)
{
    auto* peer = p && p->duel ? p->duel->Opponent : nullptr;
    return Enabled() && p && p->soulDuel.phase == "started" && Safe(p,true) && Safe(peer,true) &&
        CurrentNativePair(p,peer,Now()) && AiMmoGathering::LoadReady();
}
}
