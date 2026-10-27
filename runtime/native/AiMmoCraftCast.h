#ifndef AI_MMO_CRAFT_CAST_H
#define AI_MMO_CRAFT_CAST_H

#include "Spell.h"
#include <cstdlib>
#include <new>
#include <string>

namespace LuaPlayer
{
    // Defined by the recipe observation patch, before this header is included.
    int ReadCraftRecipe(lua_State* L, Player* player);

    struct CraftCompletionHandle
    {
        std::shared_ptr<AiMmoSpellCompletion const> completion;
    };

    int DestroyCraftCompletion(lua_State* L)
    {
        auto* handle = static_cast<CraftCompletionHandle*>(lua_touserdata(L, 1));
        handle->~CraftCompletionHandle();
        return 0;
    }

    int ReadCraftCompletion(lua_State* L)
    {
        auto* handle = static_cast<CraftCompletionHandle*>(lua_touserdata(L, lua_upvalueindex(1)));
        auto state = handle->completion->Read();
        lua_pushstring(L, state == AiMmoSpellCompletion::State::Pending ? "pending" :
            state == AiMmoSpellCompletion::State::Succeeded ? "succeeded" : "failed");
        return 1;
    }

    int StartCraftRecipe(lua_State* L, Player* player)
    {
        uint32 spellId = ALE::CHECKVAL<uint32>(L, 2);
        std::string trial = ALE::CHECKVAL<std::string>(L, 3);
        char const* configured = std::getenv("LIVING_WORLD_PRODUCTION_TRIAL_ID");
        char const* enabled = std::getenv("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED");
        auto reject = [&]() { lua_pushnil(L); return 1; };
        if (!configured || trial.size() != 36 || trial != configured || !enabled || std::string(enabled) != "1" ||
            !player->IsInWorld() || !player->IsAlive() || player->IsInCombat() || player->isMoving() ||
            player->IsInFlight() || player->GetGroup() || player->GetTradeData() ||
            player->IsNonMeleeSpellCast(false)) return reject();
        ReadCraftRecipe(L, player);
        bool eligible = lua_istable(L, -1);
        lua_pop(L, 1);
        auto const* info = sSpellMgr->GetSpellInfo(spellId);
        if (!eligible || !info) return reject();

        // Allocate the Lua-owned reader before preparing a possibly instant cast.
        auto* memory = lua_newuserdata(L, sizeof(CraftCompletionHandle));
        auto* handle = new (memory) CraftCompletionHandle{};
        if (luaL_newmetatable(L, "AI_MMO.CraftCompletion.v1"))
        {
            lua_pushcfunction(L, DestroyCraftCompletion); lua_setfield(L, -2, "__gc");
            lua_pushstring(L, "protected"); lua_setfield(L, -2, "__metatable");
        }
        lua_setmetatable(L, -2);
        auto* spell = new Spell(player, info, TRIGGERED_NONE);
        handle->completion = spell->ObserveAiMmoCompletion();
        SpellCastTargets targets;
        targets.SetUnitTarget(player);
        // Core owns the spell after prepare, including failed/instant casts.
        // Never dereference it afterward or interpret preparation as success.
        spell->prepare(&targets);
        lua_pushcclosure(L, ReadCraftCompletion, 1);
        return 1;
    }
}

#endif
