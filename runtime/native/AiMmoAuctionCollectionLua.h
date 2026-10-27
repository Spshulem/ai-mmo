#pragma once
#include "AiMmoAuctionCollection.h"
#include "Playerbots.h"

namespace LuaPlayer
{
inline int ReadSoulAuctionCollectionWitness(lua_State* L,Player* p)
{
    auto auction=ALE::CHECKVAL<uint32>(L,2);
    auto* ai=p?GET_PLAYERBOT_AI(p):nullptr;
    if(!auction||!ai||ai->IsRealPlayer()||ai->HasRealPlayerMaster()||!p->IsInWorld()||
        !p->GetSession()||!p->GetSession()->IsBot()||!AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter()))
    {lua_pushnil(L);return 1;}
    auto r=p->soulAuctionCollection.Read(auction,p->GetGUID().GetCounter(),p->soulChatAuthority.Generation(),
        AiMmoAuctionCollection::Boot(),AiMmoContinuousDuel::Now());
    if(!r){lua_pushnil(L);return 1;}
    lua_newtable(L);
    auto number=[L](char const* key,uint64 value){lua_pushnumber(L,value);lua_setfield(L,-2,key);};
    lua_pushstring(L,"native-auction-collection-v1");lua_setfield(L,-2,"format");
    lua_pushstring(L,"native_mail_take_money");lua_setfield(L,-2,"evidence_source");
    lua_pushstring(L,r->boot.c_str());lua_setfield(L,-2,"boot_id");
    number("character_guid",r->body);number("native_generation",r->generation);number("observed_at_ms",r->observed);
    number("mail_id",r->mail);number("auction_id",r->auction);number("item_id",r->item);number("quantity",r->count);
    number("buyer_character_guid",r->buyer);number("sale_copper",r->bid);number("buyout_copper",r->buyout);
    number("deposit_returned_copper",r->deposit);number("fee_copper",r->fee);number("collected_copper",r->amount);
    number("wallet_before_copper",r->moneyBefore);number("wallet_after_copper",r->moneyAfter);
    if(!r->collectionDecision.empty())
    {
        lua_pushstring(L,r->collectionDecision.c_str());lua_setfield(L,-2,"collection_decision_id");
        lua_pushstring(L,r->collectionSnapshot.c_str());lua_setfield(L,-2,"collection_snapshot");
    }
    // DB commit acknowledgement, buyer motivation and collection consent are
    // separate evidence. Never promote this in-memory observation by itself.
    lua_pushboolean(L,false);lua_setfield(L,-2,"durability_verified");return 1;
}
}
