#pragma once
#include "AiMmoAuctionCollection.h"

// Observation only. The ordinary complete-stack auction handler owns every
// inventory, money and database operation. Reading this ledger cannot list,
// retry, purchase, grant stock or claim that an asynchronous commit persisted.
namespace AiMmoAuctionListing
{
struct Receipt
{
    std::string boot;
    uint64_t generation=0,observed=0;
    uint32_t body=0,auction=0,itemGuid=0,item=0,count=0,bid=0,buyout=0,deposit=0;
    uint32_t moneyBefore=0,moneyAfter=0;
};
class Ledger
{
    mutable std::mutex mutex;std::deque<Receipt> receipts;
public:
    bool Record(Receipt const& r)
    {
        if(!AiMmoSoulAuthority::ValidId(r.boot)||!r.generation||r.generation>9007199254740991ULL||
            !r.observed||r.observed>9007199254740991ULL||!r.body||!r.auction||!r.itemGuid||
            r.item!=2589||!r.count||r.count>20||!r.bid||r.bid>r.buyout||r.buyout>10000||
            r.deposit>1000||r.moneyAfter<100||uint64_t(r.moneyAfter)+r.deposit!=r.moneyBefore)return false;
        std::lock_guard<std::mutex> lock(mutex);
        for(auto const& prior:receipts)if(prior.auction==r.auction)return false;
        if(receipts.size()==8)receipts.pop_front();
        receipts.push_back(r);return true;
    }
    std::optional<Receipt> Read(uint32_t item,uint32_t body,uint64_t generation,
        std::string const& boot,uint64_t now)const
    {
        std::lock_guard<std::mutex> lock(mutex);
        for(auto i=receipts.rbegin();i!=receipts.rend();++i)
            if(i->itemGuid==item&&i->body==body&&i->generation==generation&&i->boot==boot&&
                now>=i->observed&&now-i->observed<=300000)return *i;
        return {};
    }
};
}
