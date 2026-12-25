#pragma once
#include "AiMmoAuctionPickupNative.h"
#include <cmath>
namespace LuaPlayer
{
inline void PushAuctionPickup(lua_State* L,AiMmoAuctionPickup::Receipt const& r,bool witness)
{
    lua_newtable(L);
    auto n=[L](char const* key,uint64 value){lua_pushnumber(L,value);lua_setfield(L,-2,key);};
    auto s=[L](char const* key,std::string const& value){lua_pushstring(L,value.c_str());lua_setfield(L,-2,key);};
    s("source","native_auction_item_mail");s("boot_id",r.boot);s("native_snapshot",r.snapshot);s("mailbox_guid",r.mailbox);
    n("character_guid",r.body);n("native_generation",r.generation);n("observed_at_ms",r.observed);
    n("seller_character_guid",r.seller);n("mail_id",r.mail);n("auction_id",r.auction);n("item_guid",r.itemGuid);
    n("item_id",2589);n("quantity",r.quantity);n("buyout_copper",r.price);n("wallet_copper",r.wallet);
    n("carried_before",r.carriedBefore);n("bag_guid",r.bagGuid);n("slot",r.slot);
    if(witness){s("format","native-auction-pickup-v1");s("pickup_decision_id",r.decision);
        n("carried_after",r.carriedAfter);lua_pushboolean(L,false);lua_setfield(L,-2,"durability_verified");}
}
inline int ReadSoulAuctionPickupOffer(lua_State* L,Player* p)
{
    auto* box=ALE::CHECKOBJ<GameObject>(L,2);auto auction=ALE::CHECKVAL<uint32>(L,3);
    auto q=AiMmoAuctionPickup::Observe(p,box,auction);
    if(!q){lua_pushnil(L);return 1;}PushAuctionPickup(L,q->receipt,false);return 1;
}
inline int SubmitSoulAuctionPickup(lua_State* L,Player* p)
{
    auto id=ALE::CHECKVAL<std::string>(L,2);auto* box=ALE::CHECKOBJ<GameObject>(L,3);
    auto auction=ALE::CHECKVAL<uint32>(L,4);auto snapshot=ALE::CHECKVAL<std::string>(L,5);
    auto deadlineRaw=ALE::CHECKVAL<double>(L,6);
    if(!std::isfinite(deadlineRaw)||deadlineRaw<=0||deadlineRaw>9007199254740991.0||std::floor(deadlineRaw)!=deadlineRaw)
    {ALE::Push(L,false);return 1;}
    ALE::Push(L,AiMmoAuctionPickup::Submit(p,box,auction,id,snapshot,static_cast<uint64>(deadlineRaw)));return 1;
}
inline int ReadSoulAuctionPickupWitness(lua_State* L,Player* p)
{
    auto auction=ALE::CHECKVAL<uint32>(L,2);auto* ai=p?GET_PLAYERBOT_AI(p):nullptr;
    if(!AiMmoAuctionTravel::Safe(ai)||!AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter()))
    {lua_pushnil(L);return 1;}
    auto r=p->soulAuctionPickup.Read(auction,p->GetGUID().GetCounter(),p->soulChatAuthority.Generation(),
        AiMmoAuctionCollection::Boot(),AiMmoContinuousDuel::Now());
    if(!r){lua_pushnil(L);return 1;}PushAuctionPickup(L,*r,true);return 1;
}
}
