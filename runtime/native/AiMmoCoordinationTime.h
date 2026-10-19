#pragma once
#include "AiMmoCoordinationBinding.h"
#include <optional>

// Evidence only: remember the latest synchronous relative command's original
// authority. This never dispatches, grants consent, renews or replays a command.
namespace AiMmoCoordinationTime
{
struct Binding
{
    AiMmoCoordinationBinding::Request request;
    uint64_t initialMotion=0,dispatched=0,motion=0;
};
class Ledger
{
    struct Actor{uint64_t generation=0;std::string decision;std::optional<Binding> binding;bool returned=false;};
    std::map<uint32_t,Actor> actors;
public:
    void Begin(AiMmoCoordinationBinding::Request const& r,uint64_t now)
    {
        if(!AiMmoCoordinationBinding::Valid(r,now)||(!actors.count(r.body)&&actors.size()>=100))return;
        auto& actor=actors[r.body];if(r.generation<actor.generation||
            (r.generation==actor.generation&&r.decision==actor.decision))return;
        // Even a failed/new attack command retires previous follow attribution.
        actor.generation=r.generation;actor.decision=r.decision;actor.binding.reset();actor.returned=false;
    }
    void Returned(AiMmoCoordinationBinding::Request const& r,uint64_t motion,uint64_t now,bool success)
    {
        auto it=actors.find(r.body);
        if(it==actors.end()||it->second.generation!=r.generation||it->second.decision!=r.decision||it->second.returned)return;
        it->second.returned=true;
        if(!success||r.command!="do follow"||!AiMmoCoordinationBinding::Valid(r,now))return;
        it->second.binding=Binding{r,motion,now};
    }
    std::optional<Binding> Read(uint32_t body,uint64_t generation,uint64_t now)const
    {
        auto it=actors.find(body);
        if(it==actors.end()||it->second.generation!=generation||!it->second.binding||
            !AiMmoCoordinationBinding::Valid(it->second.binding->request,now))return {};
        return it->second.binding;
    }
    bool ObserveMotion(uint32_t body,uint64_t generation,std::string const& decision,uint64_t now,uint64_t motion)
    {
        auto binding=Read(body,generation,now);if(!binding||binding->request.decision!=decision)return false;
        auto& active=actors[body].binding;
        if(!motion||motion==active->initialMotion)return false;
        if(!active->motion&&now>=active->dispatched&&now-active->dispatched<=1000)active->motion=motion;
        if(active->motion!=motion){active.reset();return false;}
        return true;
    }
};
inline Ledger ledger;
inline std::mutex mutex;
}
