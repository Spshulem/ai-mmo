#pragma once
#include "AiMmoAuctionTravelNative.h"
#include "AiMmoAuctionCollection.h"
#include "Mail.h"
#include "GameTime.h"
#include <fcntl.h>
#include <unistd.h>

// One exact, freshly consented mail-money command. This never travels, selects
// stock, buys, grants funds, clears another task or retries an uncertain send.
namespace AiMmoAuctionCollect
{
struct Quote { AiMmoAuctionCollection::Receipt sale; std::string snapshot,mailbox; uint64 now=0; };
inline bool Enabled()
{ auto value=std::getenv("AI_MMO_SOUL_AUCTION_COLLECTION_ENABLED");return value&&std::string(value)=="1"; }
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
            mail->receiver!=p->GetGUID().GetCounter()||mail->COD||!mail->items.empty()||
            mail->deliver_time>GameTime::GetGameTime().count()||mail->expire_time<=GameTime::GetGameTime().count())continue;
        auto sale=AiMmoAuctionCollection::Parse(mail->subject,mail->body);
        if(!sale||sale->auction!=auction)continue;
        if(result||!mail->money||mail->money!=sale->amount||sale->buyer==p->GetGUID().GetCounter()||
            uint64(p->GetMoney())+sale->amount>MAX_MONEY_AMOUNT)return {};
        sale->boot=boot;sale->body=p->GetGUID().GetCounter();sale->generation=p->soulChatAuthority.Generation();
        sale->mail=mail->messageID;sale->moneyBefore=p->GetMoney();
        Quote q{*sale,"",std::to_string(box->GetGUID().GetRawValue()),AiMmoContinuousDuel::Now()};
        q.snapshot=boot+":"+std::to_string(sale->generation)+":"+std::to_string(sale->body)+":"+
            std::to_string(p->GetMapId())+":"+std::to_string(p->GetInstanceId())+":"+std::to_string(p->GetPhaseMask())+
            ":"+q.mailbox+":"+std::to_string(box->GetPhaseMask());
        for(auto n:{sale->mail,sale->auction,sale->item,sale->count,sale->buyer,sale->bid,sale->buyout,
                    sale->deposit,sale->fee,sale->amount,sale->moneyBefore})q.snapshot+=":"+std::to_string(n);
        result=q;
    }
    return result;
}
inline bool Consume(uint32 mail,std::string const& id,std::string const& snapshot)
{
    // A mail-based durable tombstone also blocks a new decision ID after a
    // crash. Write/fsync failure is uncertain and never deletes the tombstone.
    char const* parent="/azerothcore/env/dist/logs";
    auto path=std::string(parent)+"/ai-mmo-auction-collection-"+std::to_string(mail)+".once";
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
    if(!q||!AiMmoSoulAuthority::ValidId(id)||q->snapshot!=snapshot||deadline<=q->now||
        deadline-q->now>60000||!Consume(q->sale.mail,id,snapshot))return false;
    if(!p->soulAuctionCollection.Begin(id,snapshot,q->sale.mail,deadline))return false;
    // Use the real handler: its native mailbox, delivery, money-cap and DB
    // transaction checks remain authoritative. A return is not settlement.
    WorldPacket packet(CMSG_MAIL_TAKE_MONEY);packet<<box->GetGUID()<<q->sale.mail;packet.rpos(0);
    p->GetSession()->HandleMailTakeMoney(packet);
    p->soulAuctionCollection.End(id);
    return true;
}
}
