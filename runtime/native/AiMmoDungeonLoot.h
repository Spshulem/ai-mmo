#pragma once
#include "AiMmoDungeonEncounterTransport.h"
#include <mutex>
#include <optional>

namespace AiMmoDungeonLoot
{
// Independent ordinary-slot consent; original defeat is provenance only.
struct Request
{
    std::string lease,boot,encounter,dispatch,defeatLease,action;
    uint32_t body=0,map=0,instance=0,group=0,phase=0,targetPhase=0,entry=0,item=0,count=0,slot=0,method=0;
    uint64_t nativeGeneration=0,actorGeneration=0,target=0,defeatAt=0,expires=0;
    std::array<uint32_t,5> roster{};
    bool operator==(Request const& b)const
    {return lease==b.lease&&boot==b.boot&&encounter==b.encounter&&dispatch==b.dispatch&&defeatLease==b.defeatLease&&
        action==b.action&&body==b.body&&map==b.map&&instance==b.instance&&group==b.group&&phase==b.phase&&
        targetPhase==b.targetPhase&&entry==b.entry&&item==b.item&&count==b.count&&slot==b.slot&&method==b.method&&
        nativeGeneration==b.nativeGeneration&&actorGeneration==b.actorGeneration&&target==b.target&&
        defeatAt==b.defeatAt&&expires==b.expires&&roster==b.roster;}
};
template<class Selected>bool Valid(Request const& r,uint64_t now,Selected selected)
{
    for(auto const* value:{&r.lease,&r.boot,&r.encounter,&r.dispatch,&r.defeatLease,&r.action})
        if(!AiMmoSoulAuthority::ValidId(*value))return false;
    if(r.lease==r.defeatLease||!r.body||!selected(r.body)||r.map!=36||!r.instance||!r.group||!r.phase||
        !r.targetPhase||!(r.phase&r.targetPhase)||!r.entry||!r.target||!r.item||!r.count||r.count>255||
        r.slot>15||r.method>4||!r.nativeGeneration||r.nativeGeneration>9007199254740991ULL||
        r.actorGeneration>9007199254740991ULL||r.defeatAt>now||r.expires<=now||
        r.defeatAt>9007199254740991ULL-30000||r.expires>r.defeatAt+30000)return false;
    uint32_t previous=0;unsigned own=0;
    for(auto body:r.roster){if(body<=previous||!selected(body))return false;previous=body;own+=body==r.body;}
    return own==1;
}
template<class Selected>bool Decode(std::string const& text,uint32_t body,uint64_t now,Selected selected,Request& output)
{
    using namespace AiMmoDungeonEncounterTransport;
    std::vector<std::string_view> f;
    if(text.empty()||text.size()>1024||!Split(text,'|',26,f)||f[0]!="loot1")return false;
    Request r;r.lease=f[1];r.boot=f[2];r.encounter=f[3];r.dispatch=f[4];r.defeatLease=f[5];r.action=f[6];
    uint32_t* ids[]={&r.body,&r.map,&r.instance,&r.group,&r.phase,&r.targetPhase,&r.entry,&r.item,&r.count,&r.slot,&r.method};
    for(unsigned i=0;i<11;++i){uint64_t n;
        if(!Decimal(f[7+i],0xffffffffULL,n,i>=9))return false;
        *ids[i]=uint32_t(n);}
    if(r.body!=body||!Decimal(f[18],9007199254740991ULL,r.nativeGeneration)||
        !Decimal(f[19],9007199254740991ULL,r.actorGeneration,true)||!HexGuid(f[20],r.target)||
        !Decimal(f[21],9007199254740991ULL,r.defeatAt,true)||!Decimal(f[22],9007199254740991ULL,r.expires)||
        f[23]!="ordinary"||f[24]!="own")return false;
    std::vector<std::string_view> members;if(!Split(f[25],';',5,members))return false;
    for(unsigned i=0;i<5;++i){uint64_t n;if(!Decimal(members[i],0xffffffffULL,n))return false;r.roster[i]=uint32_t(n);}
    if(!Valid(r,now,selected))return false;
    output=std::move(r);return true;
}
struct Receipt
{
    Request request;std::string phase,reason;uint64_t observed=0,itemGuid=0;
    bool opening=false; // irreversible native opening attempted; not custody
};
class Mailbox
{
    mutable std::mutex mutex;std::optional<Receipt> current;std::set<std::string> seen;
public:
    template<class Selected>bool Submit(Request const& r,uint64_t now,Selected selected)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if(!Valid(r,now,selected)||seen.size()>=128||seen.count(r.lease)||
            (current&&(current->phase=="pending"||current->phase=="executing")))return false;
        seen.insert(r.lease);current=Receipt{r,"pending","awaiting_native_owner",now,0,false};return true;
    }
    std::optional<Receipt> Read()const{std::lock_guard<std::mutex> lock(mutex);return current;}
    template<class Reserve>bool Begin(Request const& r,uint64_t now,bool ready,Reserve reserve)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if(!current||!(current->request==r)||current->phase!="pending")return false;
        if(!ready||now<r.defeatAt||now>=r.expires){current->phase="failed";current->reason="native_scope_unavailable";current->observed=now;return false;}
        if(!reserve(r)){current->phase="indeterminate";current->reason="native_replay_or_durability_uncertain";current->observed=now;return false;}
        current->phase="executing";current->reason="native_ordinary_slot_attempt";current->opening=true;current->observed=now;return true;
    }
    bool Acquired(uint64_t now,uint64_t generation,uint32_t body,uint32_t map,uint32_t instance,uint32_t phase,
        uint64_t source,uint32_t slot,uint32_t item,uint32_t count,uint64_t itemGuid)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if(!current||current->phase!="executing"||current->itemGuid)return false;
        auto const& r=current->request;
        if(now<current->observed||now>=r.expires||generation!=r.nativeGeneration||body!=r.body||map!=r.map||
            instance!=r.instance||phase!=r.phase||source!=r.target||slot!=r.slot||item!=r.item||count!=r.count||!itemGuid)return false;
        current->itemGuid=itemGuid;current->observed=now;current->phase="completed";
        current->reason="native_corpse_inventory_acquisition";return true;
    }
    void Finish(Request const& r,uint64_t now,std::string const& reason)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if(current&&current->request==r&&current->phase=="executing"){
            current->phase="indeterminate";current->reason=reason;current->observed=now;
        }
    }
    void Cancel(std::string const& lease,uint64_t now)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if(current&&current->request.lease==lease&&(current->phase=="pending"||current->phase=="executing")){
            current->phase=current->opening?"indeterminate":"failed";current->reason="native_loot_cancelled";current->observed=now;
        }
    }
};
}
