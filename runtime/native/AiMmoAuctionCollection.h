#pragma once
#include "AiMmoContinuousDuel.h"
#include <array>
#include <deque>
#include <string_view>

// Evidence and transient linkage to an independently claimed command. Nothing
// here can buy, take mail, alter money, grant consent or retry a packet. Only
// the native money-taking handler records an actual transfer.
namespace AiMmoAuctionCollection
{
struct Receipt
{
    std::string boot,collectionDecision,collectionSnapshot;
    uint64_t generation=0,observed=0;
    uint32_t body=0,mail=0,auction=0,item=0,count=0,buyer=0,bid=0,buyout=0,deposit=0,fee=0;
    uint32_t moneyBefore=0,moneyAfter=0,amount=0;
};
inline bool Number(std::string_view value,uint32_t& out,unsigned base=10)
{
    if(value.empty()||value.size()>(base==16?16u:10u))return false;
    uint64_t result=0;
    for(char c:value){
        unsigned digit=c>='0'&&c<='9'?unsigned(c-'0'):c>='a'&&c<='f'?unsigned(c-'a'+10):
            c>='A'&&c<='F'?unsigned(c-'A'+10):base;
        if(digit>=base)return false;
        result=result*base+digit;if(result>0xffffffffULL)return false;
    }
    out=uint32_t(result);return true;
}
template<std::size_t N>bool Fields(std::string const& text,std::array<std::string_view,N>& fields)
{
    if(text.size()>256)return false;
    std::size_t start=0;
    for(std::size_t i=0;i<N;++i){
        auto end=text.find(':',start);
        if((i+1==N)!=(end==std::string::npos))return false;
        fields[i]=std::string_view(text).substr(start,end==std::string::npos?text.size()-start:end-start);
        start=end+1;
    }
    return true;
}
inline std::optional<Receipt> Parse(std::string const& subject,std::string const& body)
{
    std::array<std::string_view,5>s;std::array<std::string_view,7>b;
    if(!Fields(subject,s)||!Fields(body,b)||s[0]!="2589"||s[1]!="0"||s[2]!="2")return {};
    Receipt r;r.item=2589;uint32_t delay=0,eta=0;
    // Native auction mail pads the hexadecimal counterparty with spaces.
    while(!b[0].empty()&&b[0].front()==' ')b[0].remove_prefix(1);
    while(!b[0].empty()&&b[0].back()==' ')b[0].remove_suffix(1);
    if(!Number(s[3],r.auction)||!r.auction||!Number(s[4],r.count)||!r.count||r.count>20||
        !Number(b[0],r.buyer,16)||!r.buyer||!Number(b[1],r.bid)||!r.bid||
        !Number(b[2],r.buyout)||r.bid>r.buyout||r.buyout>10000||
        !Number(b[3],r.deposit)||r.deposit>1000||!Number(b[4],r.fee)||r.fee>r.bid||
        !Number(b[5],delay)||!Number(b[6],eta))return {};
    r.amount=r.bid+r.deposit-r.fee;return r.amount?std::optional<Receipt>(r):std::nullopt;
}
class Ledger
{
    mutable std::mutex mutex;std::deque<Receipt> receipts;
    struct Permit {std::string id,snapshot;uint32_t mail;uint64_t deadline;};
    std::optional<Permit> collecting;
public:
    bool Begin(std::string const& id,std::string const& snapshot,uint32_t mail,uint64_t deadline)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if(collecting||!AiMmoSoulAuthority::ValidId(id)||snapshot.empty()||snapshot.size()>1000||!mail||!deadline)return false;
        collecting=Permit{id,snapshot,mail,deadline};return true;
    }
    void End(std::string const& id)
    {std::lock_guard<std::mutex> lock(mutex);if(collecting&&collecting->id==id)collecting.reset();}
    bool Record(Receipt r,std::string const& boot,uint64_t generation,uint32_t body,uint32_t mail,
        uint64_t now,uint32_t before,uint32_t after,uint32_t amount)
    {
        if(!AiMmoSoulAuthority::ValidId(boot)||!generation||generation>9007199254740991ULL||!body||
            !mail||body==r.buyer||!now||now>9007199254740991ULL||!r.amount||amount!=r.amount||
            uint64_t(before)+amount!=after)return false;
        r.boot=boot;r.generation=generation;r.body=body;r.mail=mail;r.observed=now;
        r.moneyBefore=before;r.moneyAfter=after;
        std::lock_guard<std::mutex> lock(mutex);
        for(auto const& prior:receipts)if(prior.mail==mail)return false;
        if(collecting&&collecting->mail==mail&&now<collecting->deadline)
        {r.collectionDecision=collecting->id;r.collectionSnapshot=collecting->snapshot;}
        // Observation retention is bounded; eviction never rearms authority.
        if(receipts.size()==8)receipts.pop_front();
        receipts.push_back(r);return true;
    }
    std::optional<Receipt> Read(uint32_t auction,uint32_t body,uint64_t generation,std::string const& boot,uint64_t now)const
    {
        std::lock_guard<std::mutex> lock(mutex);
        for(auto i=receipts.rbegin();i!=receipts.rend();++i)
            if(i->auction==auction&&i->body==body&&i->generation==generation&&i->boot==boot&&
                now>=i->observed&&now-i->observed<=300000)return *i;
        return {};
    }
};
inline std::string Boot()
{std::lock_guard<std::mutex> lock(AiMmoContinuousDuel::bootMutex);return AiMmoContinuousDuel::currentBoot;}
}
