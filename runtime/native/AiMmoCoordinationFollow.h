#pragma once
#include "AiMmoCoordinationBinding.h"
#include <cmath>
#include <optional>

// Evidence only. This observer never issues/repeats movement, extends a claim,
// grants consent, or turns a command return into arrival. Deliberately narrow:
// one newly started native follow spline toward a stationary original leader.
namespace AiMmoCoordinationFollow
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
    AiMmoCoordinationBinding::Request request;
    Sample start,finish;
    double displacement=0;
};
class Track
{
    AiMmoCoordinationBinding::Request request;
    Sample start,last;
    bool dispatched=false,invalid=false;
    uint32_t motion=0;
    std::optional<Receipt> receipt;
public:
    Track(AiMmoCoordinationBinding::Request r,Sample s):request(std::move(r)),start(s),last(s)
    {
        invalid=!AiMmoCoordinationBinding::Valid(request,s.wall)||request.command!="do follow"||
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
    AiMmoCoordinationBinding::Request const& Request()const{return request;}
    uint64_t Expires()const{return request.expires;}
};
class Ledger
{
    struct Actor{uint64_t generation=0;std::map<std::string,Track> tracks;};
    std::map<uint32_t,Actor> actors;
public:
    void Begin(AiMmoCoordinationBinding::Request const& r,Sample const& s)
    {
        if(!AiMmoCoordinationBinding::Valid(r,s.wall)||r.command!="do follow"||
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
