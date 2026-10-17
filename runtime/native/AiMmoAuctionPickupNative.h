#pragma once
#include "AiMmoAuctionPurchaseNative.h"
#include "AiMmoAuctionPickup.h"

namespace AiMmoAuctionPickup
{
struct Quote {Receipt receipt;uint16 position=0;};
inline bool Enabled()
{auto value=std::getenv("AI_MMO_SOUL_AUCTION_PICKUP_ENABLED");return value&&std::string(value)=="1";}
inline std::optional<Quote> Observe(Player* p,GameObject* box,uint32 auction)
{
    auto* ai=p?GET_PLAYERBOT_AI(p):nullptr;
    if(!Enabled()||!auction||!AiMmoAuctionTravel::Safe(ai)||ai->auctionTravel.Active()||
        !AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter())||p->soulGathering.Active()||
        p->GetLootGUID()||p->isMoving()||!box||!box->IsInWorld()||
        p->GetGameObjectIfCanInteractWith(box->GetGUID(),GAMEOBJECT_TYPE_MAILBOX)!=box||
        !p->GetSession()->CanOpenMailBox(box->GetGUID())||p->GetMails().size()>128)return {};
    auto boot=AiMmoAuctionCollection::Boot();
    if(!AiMmoSoulAuthority::ValidId(boot))return {};
    std::optional<Quote> result;
    for(auto const* mail:p->GetMails())
    {
        if(!mail||mail->messageType!=MAIL_AUCTION||mail->state==MAIL_STATE_DELETED||
            mail->receiver!=p->GetGUID().GetCounter()||mail->COD||mail->money||mail->items.size()!=1||
            mail->deliver_time>GameTime::GetGameTime().count()||mail->expire_time<=GameTime::GetGameTime().count())continue;
        auto parsed=Parse(mail->subject,mail->body);
        if(!parsed||parsed->auction!=auction)continue;
        if(result||parsed->seller==p->GetGUID().GetCounter()||!AiMmoContinuousDuel::Selected(parsed->seller))return {};
        auto* item=p->GetMItem(mail->items[0].item_guid);
        if(!item||item->GetGUID().GetCounter()!=mail->items[0].item_guid||item->GetEntry()!=2589||
            item->GetOwnerGUID()!=p->GetGUID()||item->GetCount()!=parsed->quantity)return {};
        ItemPosCountVec destinations;
        // The first bounded pilot preserves the exact item GUID. Stack merges
        // and splits are not yet supported; never invent custody for them.
        if(p->CanStoreItem(NULL_BAG,NULL_SLOT,destinations,item,false)!=EQUIP_ERR_OK||destinations.size()!=1||
            destinations[0].count!=parsed->quantity||p->GetItemByPos(destinations[0].pos))return {};
        auto bag=uint8(destinations[0].pos>>8),slot=uint8(destinations[0].pos);
        uint32 bagGuid=0;
        if(bag==INVENTORY_SLOT_BAG_0)
        {if(slot<INVENTORY_SLOT_ITEM_START||slot>=INVENTORY_SLOT_ITEM_END)return {};}
        else
        {
            auto* container=p->GetItemByPos(INVENTORY_SLOT_BAG_0,bag);
            if(bag<INVENTORY_SLOT_BAG_START||bag>=INVENTORY_SLOT_BAG_END||!container||!container->IsBag())return {};
            bagGuid=container->GetGUID().GetCounter();
        }
        auto& r=*parsed;r.boot=boot;r.body=p->GetGUID().GetCounter();r.generation=p->soulChatAuthority.Generation();
        r.mail=mail->messageID;r.itemGuid=item->GetGUID().GetCounter();r.wallet=p->GetMoney();
        r.carriedBefore=p->GetItemCount(2589,false);r.bagGuid=bagGuid;r.slot=slot;
        if(uint64(r.carriedBefore)+r.quantity>0xffffffffULL)return {};
        r.observed=AiMmoContinuousDuel::Now();r.mailbox=std::to_string(box->GetGUID().GetRawValue());
        r.snapshot=boot+":"+std::to_string(r.generation)+":"+std::to_string(r.body)+":"+
            std::to_string(p->GetMapId())+":"+std::to_string(p->GetInstanceId())+":"+
            std::to_string(p->GetPhaseMask())+":"+r.mailbox+":"+std::to_string(box->GetPhaseMask());
        for(auto n:{r.seller,r.mail,r.auction,r.itemGuid,r.quantity,r.price,r.wallet,r.carriedBefore,r.bagGuid,r.slot})
            r.snapshot+=":"+std::to_string(n);
        result=Quote{r,destinations[0].pos};
    }
    return result;
}
inline bool Consume(uint32 mail,std::string const& id,std::string const& snapshot)
{
    char const* parent="/azerothcore/env/dist/logs";
    auto path=std::string(parent)+"/ai-mmo-auction-pickup-"+std::to_string(mail)+".once";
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
inline bool Submit(Player* p,GameObject* box,uint32 auction,std::string const& id,
    std::string const& snapshot,uint64 deadline)
{
    auto q=Observe(p,box,auction);
    if(!q||!AiMmoSoulAuthority::ValidId(id)||q->receipt.snapshot!=snapshot||deadline<=q->receipt.observed||
        deadline-q->receipt.observed>60000||!Consume(q->receipt.mail,id,snapshot))return false;
    auto r=q->receipt;
    WorldPacket packet(CMSG_MAIL_TAKE_ITEM);packet<<box->GetGUID()<<r.mail<<r.itemGuid;packet.rpos(0);
    p->GetSession()->HandleMailTakeItem(packet);
    // Re-resolve after the handler: a core item-store operation may delete a
    // merged item. Never dereference the pre-dispatch mail item here.
    auto* item=p->GetItemByPos(q->position);auto* mail=p->GetMail(r.mail);
    r.decision=id;r.observed=AiMmoContinuousDuel::Now();r.carriedAfter=p->GetItemCount(2589,false);
    if(item&&mail&&mail->items.empty()&&!p->GetMItem(r.itemGuid)&&item->GetGUID().GetCounter()==r.itemGuid&&
        item->GetOwnerGUID()==p->GetGUID()&&item->GetEntry()==2589&&item->GetCount()==r.quantity&&
        p->GetMoney()==r.wallet&&r.boot==AiMmoAuctionCollection::Boot()&&
        r.generation==p->soulChatAuthority.Generation()&&r.observed<deadline)
        p->soulAuctionPickup.Record(r);
    return true; // Dispatch only. Exact persisted custody is a separate check.
}
}
