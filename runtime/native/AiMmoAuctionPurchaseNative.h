#pragma once
#include "AiMmoAuctionCollectNative.h"
#include "AiMmoAuctionPurchase.h"
#include "AuctionHouseMgr.h"
#include "CharacterCache.h"
#include "SpellMgr.h"

namespace AiMmoAuctionPurchase
{
inline bool Enabled()
{auto value=std::getenv("AI_MMO_SOUL_AUCTION_PURCHASE_ENABLED");return value&&std::string(value)=="1";}

// An observed recipe deficit is an opportunity, never a desired inventory
// target, permission to purchase, travel instruction or promise to craft.
inline std::optional<Receipt> Observe(Player* p,Creature* npc,uint32 auction)
{
    auto* ai=p?GET_PLAYERBOT_AI(p):nullptr;
    if(!Enabled()||!auction||!AiMmoAuctionTravel::Safe(ai)||ai->auctionTravel.Active()||
        !AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter())||p->soulGathering.Active()||
        p->GetLootGUID()||p->isMoving()||!npc||!npc->IsInWorld()||
        p->GetNPCIfCanInteractWith(npc->GetGUID(),UNIT_NPC_FLAG_AUCTIONEER)!=npc||
        !p->HasSkill(129))return {};
    uint32 recipeSpell=p->HasSpell(3275)?3275:(p->HasSpell(3276)?3276:0);
    uint32 outputItem=recipeSpell==3275?1251:(recipeSpell==3276?2581:0);
    if(!recipeSpell)return {};
    auto const* spell=sSpellMgr->GetSpellInfo(recipeSpell);
    auto const* output=sObjectMgr->GetItemTemplate(outputItem);
    if(!spell||!output||p->CanUseItem(output)!=EQUIP_ERR_OK)return {};
    uint32 required=0,outputs=0;
    for(std::size_t i=0;i<spell->Reagent.size();++i)
    {
        if(spell->Reagent[i]<=0)continue;
        if(spell->Reagent[i]!=2589||!spell->ReagentCount[i]||spell->ReagentCount[i]>20)return {};
        required+=spell->ReagentCount[i];
    }
    for(auto const& effect:spell->GetEffects())
        if(effect.Effect==SPELL_EFFECT_CREATE_ITEM)
        {if(effect.ItemType!=outputItem)return {}; ++outputs;}
    auto* house=sAuctionMgr->GetAuctionsMap(npc->GetFaction());
    auto* lot=house?house->GetAuction(auction):nullptr;
    auto* item=lot?sAuctionMgr->GetAItem(lot->item_guid):nullptr;
    uint32 carried=p->GetItemCount(2589,false),outputCarried=p->GetItemCount(outputItem,false);
    uint32 expectedRequired=recipeSpell==3275?1u:2u;
    if(outputs!=1||required!=expectedRequired||carried||outputCarried||!lot||!item||
        lot->item_template!=2589||lot->itemCount<required-carried||lot->itemCount>20||
        item->GetEntry()!=2589||item->GetCount()!=lot->itemCount||item->GetOwnerGUID()!=lot->owner||
        !lot->owner||lot->owner==p->GetGUID()||!AiMmoContinuousDuel::Selected(lot->owner.GetCounter())||lot->bidder||lot->bid||
        !lot->startbid||!lot->buyout||lot->startbid>lot->buyout||lot->buyout>10000||
        lot->expire_time<=GameTime::GetGameTime().count()+60||
        uint64(p->GetMoney())<uint64(lot->buyout)+1000)return {};
    auto sellerAccount=sCharacterCache->GetCharacterAccountIdByGuid(lot->owner);
    if(!sellerAccount||sellerAccount==p->GetSession()->GetAccountId())return {};
    ItemPosCountVec destinations;
    if(p->CanStoreNewItem(NULL_BAG,NULL_SLOT,destinations,2589,lot->itemCount)!=EQUIP_ERR_OK)return {};
    Receipt r;r.boot=AiMmoAuctionCollection::Boot();r.body=p->GetGUID().GetCounter();
    if(!AiMmoSoulAuthority::ValidId(r.boot))return {};
    r.generation=p->soulChatAuthority.Generation();r.observed=AiMmoContinuousDuel::Now();
    r.seller=lot->owner.GetCounter();r.auction=lot->Id;r.itemGuid=lot->item_guid.GetCounter();
    r.quantity=lot->itemCount;r.price=lot->buyout;r.walletBefore=p->GetMoney();
    r.required=required;r.carried=carried;r.outputCarried=outputCarried;
    r.recipeSpell=recipeSpell;r.outputItem=outputItem;
    r.auctioneer=std::to_string(npc->GetGUID().GetRawValue());
    r.snapshot=r.boot+":"+std::to_string(r.generation)+":"+std::to_string(r.body)+":"+
        std::to_string(p->GetMapId())+":"+std::to_string(p->GetInstanceId())+":"+
        std::to_string(p->GetPhaseMask())+":"+r.auctioneer+":"+std::to_string(npc->GetPhaseMask());
    for(auto n:{r.seller,r.auction,r.itemGuid,r.quantity,r.price,r.walletBefore,r.required,r.carried,r.outputCarried,r.recipeSpell,r.outputItem})
        r.snapshot+=":"+std::to_string(n);
    r.snapshot+=":"+std::to_string(lot->expire_time)+":"+std::to_string(lot->startbid)+":"+
        std::to_string(p->GetSkillValue(129))+":"+std::to_string(sellerAccount)+":"+
        std::to_string(p->GetSession()->GetAccountId());
    return r;
}
inline bool Consume(uint32 auction,std::string const& id,std::string const& snapshot)
{
    // Per-auction, not per-decision or boot: uncertainty never rearms a buyout.
    char const* parent="/azerothcore/env/dist/logs";
    auto path=std::string(parent)+"/ai-mmo-auction-purchase-"+std::to_string(auction)+".once";
    int fd=open(path.c_str(),O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW,0600);
    if(fd<0)return false;
    auto record=id+"\n"+snapshot+"\n";
    bool ok=write(fd,record.data(),record.size())==static_cast<ssize_t>(record.size());
    if(fsync(fd)!=0)ok=false;
    if(close(fd)!=0)ok=false;
    int dir=open(parent,O_RDONLY|O_DIRECTORY);
    if(dir<0)return false;
    if(fsync(dir)!=0)ok=false;
    if(close(dir)!=0)ok=false;
    return ok;
}
inline bool Submit(Player* p,Creature* npc,uint32 auction,std::string const& id,
    std::string const& snapshot,uint64 deadline)
{
    auto r=Observe(p,npc,auction);
    if(!r||!AiMmoSoulAuthority::ValidId(id)||r->snapshot!=snapshot||deadline<=r->observed||
        deadline-r->observed>60000||!Consume(auction,id,snapshot))return false;
    // All core interaction, bid, account, wallet and transaction gates remain.
    // Never retain or dereference AuctionEntry across this synchronous handler:
    // a successful buyout removes and frees it.
    auto* house=sAuctionMgr->GetAuctionsMap(npc->GetFaction());
    WorldPacket packet(CMSG_AUCTION_PLACE_BID);
    packet<<npc->GetGUID()<<auction<<r->price;packet.rpos(0);
    p->GetSession()->HandleAuctionPlaceBid(packet);
    r->decision=id;r->walletAfter=p->GetMoney();r->observed=AiMmoContinuousDuel::Now();
    if(house&&!house->GetAuction(auction)&&r->boot==AiMmoAuctionCollection::Boot()&&
        r->generation==p->soulChatAuthority.Generation()&&r->observed<deadline)
        p->soulAuctionPurchase.Record(*r);
    // Submitted is not success. Persistence, exact delivered mail, usable
    // inventory and seller settlement are separate evidence stages.
    return true;
}
}
