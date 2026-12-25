#pragma once
#include "AiMmoGatheringObservation.h"
#include "Playerbots.h"
#include "GameObject.h"
#include "Map.h"
#include "DBCStores.h"
#include "AiMmoGatheringNative.h"

namespace LuaPlayer
{
inline int ReadSoulGatheringObservation(lua_State* L, Player* p)
{
    auto* node = ALE::CHECKOBJ<GameObject>(L, 2);
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    auto const* info = node ? node->GetGOInfo() : nullptr;
    // Owner-thread live observation only. No spell, movement, loot, strategy,
    // inventory mutation, lease admission or model call occurs on this path.
    if (!ai || ai->IsRealPlayer() || ai->HasRealPlayerMaster() || !p->GetSession() ||
        !p->GetSession()->IsBot() || !p->IsInWorld() || !p->IsAlive() || p->IsInCombat() ||
        p->GetGroup() || p->InBattleground() || p->InBattlegroundQueue() || p->GetTradeData() ||
        p->IsInFlight() || p->IsBeingTeleported() || !p->GetMap() || p->GetMap()->IsDungeon() ||
        !node || !node->IsInWorld() || !node->isSpawned() || !info ||
        node->GetGoType() != GAMEOBJECT_TYPE_CHEST || !info->GetLootId() ||
        node->GetMap() != p->GetMap() || !p->InSamePhase(node) || p->GetDistance(node) > 80.0f ||
        !p->IsWithinLOSInMap(node) || node->GetGoState() != GO_STATE_READY ||
        node->HasFlag(GAMEOBJECT_FLAGS, GO_FLAG_INTERACT_COND | GO_FLAG_NOT_SELECTABLE))
    { lua_pushnil(L); return 1; }
    auto requirement = AiMmoGatheringObservation::ResourceRequirement(
        sLockStore.LookupEntry(info->GetLockId()), LOCK_KEY_SKILL, SKILL_HERBALISM, SKILL_MINING,
        [](unsigned type) { return SkillByLockType(LockType(type)); });
    if (!requirement || !p->GetSkillValue(requirement->skill) ||
        p->GetSkillValue(requirement->skill) < requirement->value)
    { lua_pushnil(L); return 1; }
    unsigned const spell = requirement->skill == SKILL_HERBALISM ? 2366 : 2575;
    if (!p->HasSpell(spell)) { lua_pushnil(L); return 1; }
    lua_newtable(L);
    lua_pushnumber(L, node->GetGUID().GetCounter()); lua_setfield(L, -2, "node_guid");
    lua_pushnumber(L, node->GetSpawnId()); lua_setfield(L, -2, "spawn_id");
    lua_pushnumber(L, node->GetEntry()); lua_setfield(L, -2, "entry");
    lua_pushnumber(L, p->GetMapId()); lua_setfield(L, -2, "map_id");
    lua_pushnumber(L, node->GetPhaseMask()); lua_setfield(L, -2, "phase_mask");
    lua_pushnumber(L, p->GetPhaseMask()); lua_setfield(L, -2, "actor_phase_mask");
    lua_pushnumber(L, p->soulChatAuthority.Generation()); lua_setfield(L, -2, "native_generation");
    lua_pushnumber(L, requirement->skill); lua_setfield(L, -2, "skill_id");
    lua_pushnumber(L, requirement->value); lua_setfield(L, -2, "required_skill");
    lua_pushnumber(L, p->GetSkillValue(requirement->skill)); lua_setfield(L, -2, "skill_value");
    lua_pushnumber(L, spell); lua_setfield(L, -2, "spell_id");
    lua_pushnumber(L, p->GetDistance(node)); lua_setfield(L, -2, "distance_yards");
    lua_pushboolean(L, AiMmoGathering::Enabled() && AiMmoGathering::Safe(ai) && AiMmoGathering::LoadReady() &&
        !p->soulGathering.Active() && !p->IsNonMeleeSpellCast(false) && !p->GetLootGUID());
    lua_setfield(L, -2, "execution_available");
    lua_pushboolean(L, false); lua_setfield(L, -2, "inventory_capacity_verified");
    lua_pushstring(L, "native_gathering_node"); lua_setfield(L, -2, "evidence_source");
    return 1;
}
}
