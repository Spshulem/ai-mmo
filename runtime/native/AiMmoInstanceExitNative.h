#pragma once
#include "Playerbots.h"
#include "PathGenerator.h"
#include "UpdateTime.h"
#include <algorithm>
#include <chrono>

namespace AiMmoInstanceExit
{
inline uint64_t Now()
{
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
}
inline bool Safe(PlayerbotAI* ai)
{
    Player* p = ai->GetBot();
    return !ai->IsRealPlayer() && !ai->HasRealPlayerMaster() && p->GetSession() && p->GetSession()->IsBot() &&
        p->IsInWorld() && p->IsAlive() && !p->IsInCombat() && !p->duel && !p->soulDuel.Active() && !p->GetGroup() && !p->GetTradeData() &&
        !p->IsInFlight() && !p->InBattleground() && !p->InBattlegroundQueue() && !ai->rendezvousTarget && !ai->reagentTravel.valid;
}
inline bool LoadReady()
{
    return sWorldUpdateTime.GetLastUpdateTime() > 0 && sWorldUpdateTime.GetLastUpdateTime() <= 1000 &&
        sWorldUpdateTime.GetPercentile(95) > 0 && sWorldUpdateTime.GetPercentile(95) <= 1500;
}
inline bool Segment(Player* p, AreaTrigger const* at, G3D::Vector3& endpoint)
{
    if (!at || at->map != p->GetMapId()) return false;
    if (p->IsInAreaTriggerRadius(at)) { endpoint = G3D::Vector3(at->x, at->y, at->z); return true; }
    PathGenerator path(p);
    if (!path.CalculatePath(at->x, at->y, at->z, false) ||
        (path.GetPathType() & (PATHFIND_NOPATH | PATHFIND_SHORTCUT | PATHFIND_NOT_USING_PATH | PATHFIND_FARFROMPOLY)) ||
        path.GetPath().size() < 2 || path.getPathLength() < 1) return false;
    // Long paths may legitimately end at the mmap segment limit. Follow only
    // the calculated segment, then re-evaluate under the same finite lease.
    endpoint = path.GetActualEndPosition();
    return p->GetDistance(endpoint.x, endpoint.y, endpoint.z) >= 1;
}
inline uint32 FindExit(PlayerbotAI* ai)
{
    Player* p = ai->GetBot();
    if (!Safe(ai) || !LoadReady() || ai->instanceExit.Active() || p->IsBeingTeleported() ||
        p->IsNonMeleeSpellCast(false) || !p->GetMap()->IsDungeon() || !p->GetInstanceId()) return 0;
    std::vector<std::pair<float, uint32>> candidates;
    for (auto const& entry : sObjectMgr->GetAllAreaTriggerTeleports())
    {
        auto const* at = sObjectMgr->GetAreaTrigger(entry.first);
        auto const* destination = sMapStore.LookupEntry(entry.second.target_mapId);
        if (at && at->map == p->GetMapId() && destination && !destination->IsDungeon() && !destination->IsBattlegroundOrArena())
            candidates.emplace_back(p->GetDistance(at->x, at->y, at->z), entry.first);
    }
    std::sort(candidates.begin(), candidates.end());
    for (auto const& candidate : candidates)
    {
        G3D::Vector3 endpoint;
        if (Segment(p, sObjectMgr->GetAreaTrigger(candidate.second), endpoint)) return candidate.second;
    }
    return 0;
}
inline void Fail(PlayerbotAI* ai)
{
    ai->instanceExit.phase = "failed";
    ai->GetBot()->StopMoving(); ai->GetBot()->GetMotionMaster()->Clear();
}
// Runs before ordinary motor scheduling, even if Lua is reloaded. A finite
// native lease, not a persistent autopilot goal, owns each walking segment.
inline bool Drive(PlayerbotAI* ai)
{
    auto& lease = ai->instanceExit;
    if (!lease.Active()) return false;
    Player* p = ai->GetBot(); auto now = Now();
    if (now >= lease.expires || p->soulChatAuthority.Generation() != lease.generation || !Safe(ai))
    { Fail(ai); return false; }
    if (lease.phase == "crossing" && !p->IsBeingTeleported() && p->GetMapId() == lease.destination && !p->GetInstanceId())
    { lease.phase = "completed"; return false; }
    if (p->IsBeingTeleported()) return true;
    if (!lease.Current(now, p->GetMapId(), p->GetInstanceId(), p->soulChatAuthority.Generation()))
    { Fail(ai); return false; }
    auto const* at = sObjectMgr->GetAreaTrigger(lease.trigger);
    auto const* portal = sObjectMgr->GetAreaTriggerTeleport(lease.trigger);
    if (!at || !portal || at->map != lease.map || portal->target_mapId != lease.destination)
    { Fail(ai); return false; }
    if (lease.phase == "crossing")
    {
        if (now - lease.triggerAt > 10000) { Fail(ai); return false; }
        return true;
    }
    if (p->IsInAreaTriggerRadius(at))
    {
        p->StopMoving(); p->GetMotionMaster()->Clear();
        lease.phase = "crossing"; lease.triggerAt = now;
        WorldPacket packet(CMSG_AREATRIGGER); packet << lease.trigger; packet.rpos(0);
        p->GetSession()->HandleAreaTriggerOpcode(packet);
        return true; // Only the later native map transition is completion.
    }
    if (p->GetDistance(lease.x, lease.y, lease.z) > 2)
    { lease.x = p->GetPositionX(); lease.y = p->GetPositionY(); lease.z = p->GetPositionZ(); lease.progressAt = now; }
    if (now - lease.progressAt > 60000) { Fail(ai); return false; }
    if (!p->isMoving())
    {
        G3D::Vector3 endpoint;
        if (++lease.segments > 32 || !Segment(p, at, endpoint)) { Fail(ai); return false; }
        p->GetMotionMaster()->MovePoint(at->map, endpoint.x, endpoint.y, endpoint.z,
            FORCED_MOVEMENT_NONE, 0.0f, 0.0f, true, false);
    }
    return true;
}
}
