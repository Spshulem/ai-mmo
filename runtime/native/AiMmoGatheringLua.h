#pragma once
#include "AiMmoGatheringNative.h"
#include "AiMmoSoulAuthority.h"
#include <cmath>
#include <sys/stat.h>

namespace LuaPlayer
{
inline int ExecuteSoulGathering(lua_State* L, Player* p)
{
    auto id = ALE::CHECKVAL<std::string>(L, 2);
    auto* node = ALE::CHECKOBJ<GameObject>(L, 3);
    auto generation = ALE::CHECKVAL<uint64>(L, 4);
    auto expiry = ALE::CHECKVAL<double>(L, 5);
    auto map = ALE::CHECKVAL<uint32>(L, 6), actorPhase = ALE::CHECKVAL<uint32>(L, 7);
    auto spawn = ALE::CHECKVAL<uint32>(L, 8), entry = ALE::CHECKVAL<uint32>(L, 9);
    auto skill = ALE::CHECKVAL<uint32>(L, 10), spell = ALE::CHECKVAL<uint32>(L, 11);
    auto nodePhase = ALE::CHECKVAL<uint32>(L, 12);
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    auto now = AiMmoGathering::Now();
    if (!AiMmoGathering::Enabled() || !AiMmoGathering::Safe(ai) || !AiMmoGathering::LoadReady() ||
        !AiMmoSoulAuthority::ValidId(id) || !std::isfinite(expiry) || std::floor(expiry) != expiry ||
        expiry <= now || expiry - now > 120000 || !AiMmoGathering::Resource(p, node, true) ||
        p->soulChatAuthority.Generation() != generation || p->GetMapId() != map || p->GetPhaseMask() != actorPhase ||
        node->GetSpawnId() != spawn || node->GetEntry() != entry || node->GetPhaseMask() != nodePhase ||
        p->IsNonMeleeSpellCast(false) || p->GetLootGUID() || p->soulGathering.Active())
    { ALE::Push(L, false); return 1; }
    auto req = AiMmoGatheringObservation::ResourceRequirement(sLockStore.LookupEntry(node->GetGOInfo()->GetLockId()),
        LOCK_KEY_SKILL, SKILL_HERBALISM, SKILL_MINING, [](unsigned type) { return SkillByLockType(LockType(type)); });
    if (!req || req->skill != skill || spell != (skill == SKILL_HERBALISM ? 2366u : 2575u) ||
        mkdir(("/azerothcore/env/dist/logs/ai-mmo-gathering-" + id + ".once").c_str(), 0700) != 0)
    { ALE::Push(L, false); return 1; }
    // Persistent consumption precedes admission. A restart or lost callback
    // cannot replay an uncertain attempt. Lua presents a claimed soul plan;
    // the motor owns all movement, normal casting and inventory handling.
    bool accepted = p->soulGathering.Admit({id, node->GetGUID().GetRawValue(), generation,
        static_cast<uint64>(expiry), spawn, entry, map, actorPhase, skill, spell}, now, true);
    if (accepted)
    { p->StopMoving(); p->GetMotionMaster()->Clear(); ai->SetNextCheckDelay(0); }
    ALE::Push(L, accepted); return 1;
}
inline int ReadSoulGatheringReceipt(lua_State* L, Player* p)
{
    auto id = ALE::CHECKVAL<std::string>(L, 2);
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    if (!ai || ai->IsRealPlayer() || !p->IsInWorld() || !p->GetSession() || !p->GetSession()->IsBot() ||
        p->soulGathering.request.id != id || p->soulGathering.request.generation != p->soulChatAuthority.Generation())
    { lua_pushnil(L); return 1; }
    auto const& ledger = p->soulGathering; auto const& r = ledger.request;
    lua_newtable(L);
    auto number = [&](char const* key, double value) { lua_pushnumber(L, value); lua_setfield(L, -2, key); };
    auto string = [&](char const* key, std::string const& value) { lua_pushstring(L, value.c_str()); lua_setfield(L, -2, key); };
    string("lease_id", r.id); string("phase", ledger.phase); string("reason", ledger.reason);
    number("node_guid", ObjectGuid(r.node).GetCounter()); number("spawn_id", r.spawn); number("entry", r.entry);
    number("map_id", r.map); number("actor_phase_mask", r.phase); number("native_generation", r.generation);
    number("expires_at_ms", r.expires); string("evidence_source", "native_resource_inventory_acquisition");
    lua_newtable(L);
    unsigned index = 1;
    for (auto const& item : ledger.acquired)
    {
        lua_newtable(L); number("item_id", item.item); number("quantity", item.count);
        string("item_guid", std::to_string(item.itemGuid)); number("acquired_at_ms", item.at);
        auto* owned = p->GetItemByGuid(ObjectGuid(item.itemGuid));
        lua_pushboolean(L, owned && owned->GetEntry() == item.item && owned->GetCount() >= item.count &&
            Player::IsInventoryPos(owned->GetBagSlot(), owned->GetSlot())); lua_setfield(L, -2, "in_inventory");
        lua_rawseti(L, -2, index++);
    }
    lua_setfield(L, -2, "acquired"); return 1;
}
inline int RevokeSoulGathering(lua_State* L, Player* p)
{
    auto id = ALE::CHECKVAL<std::string>(L, 2);
    auto generation = ALE::CHECKVAL<uint64>(L, 3);
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    bool exact = ai && p->soulGathering.request.id == id && p->soulGathering.Active() &&
        generation == p->soulChatAuthority.Generation() && generation == p->soulGathering.request.generation;
    if (exact) AiMmoGathering::Stop(ai, "soul_plan_revoked");
    ALE::Push(L, exact); return 1;
}
}
