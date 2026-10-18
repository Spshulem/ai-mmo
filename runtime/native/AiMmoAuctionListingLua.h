#pragma once
#include "AiMmoAuctionListing.h"
#include "Playerbots.h"

namespace LuaPlayer
{
inline int ReadSoulAuctionListingWitness(lua_State* L,Player* p)
{
    auto item=ALE::CHECKVAL<uint32>(L,2);
    auto* ai=p?GET_PLAYERBOT_AI(p):nullptr;
    if(!item||!ai||ai->IsRealPlayer()||ai->HasRealPlayerMaster()||!p->IsInWorld()||
        !p->GetSession()||!p->GetSession()->IsBot()||!AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter()))
    {lua_pushnil(L);return 1;}
    auto r=p->soulAuctionListing.Read(item,p->GetGUID().GetCounter(),p->soulChatAuthority.Generation(),
        AiMmoAuctionCollection::Boot(),AiMmoContinuousDuel::Now());
    if(!r){lua_pushnil(L);return 1;}
    lua_newtable(L);
    auto number=[L](char const* key,uint64 value){lua_pushnumber(L,value);lua_setfield(L,-2,key);};
    lua_pushstring(L,"native-auction-listing-v1");lua_setfield(L,-2,"format");
    lua_pushstring(L,"native_auction_sell_item");lua_setfield(L,-2,"evidence_source");
    lua_pushstring(L,r->boot.c_str());lua_setfield(L,-2,"boot_id");
    number("character_guid",r->body);number("native_generation",r->generation);number("observed_at_ms",r->observed);
    number("auction_id",r->auction);number("item_guid",r->itemGuid);number("item_id",r->item);number("quantity",r->count);
    number("bid_copper",r->bid);number("buyout_copper",r->buyout);number("deposit_copper",r->deposit);
    number("wallet_before_copper",r->moneyBefore);number("wallet_after_copper",r->moneyAfter);
    lua_pushboolean(L,false);lua_setfield(L,-2,"durability_verified");return 1;
}
}
