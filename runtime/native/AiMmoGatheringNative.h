#pragma once
#include "AiMmoGatheringObservation.h"
#include "AiMmoInstanceExitNative.h"
#include "LootObjectStack.h"
#include "DBCStores.h"

namespace AiMmoGathering
{
inline bool Enabled()
{
    auto const* value = std::getenv("AI_MMO_SOUL_GATHERING_ENABLED");
    return value && std::string(value) == "1";
}
inline bool Safe(PlayerbotAI* ai)
{
    if (!ai || !AiMmoInstanceExit::Safe(ai)) return false;
    Player* p = ai->GetBot();
    return p->GetMap() && !p->GetMap()->IsDungeon() && !p->GetInstanceId() &&
        !p->IsBeingTeleported() && !ai->auctionTravel.Active() && !ai->instanceExit.Active() &&
        !std::holds_alternative<NewRpgInfo::DoQuest>(ai->rpgInfo.data);
}
inline bool LoadReady()
{
    return AiMmoQuestActivity::LoadReady(sWorldUpdateTime.GetLastUpdateTime(), sWorldUpdateTime.GetPercentile(95),
        AiMmoQuestActivity::LoadLimit(std::getenv("AI_MMO_CONTINUOUS_SOUL_EXECUTION_MAX_TICK_MS")));
}
inline bool Resource(Player* p, GameObject* node, bool unopened)
{
    auto const* info = node ? node->GetGOInfo() : nullptr;
    if (!info || !node->IsInWorld() || !node->isSpawned() || node->GetGoType() != GAMEOBJECT_TYPE_CHEST ||
        !info->GetLootId() || node->GetMap() != p->GetMap() || !p->InSamePhase(node) ||
        p->GetDistance(node) > 80 || !p->IsWithinLOSInMap(node) ||
        node->HasFlag(GAMEOBJECT_FLAGS, GO_FLAG_INTERACT_COND | GO_FLAG_NOT_SELECTABLE) ||
        (unopened && node->GetGoState() != GO_STATE_READY)) return false;
    auto req = AiMmoGatheringObservation::ResourceRequirement(sLockStore.LookupEntry(info->GetLockId()),
        LOCK_KEY_SKILL, SKILL_HERBALISM, SKILL_MINING, [](unsigned type) { return SkillByLockType(LockType(type)); });
    return req && p->GetSkillValue(req->skill) > 0 && p->GetSkillValue(req->skill) >= req->value &&
        p->HasSpell(req->skill == SKILL_HERBALISM ? 2366 : 2575);
}
inline void Stop(PlayerbotAI* ai, char const* reason)
{
    Player* p = ai->GetBot(); auto& lease = p->soulGathering;
    lease.Fail(reason);
    // Never cancel survival combat or clear a new actor's movement/spell.
    if (p->soulChatAuthority.Generation() == lease.request.generation && !p->IsInCombat() &&
        !p->IsInFlight() && !p->IsBeingTeleported())
    {
        p->StopMoving(); p->GetMotionMaster()->Clear();
        if (p->FindCurrentSpellBySpellId(lease.request.spell)) p->InterruptNonMeleeSpells(false, lease.request.spell);
        if (p->GetLootGUID().GetRawValue() == lease.request.node) p->GetSession()->DoLootRelease(p->GetLootGUID());
    }
}
inline bool Drive(PlayerbotAI* ai)
{
    Player* p = ai->GetBot(); auto& lease = p->soulGathering;
    if (!lease.Active()) return false;
    auto now = AiMmoInstanceExit::Now();
    if (!Enabled() || !Safe(ai) || !LoadReady() ||
        !lease.Current(now, p->soulChatAuthority.Generation(), p->GetMapId(), p->GetPhaseMask()))
    { Stop(ai, "native_scope_or_readiness_changed"); return false; }
    auto* node = p->GetMap()->GetGameObject(ObjectGuid(lease.request.node));
    if (!node || node->GetSpawnId() != lease.request.spawn || node->GetEntry() != lease.request.entry ||
        !Resource(p, node, lease.phase == "walking"))
    { Stop(ai, "native_resource_unavailable"); return false; }
    if (lease.phase == "walking")
    {
        if (p->GetDistance(node) > INTERACTION_DISTANCE - 2.0f)
        {
            if (!p->isMoving())
            {
                PathGenerator path(p);
                if (++lease.segments > 16 || !path.CalculatePath(node->GetPositionX(), node->GetPositionY(), node->GetPositionZ(), false) ||
                    (path.GetPathType() & (PATHFIND_NOPATH | PATHFIND_SHORTCUT | PATHFIND_NOT_USING_PATH | PATHFIND_FARFROMPOLY)) ||
                    path.GetPath().size() < 2 || path.getPathLength() < 1)
                { Stop(ai, "native_path_unavailable"); return false; }
                auto end = path.GetActualEndPosition();
                p->GetMotionMaster()->MovePoint(lease.request.spawn, end.x, end.y, end.z, FORCED_MOVEMENT_NONE, 0.0f, 0.0f, true, false);
            }
            return true;
        }
        p->StopMoving(); p->GetMotionMaster()->Clear();
        if (p->IsNonMeleeSpellCast(false) || p->GetLootGUID())
        { Stop(ai, "native_interaction_busy"); return false; }
        if (p->IsMounted()) p->Dismount();
        ai->GetAiObjectContext()->GetValue<LootObject>("loot target")->Set(LootObject(p, node->GetGUID()));
        lease.phase = "casting"; lease.castAt = now;
        if (!ai->CastSpell(lease.request.spell, p))
        { Stop(ai, "native_harvest_cast_rejected"); return false; }
        return true; // Spell dispatch is not an acquisition receipt.
    }
    if (lease.phase == "casting")
    {
        if (p->GetLootGUID() == node->GetGUID()) lease.phase = "looting";
        else if (now - lease.castAt > 15000) { Stop(ai, "native_loot_window_not_observed"); return false; }
        else return true;
    }
    if (p->GetLootGUID() != node->GetGUID() || p->GetDistance(node) > INTERACTION_DISTANCE || ++lease.lootAttempts > 1)
    { Stop(ai, "native_loot_source_changed"); return false; }
    // At most sixteen native loot slots. The normal opcode validates rights,
    // actual loot contents and capacity and invokes StoreLootItem. No gold,
    // item creation, mail fallback, fabricated goods or inventory repair.
    unsigned slots = std::min<unsigned>(16, node->loot.GetMaxSlotInLootFor(p));
    for (unsigned slot = 0; slot < slots; ++slot)
    {
        if (!lease.Current(AiMmoInstanceExit::Now(), p->soulChatAuthority.Generation(), p->GetMapId(), p->GetPhaseMask())) break;
        WorldPacket packet(CMSG_AUTOSTORE_LOOT_ITEM, 1); packet << uint8(slot); packet.rpos(0);
        p->GetSession()->HandleAutostoreLootItemOpcode(packet);
    }
    if (!lease.Current(AiMmoInstanceExit::Now(), p->soulChatAuthority.Generation(), p->GetMapId(), p->GetPhaseMask()) || !lease.Finish())
    { Stop(ai, "native_inventory_acquisition_not_observed"); return false; }
    p->GetSession()->DoLootRelease(node->GetGUID());
    ai->GetAiObjectContext()->GetValue<LootObject>("loot target")->Set(LootObject());
    return true;
}
}
