#pragma once
#include "AiMmoDungeonQueue.h"
#include "AiMmoDungeonMailbox.h"

namespace AiMmoDungeonAuthority
{
// Only remove this preparation's pending exact queue, using a normal client
// packet. Never teleport, leave a formed group, evict an instance actor, or
// clear another activity's movement/combat state.
inline void LeavePreparationQueue(Player* p, Mailbox::View const& v)
{
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    if (!v.queuedAt || !ai || ai->IsRealPlayer() || ai->HasRealPlayerMaster() ||
        !p->GetSession() || !p->GetSession()->IsBot() || p->GetSession()->isLogingOut() ||
        !p->IsInWorld() || p->IsDuringRemoveFromWorld() || p->GetGroup() ||
        !p->GetMap() || p->GetMap()->IsDungeon() || p->IsBeingTeleported()) return;
    Member const* owner = nullptr;
    for (auto const& member:v.request.roster) if (member.body == p->GetGUID().GetCounter()) owner=&member;
    if (!owner || p->soulChatAuthority.Generation()!=owner->generation) return;
    auto state=sLFGMgr->GetState(p->GetGUID());
    auto const& selected=sLFGMgr->GetSelectedDungeons(p->GetGUID());
    bool exact=selected.size()==1 && *selected.begin()==6;
    bool incoming=state==lfg::LFG_STATE_NONE && selected.empty() && !p->GetSession()->GetPacketQueue().empty();
    if (incoming || (exact && (state==lfg::LFG_STATE_QUEUED || state==lfg::LFG_STATE_ROLECHECK || state==lfg::LFG_STATE_PROPOSAL)))
        p->GetSession()->QueuePacket(new WorldPacket(CMSG_LFG_LEAVE));
}

template<class ReserveOnce>
void PulseWithReserve(PlayerbotAI* ai, ReserveOnce reserveOnce)
{
    Player* p = ai ? ai->GetBot() : nullptr;
    if (!p || !AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter())) return;
    p->soulDungeonMail.Process([&](Mailbox::View& v) {
        auto const& r=v.request;
        auto now=AiMmoContinuousDuel::Now(); auto generation=p->soulChatAuthority.Generation();
        auto boot=NativeBoot();
        Member const* owner=nullptr;
        for (auto const& member:r.roster) if (member.body==r.body) owner=&member;
        auto end=[&](char const* phase,char const* reason) {
            if (owner) p->soulDungeon.Revoke(owner->lease,owner->generation);
            NativeGate().Withdraw(r); LeavePreparationQueue(p,v);
            v.phase=phase; v.reason=reason; v.observed=now;
        };
        if (!owner || r.body!=p->GetGUID().GetCounter() || owner->generation!=generation || boot!=r.boot)
        { end("failed","native_owner_or_boot_changed"); return; }
        if (v.cancel) { end("cancelled","native_cancelled"); return; }
        if (now>=r.expires) { end("expired","preparation_lease_expired"); return; }
        if (!NativeDungeonEnabled()) { end("failed","native_dungeon_disabled"); return; }
        // Group/instance entry ends preparation scope, not the dungeon run.
        if (v.queuedAt && (p->GetGroup() || (p->GetMap() && p->GetMap()->IsDungeon())))
        { end("preparation_ended","formed_group_or_instance_observed"); return; }
        if (v.phase=="submitted") {
            if (!ReadyForQueue(p,r) || !NativeGate().BindBoot(boot) || !p->soulDungeon.ObserveWith(NativeGate()) ||
                !p->soulDungeon.Admit(r,now,r.body,generation,boot,true,AiMmoContinuousDuel::Selected))
            { end("denied","native_preparation_admission_denied"); return; }
            v.phase="admitted"; v.reason="native_preparation_admitted";
        }
        bool ready=v.queuedAt ? ReadyWhileQueued(p,r,now,v.queuedAt) : ReadyForQueue(p,r);
        if (!p->soulDungeon.RefreshNative(now,generation,boot,ready,v.queuedAt!=0))
        { end("failed","native_preparation_readiness_changed"); return; }
        v.observed=now;
        if (!v.dispatch || v.queuedAt) return;
        if (!AllFiveCurrent(r,now)) { v.reason="waiting_for_exact_five_native_authorities"; return; }
        auto result=QueuePreparation(p,r,AllFiveCurrent,reserveOnce);
        if (std::string(result)=="native_dungeon_packet_queued") {
            v.queuedAt=AiMmoContinuousDuel::Now(); v.phase="queued"; v.reason=result;
        } else {
            // A packet can already be owned by the normal session even if its
            // post-queue gate refresh failed. Preserve that fact for cleanup.
            if (std::string(result)=="native_dungeon_packet_queued_authority_withdrawn") v.queuedAt=AiMmoContinuousDuel::Now();
            end("failed",result);
        }
    });
}
inline void Pulse(PlayerbotAI* ai) { PulseWithReserve(ai,ReserveDungeonOnce); }
}
