// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulCoordinationCore - engine-free fences and receipts of the coordination
// family (F4), ported one-to-one from the 3.3.5 headers
// runtime/native/AiMmoCoordinationBinding.h, AiMmoCoordinationTime.h,
// AiMmoCoordinationAttack.h and AiMmoCoordinationFollow.h. Only the namespaces
// changed (AiMmo* -> AiSoul::Coordination*); every check, bound and ledger is
// the same, so the sidecar validates identical receipts from both realms.
//
// No TrinityCore includes: AiSoulCoordination.cpp feeds the engine samples, and
// tests/coordination-*.test.cpp build this file standalone.

#pragma once

#include <cmath>
#include <cstdio>
#include <cstdint>
#include <map>
#include <mutex>
#include <optional>
#include <set>
#include <string>

namespace AiSoul
{

/** Lower-case canonical UUID text (AiMmoSoulAuthority::ValidId). */
inline bool ValidId(std::string const& id)
{
    if (id.size() != 36) return false;
    for (std::size_t i = 0; i < id.size(); ++i)
    {
        if (i == 8 || i == 13 || i == 18 || i == 23) { if (id[i] != '-') return false; }
        else if (!((id[i] >= '0' && id[i] <= '9') || (id[i] >= 'a' && id[i] <= 'f'))) return false;
    }
    return true;
}

// One synchronous, independently claimed callout. This never grants native
// chat permission, changes an AI master, queues work, or survives a dispatch.
// The caller must still cross the ordinary native command/security boundary.
namespace CoordinationBinding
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
    return ValidId(r.decision) && ValidId(r.boot) &&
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

// Evidence only: remember the latest synchronous relative command's original
// authority. This never dispatches, grants consent, renews or replays a command.
namespace CoordinationTime
{
struct Binding
{
    CoordinationBinding::Request request;
    uint64_t initialMotion=0,dispatched=0,motion=0;
};
class Ledger
{
    struct Actor{uint64_t generation=0;std::string decision;std::optional<Binding> binding;bool returned=false;};
    std::map<uint32_t,Actor> actors;
public:
    void Begin(CoordinationBinding::Request const& r,uint64_t now)
    {
        if(!CoordinationBinding::Valid(r,now)||(!actors.count(r.body)&&actors.size()>=100))return;
        auto& actor=actors[r.body];if(r.generation<actor.generation||
            (r.generation==actor.generation&&r.decision==actor.decision))return;
        // Even a failed/new attack command retires previous follow attribution.
        actor.generation=r.generation;actor.decision=r.decision;actor.binding.reset();actor.returned=false;
    }
    void Returned(CoordinationBinding::Request const& r,uint64_t motion,uint64_t now,bool success)
    {
        auto it=actors.find(r.body);
        if(it==actors.end()||it->second.generation!=r.generation||it->second.decision!=r.decision||it->second.returned)return;
        it->second.returned=true;
        if(!success||r.command!="do follow"||!CoordinationBinding::Valid(r,now))return;
        it->second.binding=Binding{r,motion,now};
    }
    std::optional<Binding> Read(uint32_t body,uint64_t generation,uint64_t now)const
    {
        auto it=actors.find(body);
        if(it==actors.end()||it->second.generation!=generation||!it->second.binding||
            !CoordinationBinding::Valid(it->second.binding->request,now))return {};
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

// Read-only evidence of the first actual impact after an independently claimed
// target switch. It never issues combat, grants authority or extends a lease.
namespace CoordinationAttack
{
struct Impact
{
    uint64_t wall=0,steady=0,target=0,castCreated=0;
    uint32_t healthBefore=0,healthAfter=0,damage=0,spell=0;
    bool scope=false,weapon=false;
};
struct Receipt
{
    CoordinationBinding::Request request;
    uint64_t started=0,elapsed=0,castAfterDispatch=0;
    Impact impact;
};
class Track
{
    CoordinationBinding::Request request;
    uint64_t started=0,steady=0;
    bool dispatched=false,invalid=false;
    std::optional<Receipt> receipt;
public:
    Track(CoordinationBinding::Request r,uint64_t now,uint64_t tick,uint64_t priorVictim,bool scope):
        request(std::move(r)),started(now),steady(tick)
    {
        invalid=!scope||!steady||!CoordinationBinding::Valid(request,now)||
            request.command!="do attack my target"||priorVictim==request.target;
    }
    void Dispatched(bool succeeded){if(dispatched||!succeeded)invalid=true;dispatched=true;}
    void Revoke(){invalid=true;}
    bool Current(uint64_t now)const{return !invalid&&!receipt&&dispatched&&CoordinationBinding::Valid(request,now);}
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
    CoordinationBinding::Request const& Request()const{return request;}
    uint64_t Expires()const{return request.expires;}
};
class Ledger
{
    struct Actor{std::string boot;uint64_t generation=0;std::map<std::string,Track> tracks;};
    std::map<uint32_t,Actor> actors;
public:
    void Begin(CoordinationBinding::Request const& r,uint64_t now,uint64_t steady,uint64_t priorVictim,bool scope)
    {
        if(!CoordinationBinding::Valid(r,now)||(!actors.count(r.body)&&actors.size()>=100))return;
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
    std::optional<CoordinationBinding::Request> Current(uint32_t body,uint64_t generation,uint64_t now)
    {
        auto a=actors.find(body);if(a==actors.end()||a->second.generation!=generation)return std::nullopt;
        for(auto const& item:a->second.tracks)if(item.second.Current(now))return item.second.Request();
        return std::nullopt;
    }
};
inline Ledger ledger;
inline std::mutex mutex;
}

// Evidence only. This observer never issues/repeats movement, extends a claim,
// grants consent, or turns a command return into arrival. Deliberately narrow:
// one newly started native follow spline toward a stationary original leader.
namespace CoordinationFollow
{
struct Sample
{
    uint64_t wall=0,steady=0;
    uint32_t motion=0,progress=0;
    double x=0,y=0,z=0,px=0,py=0,pz=0;
    bool scope=false,following=false,finalized=false;
};
inline double Distance(double x,double y,double z){return std::sqrt(x*x+y*y+z*z);}
inline double Gap(Sample const& s){return Distance(s.x-s.px,s.y-s.py,s.z-s.pz);}
inline bool Finite(Sample const& s)
{
    return std::isfinite(s.x)&&std::isfinite(s.y)&&std::isfinite(s.z)&&
        std::isfinite(s.px)&&std::isfinite(s.py)&&std::isfinite(s.pz);
}
struct Receipt
{
    CoordinationBinding::Request request;
    Sample start,finish;
    double displacement=0;
};
class Track
{
    CoordinationBinding::Request request;
    Sample start,last;
    bool dispatched=false,invalid=false;
    uint32_t motion=0;
    std::optional<Receipt> receipt;
public:
    Track(CoordinationBinding::Request r,Sample s):request(std::move(r)),start(s),last(s)
    {
        invalid=!CoordinationBinding::Valid(request,s.wall)||request.command!="do follow"||
            !s.scope||!s.steady||!Finite(s)||Gap(s)<=10;
    }
    void Dispatched(bool succeeded){if(dispatched||!succeeded)invalid=true;dispatched=true;}
    void Observe(Sample const& s)
    {
        if(receipt||invalid)return;
        auto elapsed=s.steady>=last.steady?s.steady-last.steady:0;
        if(!dispatched||!s.scope||!s.following||!Finite(s)||s.wall<last.wall||!elapsed||elapsed>1500||
            s.wall-last.wall>1500||s.wall>=request.expires||s.wall>=request.observed+60000||
            s.steady-start.steady>=45000||
            Distance(s.px-start.px,s.py-start.py,s.pz-start.pz)>0.5){invalid=true;return;}
        // A generator change, old spline, teleport-sized step, timer gap or
        // stationary bot cannot produce evidence. Re-routing stays unproved.
        double step=Distance(s.x-last.x,s.y-last.y,s.z-last.z);
        if(step>elapsed*0.02+0.25){invalid=true;return;}
        if(!motion){
            if(!s.motion||s.motion==start.motion||s.finalized){invalid=true;return;}
            motion=s.motion;last=s;return;
        }
        if(s.motion!=motion||s.progress<=last.progress||s.progress-last.progress>elapsed+250){invalid=true;return;}
        double displacement=Distance(s.x-start.x,s.y-start.y,s.z-start.z);
        if(Gap(s)<=10&&Gap(start)-Gap(s)>=2&&displacement>=2&&step>0.01)
            receipt=Receipt{request,start,s,displacement};
        last=s;
    }
    std::optional<Receipt> Read()const{return receipt;}
    CoordinationBinding::Request const& Request()const{return request;}
    uint64_t Expires()const{return request.expires;}
};
class Ledger
{
    struct Actor{uint64_t generation=0;std::map<std::string,Track> tracks;};
    std::map<uint32_t,Actor> actors;
public:
    void Begin(CoordinationBinding::Request const& r,Sample const& s)
    {
        if(!CoordinationBinding::Valid(r,s.wall)||r.command!="do follow"||
            (!actors.count(r.body)&&actors.size()>=100))return;
        auto& actor=actors[r.body];
        if(r.generation<actor.generation)return;
        if(r.generation>actor.generation){actor.generation=r.generation;actor.tracks.clear();}
        for(auto it=actor.tracks.begin();it!=actor.tracks.end();)
            if(s.wall>it->second.Expires()+300000)it=actor.tracks.erase(it);else ++it;
        if(actor.tracks.size()<8)actor.tracks.try_emplace(r.decision,r,s);
    }
    Track* Get(uint32_t body,uint64_t generation,std::string const& id)
    {
        auto a=actors.find(body);if(a==actors.end()||a->second.generation!=generation)return nullptr;
        auto t=a->second.tracks.find(id);return t==a->second.tracks.end()?nullptr:&t->second;
    }
};
inline Ledger ledger;
inline std::mutex mutex;
}

// action_complete() of lua/scripts/06_playerbot_coordination.lua: the observed
// native change that settles one issued callout. Movement is not destination
// completion: native roaming can happen while a command is queued or rejected.
namespace CoordinationCompletion
{
struct State
{
    float x = 0, y = 0, z = 0;
    std::uint32_t map = 0, instance = 0;
    bool combat = false, moving = false;
    std::uint64_t target = 0;  // selection low guid, 0 = none
    std::optional<float> leader_distance;
};

constexpr std::uint32_t kArathiBasin = 529;

inline bool Moved(State const& a, State const& b)
{
    if (a.map != b.map || a.instance != b.instance)
        return true;
    float const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    return dx * dx + dy * dy + dz * dz >= 4;
}

inline bool ActionComplete(std::string const& kind, std::string const& command, State const& before, State const& after)
{
    float x = 0, y = 0, z = 0;
    if (kind == "battleground_tactics" && command.rfind("go ", 0) == 0)
    {
        if (std::sscanf(command.c_str() + 3, "%f;%f;%f", &x, &y, &z) != 3 || before.map != kArathiBasin || after.map != kArathiBasin)
            return false;
        auto squared = [&](State const& p) { return (p.x - x) * (p.x - x) + (p.y - y) * (p.y - y) + (p.z - z) * (p.z - z); };
        // A dispatch or incidental movement is not a fulfilled destination.
        // Observe arrival only from outside the native destination tolerance.
        return squared(before) > 100 && squared(after) <= 100;
    }
    if (kind == "hold_position")
        return before.moving && !after.moving && !Moved(before, after);
    if (kind == "follow_leader")
        return after.leader_distance && before.leader_distance &&
            (*after.leader_distance <= 10 || *after.leader_distance <= *before.leader_distance - 2);
    if (kind == "attack_leader_target" || kind == "pull_leader_target" || kind == "attack_enemy_flag_carrier")
        return (!before.combat && after.combat) || (after.target && after.target != before.target);
    return Moved(before, after) || (!before.combat && after.combat) || (after.target && after.target != before.target);
}
}

} // namespace AiSoul
