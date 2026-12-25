#pragma once
#include "AiMmoDungeonReadiness.h"
#include "AiMmoDungeonReplay.h"
#include "AiMmoDungeonProposal.h"
#include "WorldPacket.h"
#include "Opcodes.h"
#include <memory>

namespace AiMmoDungeonAuthority
{
// Trusted native owner-thread adapter, intentionally not registered as a Lua
// method. The all-five callback must validate the shared immutable native lease
// set; readiness/candidates/model-authored consent cannot replace that gate.
// "queued" describes one normal client packet, never entry or completion.
template<class AllFiveCurrent, class ReserveOnce>
char const* QueuePreparation(Player* p, Request const& r, AllFiveCurrent allFiveCurrent, ReserveOnce reserveOnce)
{
    uint64_t now = AiMmoContinuousDuel::Now();
    if (!ReadyForQueue(p, r) || !p->soulDungeon.Current(now, p->soulChatAuthority.Generation(), r.boot) ||
        !(p->soulDungeon.Binding() == r) || !allFiveCurrent(r, now)) return "native_dungeon_queue_denied";
    Member const* owner = nullptr;
    for (auto const& member : r.roster) if (member.body == r.body) owner = &member;
    if (!owner) return "native_dungeon_queue_denied";
    auto packet = std::make_unique<WorldPacket>(CMSG_LFG_JOIN);
    *packet << uint32(owner->role) << bool(false) << bool(false);
    *packet << uint8(1) << uint32(6); // Exactly one catalog entry, not random content.
    *packet << uint8(3) << uint8(0) << uint8(0) << uint8(0) << std::string();
    if (!p->soulDungeon.Consume(r, now, p->GetGUID().GetCounter(), p->soulChatAuthority.Generation(), r.boot,
        true, reserveOnce)) return "native_dungeon_reservation_unavailable";
    // fsync can outlast a short lease. Recheck before handing ownership of the
    // normal packet to the core; partial failure never rolls back replay marks.
    now = AiMmoContinuousDuel::Now();
    if (!ReadyForQueue(p, r) || !p->soulDungeon.RefreshNative(now, p->soulChatAuthority.Generation(), r.boot, true) ||
        !allFiveCurrent(r, now))
    { p->soulDungeon.Revoke(owner->lease, owner->generation); return "native_dungeon_queue_denied"; }
    p->GetSession()->QueuePacket(packet.release());
    if (!p->soulDungeon.RefreshNative(AiMmoContinuousDuel::Now(), p->soulChatAuthority.Generation(), r.boot, true, true))
        return "native_dungeon_packet_queued_authority_withdrawn";
    return "native_dungeon_packet_queued";
}
template<class AllFiveCurrent>
char const* QueuePreparation(Player* p, Request const& r, AllFiveCurrent allFiveCurrent)
{ return QueuePreparation(p, r, allFiveCurrent, ReserveDungeonOnce); }
inline char const* QueuePreparation(Player* p, Request const& r, bool (*allFiveCurrent)(Request const&, uint64_t))
{
    if (!allFiveCurrent) return "native_dungeon_queue_denied";
    return QueuePreparation<decltype(allFiveCurrent)>(p, r, allFiveCurrent);
}
}
