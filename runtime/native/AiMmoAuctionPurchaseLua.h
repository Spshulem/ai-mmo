#pragma once
#include "AiMmoAuctionPurchaseNative.h"
#include <cmath>
namespace LuaPlayer
{
inline void PushAuctionPurchase(lua_State* L,AiMmoAuctionPurchase::Receipt const& r,bool witness)
{
    lua_newtable(L);
    auto n=[L](char const* key,uint64 value){lua_pushnumber(L,value);lua_setfield(L,-2,key);};
    auto s=[L](char const* key,std::string const& value){lua_pushstring(L,value.c_str());lua_setfield(L,-2,key);};
    s("source","native_recipe_deficit_and_auction");s("boot_id",r.boot);s("native_snapshot",r.snapshot);
    s("auctioneer_guid",r.auctioneer);n("character_guid",r.body);n("native_generation",r.generation);
    n("observed_at_ms",r.observed);n("seller_character_guid",r.seller);n("auction_id",r.auction);
    n("item_guid",r.itemGuid);n("item_id",2589);n("quantity",r.quantity);n("buyout_copper",r.price);
    n("wallet_copper",r.walletBefore);n("reserve_copper",1000);n("recipe_spell_id",r.recipeSpell);n("output_item_id",r.outputItem);
    n("required_reagent_count",r.required);n("carried_reagent_count",r.carried);n("carried_output_count",r.outputCarried);
    n("deficit_count",r.required-r.carried);n("excess_quantity",r.quantity-(r.required-r.carried));
    if(witness){s("purchase_decision_id",r.decision);s("format","native-auction-purchase-v1");
        n("wallet_after_copper",r.walletAfter);lua_pushboolean(L,false);lua_setfield(L,-2,"durability_verified");}
}
inline int ReadSoulAuctionPurchaseOffer(lua_State* L,Player* p)
{
    auto* npc=ALE::CHECKOBJ<Creature>(L,2);auto auction=ALE::CHECKVAL<uint32>(L,3);
    auto r=AiMmoAuctionPurchase::Observe(p,npc,auction);
    if(!r){lua_pushnil(L);return 1;}PushAuctionPurchase(L,*r,false);return 1;
}
inline int SubmitSoulAuctionPurchase(lua_State* L,Player* p)
{
    auto id=ALE::CHECKVAL<std::string>(L,2);auto* npc=ALE::CHECKOBJ<Creature>(L,3);
    auto auction=ALE::CHECKVAL<uint32>(L,4);auto snapshot=ALE::CHECKVAL<std::string>(L,5);
    auto deadlineRaw=ALE::CHECKVAL<double>(L,6);
    if(!std::isfinite(deadlineRaw)||deadlineRaw<=0||deadlineRaw>9007199254740991.0||std::floor(deadlineRaw)!=deadlineRaw)
    {ALE::Push(L,false);return 1;}
    ALE::Push(L,AiMmoAuctionPurchase::Submit(p,npc,auction,id,snapshot,static_cast<uint64>(deadlineRaw)));return 1;
}
inline int ReadSoulAuctionPurchaseWitness(lua_State* L,Player* p)
{
    auto auction=ALE::CHECKVAL<uint32>(L,2);
    auto* ai=p?GET_PLAYERBOT_AI(p):nullptr;
    if(!AiMmoAuctionTravel::Safe(ai)||!AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter()))
    {lua_pushnil(L);return 1;}
    auto r=p->soulAuctionPurchase.Read(auction,p->GetGUID().GetCounter(),p->soulChatAuthority.Generation(),
        AiMmoAuctionCollection::Boot(),AiMmoContinuousDuel::Now());
    if(!r){lua_pushnil(L);return 1;}PushAuctionPurchase(L,*r,true);return 1;
}
}
