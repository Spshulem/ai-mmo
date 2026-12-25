#pragma once
#include "AiMmoAuctionCollection.h"

namespace AiMmoAuctionPurchase
{
struct Receipt
{
    std::string boot, decision, snapshot, auctioneer;
    uint64_t generation=0, observed=0;
    uint32_t body=0, seller=0, auction=0, itemGuid=0, quantity=0, price=0;
    uint32_t walletBefore=0, walletAfter=0, required=0, carried=0, outputCarried=0;
    uint32_t recipeSpell=3275, outputItem=1251;
};
class Ledger
{
    mutable std::mutex mutex;
    std::deque<Receipt> receipts;
public:
    bool Record(Receipt const& r)
    {
        bool validRecipe=(r.recipeSpell==3275&&r.outputItem==1251&&r.required==1)||
            (r.recipeSpell==3276&&r.outputItem==2581&&r.required==2);
        if(!AiMmoSoulAuthority::ValidId(r.boot)||!AiMmoSoulAuthority::ValidId(r.decision)||
            r.snapshot.empty()||r.snapshot.size()>1000||!r.generation||!r.observed||!r.body||
            !r.seller||r.body==r.seller||!r.auction||!r.itemGuid||!r.quantity||r.quantity>20||
            !r.price||r.price>10000||uint64_t(r.walletAfter)+r.price!=r.walletBefore||
            r.walletAfter<1000||!validRecipe||r.carried>=r.required||
            r.quantity<r.required-r.carried||r.outputCarried)return false;
        std::lock_guard<std::mutex> lock(mutex);
        for(auto const& prior:receipts)if(prior.auction==r.auction)return false;
        if(receipts.size()==8)receipts.pop_front();
        receipts.push_back(r);return true;
    }
    std::optional<Receipt> Read(uint32_t auction,uint32_t body,uint64_t generation,
        std::string const& boot,uint64_t now)const
    {
        std::lock_guard<std::mutex> lock(mutex);
        for(auto i=receipts.rbegin();i!=receipts.rend();++i)
            if(i->auction==auction&&i->body==body&&i->generation==generation&&i->boot==boot&&
                now>=i->observed&&now-i->observed<=300000)return *i;
        return {};
    }
};
}
