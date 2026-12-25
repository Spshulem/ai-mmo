#pragma once
#include "AiMmoCoordinationBinding.h"
#include <cmath>
#include <optional>

// Read-only evidence of the first actual impact after an independently claimed
// target switch. It never issues combat, grants authority or extends a lease.
namespace AiMmoCoordinationAttack
{
struct Impact
{
    uint64_t wall=0,steady=0,target=0,castCreated=0;
    uint32_t healthBefore=0,healthAfter=0,damage=0,spell=0;
    bool scope=false,weapon=false;
};
struct Receipt
{
    AiMmoCoordinationBinding::Request request;
    uint64_t started=0,elapsed=0,castAfterDispatch=0;
    Impact impact;
};
class Track
{
    AiMmoCoordinationBinding::Request request;
    uint64_t started=0,steady=0;
    bool dispatched=false,invalid=false;
    std::optional<Receipt> receipt;
public:
    Track(AiMmoCoordinationBinding::Request r,uint64_t now,uint64_t tick,uint64_t priorVictim,bool scope):
        request(std::move(r)),started(now),steady(tick)
    {
        invalid=!scope||!steady||!AiMmoCoordinationBinding::Valid(request,now)||
            request.command!="do attack my target"||priorVictim==request.target;
    }
    void Dispatched(bool succeeded){if(dispatched||!succeeded)invalid=true;dispatched=true;}
    void Revoke(){invalid=true;}
    bool Current(uint64_t now)const{return !invalid&&!receipt&&dispatched&&AiMmoCoordinationBinding::Valid(request,now);}
    void Record(Impact const& hit)
    {
        if(!Current(hit.wall))return;
        if(!hit.scope){invalid=true;return;}
        if(hit.target!=request.target||!hit.damage||hit.healthAfter>=hit.healthBefore||
            hit.damage!=hit.healthBefore-hit.healthAfter||hit.steady<=steady||hit.steady-steady>=45000||
            hit.wall<started||std::abs(double(hit.wall-started)-double(hit.steady-steady))>25)return;
        if(hit.weapon?(hit.spell!=0||hit.castCreated!=0):
            (!hit.spell||hit.castCreated<=steady||hit.castCreated>hit.steady))return;
        receipt=Receipt{request,started,hit.steady-steady,hit.weapon?0:hit.castCreated-steady,hit};
    }
    std::optional<Receipt> Read()const{return receipt;}
    AiMmoCoordinationBinding::Request const& Request()const{return request;}
    uint64_t Expires()const{return request.expires;}
};
class Ledger
{
    struct Actor{std::string boot;uint64_t generation=0;std::map<std::string,Track> tracks;};
    std::map<uint32_t,Actor> actors;
public:
    void Begin(AiMmoCoordinationBinding::Request const& r,uint64_t now,uint64_t steady,uint64_t priorVictim,bool scope)
    {
        if(!AiMmoCoordinationBinding::Valid(r,now)||(!actors.count(r.body)&&actors.size()>=100))return;
        auto& actor=actors[r.body];
        if(r.generation<actor.generation)return;
        if(r.generation>actor.generation||r.boot!=actor.boot){actor.generation=r.generation;actor.boot=r.boot;actor.tracks.clear();}
        // Any new relative command supersedes pending attack attribution. It
        // does not cancel/rearm gameplay; already recorded impacts stay immutable.
        for(auto& item:actor.tracks)item.second.Revoke();
        for(auto it=actor.tracks.begin();it!=actor.tracks.end();)
            if(now>it->second.Expires()+300000)it=actor.tracks.erase(it);else ++it;
        if(r.command=="do attack my target"&&actor.tracks.size()<8)
            actor.tracks.try_emplace(r.decision,r,now,steady,priorVictim,scope);
    }
    Track* Get(uint32_t body,uint64_t generation,std::string const& id)
    {
        auto a=actors.find(body);if(a==actors.end()||a->second.generation!=generation)return nullptr;
        auto t=a->second.tracks.find(id);return t==a->second.tracks.end()?nullptr:&t->second;
    }
    std::optional<AiMmoCoordinationBinding::Request> Current(uint32_t body,uint64_t generation,uint64_t now)
    {
        auto a=actors.find(body);if(a==actors.end()||a->second.generation!=generation)return std::nullopt;
        for(auto const& item:a->second.tracks)if(item.second.Current(now))return item.second.Request();
        return std::nullopt;
    }
};
inline Ledger ledger;
inline std::mutex mutex;
}
