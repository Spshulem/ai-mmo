#pragma once
#include "AiMmoRendezvous.h"
#include <cstdint>
#include <mutex>
#include <string>
#include <unordered_map>

namespace AiMmoMaterialTrade
{
// One native capability installed only after the sidecar has durably accepted
// an exact dynamic delivery dispatch. The on-disk claim fences process restarts;
// this registry binds that claim to bodies, meeting, resources and expiry.
struct TradePermit
{
    std::string operation, commitment, meetingOperation, meetingEvent;
    uint32_t supplier = 0, recipient = 0, spawn = 0, stack = 0, item = 0;
    uint32_t count = 0, price = 0, supplierReserve = 0, recipientGoldReserve = 0;
    uintptr_t supplierBody = 0, recipientBody = 0;
    uint64_t expires = 0;
    bool Same(TradePermit const& p) const
    {
        return operation == p.operation && commitment == p.commitment && meetingOperation == p.meetingOperation &&
            meetingEvent == p.meetingEvent && supplier == p.supplier && recipient == p.recipient && spawn == p.spawn &&
            stack == p.stack && item == p.item && count == p.count && price == p.price &&
            supplierReserve == p.supplierReserve && recipientGoldReserve == p.recipientGoldReserve &&
            supplierBody == p.supplierBody && recipientBody == p.recipientBody && expires == p.expires;
    }
};
class TradePermits
{
    std::mutex mutex;
    std::unordered_map<std::string,TradePermit> permits;
public:
    enum class GrantResult { Rejected, Duplicate, Granted };
    template<class Claim> GrantResult Grant(TradePermit const& p,uint64_t now,Claim claim)
    {
        if(!AiMmoRendezvous::Uuid(p.operation)||!AiMmoRendezvous::Uuid(p.commitment)||
            !AiMmoRendezvous::Uuid(p.meetingOperation)||!AiMmoRendezvous::Uuid(p.meetingEvent)||
            !p.supplier||!p.recipient||p.supplier==p.recipient||!p.spawn||!p.stack||!p.item||!p.count||
            p.count>100000||p.price>2147483647||p.supplierReserve>100000||p.recipientGoldReserve>2147483647||
            !p.supplierBody||!p.recipientBody||p.supplierBody==p.recipientBody||!now||p.expires<=now||p.expires-now>30000)
            return GrantResult::Rejected;
        std::lock_guard<std::mutex> lock(mutex);
        auto prior=permits.find(p.commitment);
        if(prior!=permits.end())return prior->second.Same(p)?GrantResult::Duplicate:GrantResult::Rejected;
        if(permits.size()>=20||!claim())return GrantResult::Rejected;
        permits.emplace(p.commitment,p);return GrantResult::Granted;
    }
    bool MatchesExecution(TradePermit const& p,uintptr_t supplierBody,uintptr_t recipientBody,uint32_t stack,uint32_t item,
        uint32_t count,uint32_t price,uint32_t supplierReserve,uint32_t recipientGoldReserve) const
    {
        return p.supplierBody==supplierBody&&p.recipientBody==recipientBody&&p.stack==stack&&p.item==item&&p.count==count&&
            p.price==price&&p.supplierReserve==supplierReserve&&p.recipientGoldReserve==recipientGoldReserve;
    }
    bool AllowsExecution(std::string const& commitment,uintptr_t supplierBody,uintptr_t recipientBody,uint32_t stack,uint32_t item,
        uint32_t count,uint32_t price,uint32_t supplierReserve,uint32_t recipientGoldReserve,uint64_t now)
    {
        std::lock_guard<std::mutex> lock(mutex);auto it=permits.find(commitment);
        return it!=permits.end()&&MatchesExecution(it->second,supplierBody,recipientBody,stack,item,count,price,supplierReserve,
            recipientGoldReserve)&&now&&now<it->second.expires;
    }
    bool ConsumeExecution(std::string const& commitment,uintptr_t supplierBody,uintptr_t recipientBody,uint32_t stack,uint32_t item,
        uint32_t count,uint32_t price,uint32_t supplierReserve,uint32_t recipientGoldReserve,uint64_t now)
    {
        std::lock_guard<std::mutex> lock(mutex);auto it=permits.find(commitment);
        if(it==permits.end()||!MatchesExecution(it->second,supplierBody,recipientBody,stack,item,count,price,supplierReserve,
            recipientGoldReserve)||!now||now>=it->second.expires)return false;
        permits.erase(it);return true;
    }
};
inline TradePermits& TradePermitRegistry(){static TradePermits registry;return registry;}
}
