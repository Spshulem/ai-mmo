#pragma once
#include "Playerbots.h"
#include "PathGenerator.h"
#include "Config.h"
#include "AiMmoInstanceExitNative.h"
#include <list>

namespace AiMmoAuctionTravel
{
inline bool Safe(PlayerbotAI* ai)
{
    if (!ai) return false;
    auto* p = ai->GetBot();
    auto const* quest = std::get_if<NewRpgInfo::DoQuest>(&ai->rpgInfo.data);
    return AiMmoInstanceExit::Safe(ai) && !ai->instanceExit.Active() &&
        !p->IsBeingTeleported() && !p->IsNonMeleeSpellCast(false) && !p->IsFlying() &&
        p->GetMap() && !p->GetMap()->IsDungeon() && !p->GetInstanceId() &&
        (!quest || quest->commitmentId.empty()) &&
        sConfigMgr->GetOption<bool>("AiMmo.OwnedAuctionEnabled", false);
}
inline bool Compatible(Player* p, CreatureData const* spawn)
{
    if (!spawn || spawn->mapid != p->GetMapId() || !(spawn->phaseMask & p->GetPhaseMask())) return false;
    auto const* info = sObjectMgr->GetCreatureTemplate(spawn->id1);
    auto const* faction = info ? sFactionTemplateStore.LookupEntry(info->faction) : nullptr;
    return faction && (info->npcflag & UNIT_NPC_FLAG_AUCTIONEER) &&
        Unit::GetFactionReactionTo(p->GetFactionTemplateEntry(), faction) >= REP_NEUTRAL;
}
inline CreatureData const* Find(PlayerbotAI* ai)
{
    if (!Safe(ai) || ai->auctionTravel.Active() || !AiMmoInstanceExit::LoadReady()) return nullptr;
    auto* p = ai->GetBot(); CreatureData const* best = nullptr; float nearest = 1500.0f;
    // World spawn knowledge is a route hint, not proof of a live auctioneer.
    // Scan only when considering a newly earned eligible stack, not per tick.
    for (auto const* spawn : WorldPosition(p).getCreaturesNear(nearest))
        if (Compatible(p, spawn))
        {
            float distance = p->GetDistance(spawn->posX, spawn->posY, spawn->posZ);
            if (distance > 5.0f && distance < nearest) { nearest = distance; best = spawn; }
        }
    return best;
}
inline std::string Snapshot(Player* p, CreatureData const* spawn)
{
    return std::to_string(p->soulChatAuthority.Generation()) + ":" + std::to_string(p->GetMapId()) + ":" +
        std::to_string(p->GetPhaseMask()) + ":" + std::to_string(spawn->spawnId);
}
inline bool CompatibleMailbox(Player* p, GameObjectData const* spawn)
{
    if (!spawn || spawn->mapid != p->GetMapId() || !(spawn->phaseMask & p->GetPhaseMask())) return false;
    auto const* info = sObjectMgr->GetGameObjectTemplate(spawn->id);
    return info && info->type == GAMEOBJECT_TYPE_MAILBOX;
}
inline GameObjectData const* FindMailbox(PlayerbotAI* ai)
{
    if (!Safe(ai) || ai->auctionTravel.Active() || !AiMmoInstanceExit::LoadReady()) return nullptr;
    auto* p = ai->GetBot(); GameObjectData const* best = nullptr; float nearest = 1500.0f;
    for (auto const* spawn : WorldPosition(p).getGameObjectsNear(nearest))
        if (CompatibleMailbox(p, spawn))
        {
            float distance = p->GetDistance(spawn->posX, spawn->posY, spawn->posZ);
            if (distance > 5.0f && distance < nearest) { nearest = distance; best = spawn; }
        }
    return best;
}
inline std::string MailboxSnapshot(Player* p, GameObjectData const* spawn)
{
    return "mailbox:" + std::to_string(p->soulChatAuthority.Generation()) + ":" + std::to_string(p->GetMapId()) + ":" +
        std::to_string(p->GetPhaseMask()) + ":" + std::to_string(spawn->spawnId);
}
inline void Stop(PlayerbotAI* ai, char const* phase)
{
    ai->auctionTravel.phase = phase;
    ai->GetBot()->StopMoving(); ai->GetBot()->GetMotionMaster()->Clear();
}
inline bool Drive(PlayerbotAI* ai)
{
    auto& lease = ai->auctionTravel;
    if (!lease.Active()) return false;
    auto* p = ai->GetBot(); auto now = AiMmoInstanceExit::Now();
    if (lease.targetKind == "mailbox")
    {
        auto const* spawn = sObjectMgr->GetGameObjectData(lease.spawn);
        if (now >= lease.expires || p->soulChatAuthority.Generation() != lease.generation ||
            p->GetMapId() != lease.map || p->GetPhaseMask() != lease.phaseMask || !Safe(ai) || !CompatibleMailbox(p, spawn))
        { Stop(ai, "failed"); return false; }
        if (lease.phase == "arrived") return true;
        std::list<GameObject*> nearby;
        p->GetGameObjectListWithEntryInGrid(nearby, spawn->id, 5.0f);
        for (auto* box : nearby)
            if (box && box->GetSpawnId() == lease.spawn &&
                p->GetGameObjectIfCanInteractWith(box->GetGUID(), GAMEOBJECT_TYPE_MAILBOX) == box)
            {
                lease.arrivalGuid = box->GetGUID().GetCounter();
                Stop(ai, "arrived"); return true;
            }
        if (p->GetDistance(lease.x, lease.y, lease.z) > 2.0f)
        { lease.x = p->GetPositionX(); lease.y = p->GetPositionY(); lease.z = p->GetPositionZ(); lease.progressAt = now; }
        if (now - lease.progressAt > 60000) { Stop(ai, "failed"); return false; }
        if (!p->isMoving())
        {
            PathGenerator path(p);
            if (++lease.segments > 32 || !path.CalculatePath(spawn->posX, spawn->posY, spawn->posZ, false) ||
                (path.GetPathType() & (PATHFIND_NOPATH | PATHFIND_SHORTCUT | PATHFIND_NOT_USING_PATH | PATHFIND_FARFROMPOLY)) ||
                path.GetPath().size() < 2 || path.getPathLength() < 1)
            { Stop(ai, "failed"); return false; }
            auto end = path.GetActualEndPosition();
            if (p->GetDistance(end.x, end.y, end.z) < 1) { Stop(ai, "failed"); return false; }
            p->GetMotionMaster()->MovePoint(lease.spawn, end.x, end.y, end.z, FORCED_MOVEMENT_NONE, 0.0f, 0.0f, true, false);
        }
        return true;
    }
    auto const* spawn = sObjectMgr->GetCreatureData(lease.spawn);
    if (now >= lease.expires || p->soulChatAuthority.Generation() != lease.generation ||
        p->GetMapId() != lease.map || p->GetPhaseMask() != lease.phaseMask || !Safe(ai) || !Compatible(p, spawn))
    { Stop(ai, "failed"); return false; }
    if (lease.phase == "arrived") return true; // Hold scope until Lua revalidates and releases it.
    std::list<Creature*> nearby;
    p->GetCreatureListWithEntryInGrid(nearby, spawn->id1, 5.0f);
    for (auto* npc : nearby)
        if (npc && npc->GetSpawnId() == lease.spawn &&
            p->GetNPCIfCanInteractWith(npc->GetGUID(), UNIT_NPC_FLAG_AUCTIONEER) == npc)
        {
            lease.arrivalGuid = npc->GetGUID().GetCounter();
            Stop(ai, "arrived"); return true; // No item or currency mutation.
        }
    if (p->GetDistance(lease.x, lease.y, lease.z) > 2.0f)
    { lease.x = p->GetPositionX(); lease.y = p->GetPositionY(); lease.z = p->GetPositionZ(); lease.progressAt = now; }
    if (now - lease.progressAt > 60000) { Stop(ai, "failed"); return false; }
    if (!p->isMoving())
    {
        PathGenerator path(p);
        if (++lease.segments > 32 || !path.CalculatePath(spawn->posX, spawn->posY, spawn->posZ, false) ||
            (path.GetPathType() & (PATHFIND_NOPATH | PATHFIND_SHORTCUT | PATHFIND_NOT_USING_PATH | PATHFIND_FARFROMPOLY)) ||
            path.GetPath().size() < 2 || path.getPathLength() < 1)
        { Stop(ai, "failed"); return false; }
        auto end = path.GetActualEndPosition();
        if (p->GetDistance(end.x, end.y, end.z) < 1) { Stop(ai, "failed"); return false; }
        p->GetMotionMaster()->MovePoint(lease.spawn, end.x, end.y, end.z, FORCED_MOVEMENT_NONE, 0.0f, 0.0f, true, false);
    }
    return true;
}
}
