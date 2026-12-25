#ifndef AI_MMO_MATERIAL_TRADE_LUA_H
#define AI_MMO_MATERIAL_TRADE_LUA_H

#include "AiMmoMaterialTrade.h"
#include "AiMmoMeetingPermit.h"
#include <chrono>
#include <cmath>
#include <new>
#include <sys/stat.h>

namespace LuaPlayer
{
// Install one dynamic transfer capability after the exact sidecar dispatch was
// durably authorized. This does not open a trade or mutate either inventory.
inline int InstallMaterialTradePermit(lua_State* L,Player* supplier)
{
    Player* recipient=ALE::CHECKOBJ<Player>(L,2);
    std::string operation=ALE::CHECKVAL<std::string>(L,3),commitment=ALE::CHECKVAL<std::string>(L,4);
    std::string meetingOperation=ALE::CHECKVAL<std::string>(L,5),meetingEvent=ALE::CHECKVAL<std::string>(L,6);
    uint32 spawn=ALE::CHECKVAL<uint32>(L,7),stack=ALE::CHECKVAL<uint32>(L,8),item=ALE::CHECKVAL<uint32>(L,9);
    uint32 count=ALE::CHECKVAL<uint32>(L,10),price=ALE::CHECKVAL<uint32>(L,11),supplierReserve=ALE::CHECKVAL<uint32>(L,12);
    uint32 recipientGoldReserve=ALE::CHECKVAL<uint32>(L,13);double expiryValue=ALE::CHECKVAL<double>(L,14);
    auto reject=[&](char const* reason){lua_pushnil(L);lua_pushstring(L,reason);return 2;};
    if(!std::isfinite(expiryValue)||expiryValue<=0||expiryValue>9007199254740991.0||std::floor(expiryValue)!=expiryValue)
        return reject("invalid_expiry");
    auto const now=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
    uint64 const expires=static_cast<uint64>(expiryValue);
    if(!AiMmoMaterialTrade::Configured("AI_MMO_DYNAMIC_MEETINGS_ENABLED","1")||
        !AiMmoMaterialTrade::Configured("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED","1"))return reject("gate_disabled");
    if(!AiMmoMaterialTrade::Ready(supplier)||!AiMmoMaterialTrade::Ready(recipient)||supplier==recipient||
        supplier->GetTeamId()!=recipient->GetTeamId()||!supplier->IsWithinDistInMap(recipient,5.0f,false))return reject("actor_ineligible");
    auto supplierBody=reinterpret_cast<uintptr_t>(supplier),recipientBody=reinterpret_cast<uintptr_t>(recipient);
    if(!AiMmoRendezvous::MeetingPermitRegistry().Allows(supplier->GetGUID().GetCounter(),supplierBody,meetingOperation,spawn,now,true)||
        !AiMmoRendezvous::MeetingPermitRegistry().Allows(recipient->GetGUID().GetCounter(),recipientBody,meetingOperation,spawn,now,true))
        return reject("meeting_permit_missing");
    AiMmoMaterialTrade::TradePermit permit{operation,commitment,meetingOperation,meetingEvent,
        supplier->GetGUID().GetCounter(),recipient->GetGUID().GetCounter(),spawn,stack,item,count,price,supplierReserve,
        recipientGoldReserve,supplierBody,recipientBody,expires};
    auto granted=AiMmoMaterialTrade::TradePermitRegistry().Grant(permit,now,[&](){
        return mkdir(("/azerothcore/env/dist/logs/ai-mmo-trade-permit-"+operation+".once").c_str(),0700)==0;
    });
    if(granted==AiMmoMaterialTrade::TradePermits::GrantResult::Rejected)return reject("permit_rejected");
    lua_newtable(L);lua_pushstring(L,operation.c_str());lua_setfield(L,-2,"operation_id");
    lua_pushstring(L,commitment.c_str());lua_setfield(L,-2,"commitment_id");
    lua_pushnumber(L,expires);lua_setfield(L,-2,"expires_ms");
    lua_pushboolean(L,granted==AiMmoMaterialTrade::TradePermits::GrantResult::Duplicate);lua_setfield(L,-2,"duplicate");
    lua_pushboolean(L,false);lua_setfield(L,-2,"command_authorized");return 1;
}
inline int PrepareMaterialTradeStack(lua_State* L, Player* supplier)
{
    Item* source=ALE::CHECKOBJ<Item>(L,2);
    uint32 count=ALE::CHECKVAL<uint32>(L,3),reserve=ALE::CHECKVAL<uint32>(L,4);
    std::string trial=ALE::CHECKVAL<std::string>(L,5);
    bool dynamicAuthorized=false;
    if(lua_gettop(L)>=7)
    {
        Player* recipient=ALE::CHECKOBJ<Player>(L,6);uint32 spawn=ALE::CHECKVAL<uint32>(L,7);
        auto const now=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
        auto supplierBody=reinterpret_cast<uintptr_t>(supplier),recipientBody=reinterpret_cast<uintptr_t>(recipient);
        dynamicAuthorized=recipient&&AiMmoMaterialTrade::Configured("AI_MMO_DYNAMIC_MEETINGS_ENABLED","1")&&
            AiMmoRendezvous::MeetingPermitRegistry().Allows(supplier->GetGUID().GetCounter(),supplierBody,trial,spawn,now,true)&&
            AiMmoRendezvous::MeetingPermitRegistry().Allows(recipient->GetGUID().GetCounter(),recipientBody,trial,spawn,now,true);
    }
    Item* item=AiMmoMaterialTrade::PrepareStack(supplier,source,count,reserve,trial,dynamicAuthorized);
    if (!item) { lua_pushnil(L);return 1; }
    lua_newtable(L);
    auto number=[&](char const* key,uint32 value){lua_pushnumber(L,value);lua_setfield(L,-2,key);};
    number("bag",item->GetBagSlot());number("slot",item->GetSlot());
    number("guid",item->GetGUID().GetCounter());number("count",item->GetCount());number("item_id",item->GetEntry());
    return 1;
}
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
