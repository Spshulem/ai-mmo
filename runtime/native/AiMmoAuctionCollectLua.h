#pragma once
#include "AiMmoAuctionCollectNative.h"
namespace LuaPlayer
{
inline int ReadSoulAuctionCollectionOffer(lua_State* L,Player* p)
{
    auto* box=ALE::CHECKOBJ<GameObject>(L,2);auto auction=ALE::CHECKVAL<uint32>(L,3);
    auto q=AiMmoAuctionCollect::Observe(p,box,auction);
    if(!q){lua_pushnil(L);return 1;}
    auto const& r=q->sale;lua_newtable(L);
    auto n=[L](char const* key,uint64 value){lua_pushnumber(L,value);lua_setfield(L,-2,key);};
    auto s=[L](char const* key,std::string const& value){lua_pushstring(L,value.c_str());lua_setfield(L,-2,key);};
    s("source","native_auction_mail");s("boot_id",r.boot);s("native_snapshot",q->snapshot);s("mailbox_guid",q->mailbox);
    n("character_guid",r.body);n("native_generation",r.generation);n("observed_at_ms",q->now);
    n("mail_id",r.mail);n("auction_id",r.auction);n("item_id",r.item);n("quantity",r.count);
    n("buyer_character_guid",r.buyer);n("sale_copper",r.bid);n("buyout_copper",r.buyout);
    n("deposit_returned_copper",r.deposit);n("fee_copper",r.fee);n("collect_copper",r.amount);n("wallet_copper",r.moneyBefore);
    return 1;
}
inline int SubmitSoulAuctionCollection(lua_State* L,Player* p)
{
    auto id=ALE::CHECKVAL<std::string>(L,2);auto* box=ALE::CHECKOBJ<GameObject>(L,3);
    auto auction=ALE::CHECKVAL<uint32>(L,4);auto snapshot=ALE::CHECKVAL<std::string>(L,5);
    auto deadline=ALE::CHECKVAL<uint64>(L,6);
    ALE::Push(L,AiMmoAuctionCollect::Submit(p,box,auction,id,snapshot,deadline));return 1;
}
}
