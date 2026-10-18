#pragma once
#include "AiMmoSoulAuthority.h"
#include <map>
#include <set>

// One synchronous, independently claimed callout. This never grants native
// chat permission, changes an AI master, queues work, or survives a dispatch.
// The caller must still cross the ordinary native command/security boundary.
namespace AiMmoCoordinationBinding
{
struct Request
{
    std::string decision, boot, command, snapshot;
    uint32_t body=0, peer=0;
    uint64_t generation=0, peerGeneration=0, target=0, observed=0, expires=0;
};
inline bool Supported(std::string const& command)
{
    return command=="do attack my target" || command=="do follow";
}
inline bool Valid(Request const& r,uint64_t now)
{
    return AiMmoSoulAuthority::ValidId(r.decision) && AiMmoSoulAuthority::ValidId(r.boot) &&
        Supported(r.command) && !r.snapshot.empty() && r.snapshot.size()<=1000 &&
        r.body && r.peer && r.body!=r.peer && r.generation && r.peerGeneration && r.target &&
        r.observed && now>=r.observed && now-r.observed<60000 &&
        r.expires>now && r.expires-now<=45000;
}
class ReplayLedger
{
    struct Actor {uint64_t generation=0;std::set<std::string> used;};
    std::map<uint32_t,Actor> actors;
public:
    bool Consume(Request const& r,uint64_t now)
    {
        if(!Valid(r,now) || (!actors.count(r.body)&&actors.size()>=100))return false;
        auto& actor=actors[r.body];
        // Native generations increase monotonically. A stale body must not
        // reset a replacement body's replay protection.
        if(r.generation<actor.generation)return false;
        if(r.generation>actor.generation){actor.generation=r.generation;actor.used.clear();}
        if(actor.used.size()>=1024 || actor.used.count(r.decision))return false;
        actor.used.insert(r.decision);return true;
    }
};
struct Binding
{
    Request request;
    bool attempted=false, permitted=false, actionReturned=false, actionSucceeded=false, invalidated=false;
};
inline thread_local Binding* current=nullptr;
inline ReplayLedger replay;
inline std::mutex replayMutex;
class Dispatch
{
    Binding binding;
    bool admitted=false;
public:
    Dispatch(Request const& r,uint64_t now,bool nativeScopeCurrent):binding{r}
    {
        // A reentrant callback cannot borrow or replace another callout.
        if(current || !nativeScopeCurrent)return;
        std::lock_guard<std::mutex> lock(replayMutex);
        if(!replay.Consume(r,now))return;
        current=&binding;admitted=true;
    }
    Dispatch(Dispatch const&)=delete;
    Dispatch& operator=(Dispatch const&)=delete;
    ~Dispatch(){if(admitted&&current==&binding)current=nullptr;}
    bool Admitted()const{return admitted;}
    bool Succeeded()const{return admitted&&binding.permitted&&binding.actionReturned&&binding.actionSucceeded;}
};
inline Binding* Current(uint32_t body,uint64_t generation,std::string const& command)
{
    if(!current || current->request.body!=body || current->request.command!=command)return nullptr;
    // Recognize an invalidated bound dispatch so the action fails closed
    // instead of falling through to its unrelated legacy master/formation.
    if(current->request.generation!=generation)current->invalidated=true;
    return current;
}
inline bool Attempt(Binding& b,uint64_t now,bool nativeScopeCurrent)
{
    if(b.attempted)return false;
    b.attempted=true; // Failed/uncertain execution is consumed, never rearmed.
    b.permitted=!b.invalidated && nativeScopeCurrent && Valid(b.request,now);
    return b.permitted;
}
inline void Returned(Binding& b,bool succeeded)
{
    if(!b.permitted || b.actionReturned)return;
    b.actionReturned=true;b.actionSucceeded=succeeded;
}
}
