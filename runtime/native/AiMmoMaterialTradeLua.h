#ifndef AI_MMO_MATERIAL_TRADE_LUA_H
#define AI_MMO_MATERIAL_TRADE_LUA_H

#include "AiMmoMaterialTrade.h"
#include <new>

namespace LuaPlayer
{
struct MaterialTradeHandle { AiMmoMaterialTrade::Result result; };
inline int DestroyMaterialTrade(lua_State* L)
{
    auto* handle = static_cast<MaterialTradeHandle*>(lua_touserdata(L, 1));
    handle->~MaterialTradeHandle();
    return 0;
}
inline int ReadMaterialTrade(lua_State* L)
{
    auto const& result = static_cast<MaterialTradeHandle*>(lua_touserdata(L, lua_upvalueindex(1)))->result;
    lua_newtable(L);
    lua_pushboolean(L, result.attempted); lua_setfield(L, -2, "attempted");
    char const* state = "unconfirmed";
    if (result.completion)
    {
        auto observed = result.completion->Read();
        state = observed == AiMmoTradeCompletion::State::Committed ? "committed" :
            observed == AiMmoTradeCompletion::State::Failed ? "failed" : "pending";
    }
    lua_pushstring(L, state); lua_setfield(L, -2, "persistence");
    auto balance = [&](char const* name, uint32 before, uint32 after) {
        lua_newtable(L);
        lua_pushnumber(L, before); lua_setfield(L, -2, "before");
        lua_pushnumber(L, after); lua_setfield(L, -2, "after");
        lua_setfield(L, -2, name);
    };
    balance("supplier_inventory", result.before.supplierItems, result.after.supplierItems);
    balance("recipient_inventory", result.before.recipientItems, result.after.recipientItems);
    balance("supplier_money", result.before.supplierGold, result.after.supplierGold);
    balance("recipient_money", result.before.recipientGold, result.after.recipientGold);
    return 1;
}
// Internal trial primitive, invoked only after independently recorded bilateral
// consent and durable sidecar dispatch. It never returns an earned/success claim.
inline int StartMaterialTrade(lua_State* L, Player* supplier)
{
    Player* recipient = ALE::CHECKOBJ<Player>(L, 2);
    Item* item = ALE::CHECKOBJ<Item>(L, 3);
    uint32 count = ALE::CHECKVAL<uint32>(L, 4);
    uint32 price = ALE::CHECKVAL<uint32>(L, 5);
    uint32 supplierReserve = ALE::CHECKVAL<uint32>(L, 6);
    uint32 recipientGoldReserve = ALE::CHECKVAL<uint32>(L, 7);
    std::string trial = ALE::CHECKVAL<std::string>(L, 8);
    if (!recipient || !item) { lua_pushnil(L); return 1; }
    AiMmoMaterialTrade::Terms terms{trial, item->GetGUID(), item->GetEntry(), count, price, supplierReserve, recipientGoldReserve};
    // Allocate the retained observation before any potentially irreversible call.
    auto* memory = lua_newuserdata(L, sizeof(MaterialTradeHandle));
    auto* handle = new (memory) MaterialTradeHandle{};
    if (luaL_newmetatable(L, "AI_MMO.MaterialTrade.v1"))
    {
        lua_pushcfunction(L, DestroyMaterialTrade); lua_setfield(L, -2, "__gc");
        lua_pushstring(L, "protected"); lua_setfield(L, -2, "__metatable");
    }
    lua_setmetatable(L, -2);
    handle->result = AiMmoMaterialTrade::Execute(supplier, recipient, terms);
    lua_pushcclosure(L, ReadMaterialTrade, 1);
    return 1;
}
}
#endif
