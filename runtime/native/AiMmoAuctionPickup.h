#pragma once
#include "AiMmoAuctionPurchase.h"

namespace AiMmoAuctionPickup
{
struct Receipt
{
    std::string boot,decision,snapshot,mailbox;
    uint64_t generation=0,observed=0;
    uint32_t body=0,seller=0,mail=0,auction=0,itemGuid=0,quantity=0,price=0;
    uint32_t wallet=0,carriedBefore=0,carriedAfter=0,bagGuid=0,slot=0;
};
inline std::optional<Receipt> Parse(std::string const& subject,std::string const& body)
{
    std::array<std::string_view,5>s;std::array<std::string_view,7>b;
    using namespace AiMmoAuctionCollection;
    if(!Fields(subject,s)||!Fields(body,b)||s[0]!="2589"||s[1]!="0"||s[2]!="1")return {};
    while(!b[0].empty()&&b[0].front()==' ')b[0].remove_prefix(1);
    while(!b[0].empty()&&b[0].back()==' ')b[0].remove_suffix(1);
    Receipt r;uint32_t buyout=0,unused=0;
    if(!Number(s[3],r.auction)||!r.auction||!Number(s[4],r.quantity)||!r.quantity||r.quantity>20||
        !Number(b[0],r.seller,16)||!r.seller||!Number(b[1],r.price)||!r.price||r.price>10000||
        !Number(b[2],buyout)||buyout!=r.price)return {};
    for(std::size_t i=3;i<b.size();++i)if(!Number(b[i],unused))return {};
    return r;
}
class Ledger
{
    mutable std::mutex mutex;std::deque<Receipt> receipts;
public:
    bool Record(Receipt const& r)
    {
        if(!AiMmoSoulAuthority::ValidId(r.boot)||!AiMmoSoulAuthority::ValidId(r.decision)||
            r.snapshot.empty()||r.snapshot.size()>1000||!r.generation||!r.observed||!r.body||
            !r.seller||r.body==r.seller||!r.mail||!r.auction||!r.itemGuid||!r.quantity||r.quantity>20||
            !r.price||r.price>10000||uint64_t(r.carriedBefore)+r.quantity!=r.carriedAfter)return false;
        std::lock_guard<std::mutex> lock(mutex);
        for(auto const& prior:receipts)if(prior.mail==r.mail)return false;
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
