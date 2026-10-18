#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <deque>
#include <map>
#include <mutex>
#include <string>
#include <vector>

// Observation only. No command, consent, lease admission, renewal or retirement.
// These are conservative bounded native update intervals, never uptime or a
// promise of completed gameplay. Missing frames remain uncovered time.
namespace AiMmoNativeTime
{
constexpr uint64_t Minute = 60000, MaxGap = 1000;
struct Sample
{
    std::string boot, lease, adapter;
    std::string pair,peerLease;
    uint64_t peerGeneration=0;
    uint64_t wall=0, steady=0, generation=0, expires=0, target=0, motion=0, progress=0;
    uint64_t cast=0,spell=0,remaining=0;
    uint32_t body=0, map=0, phase=0;
    bool online=false, eligible=false, moving=false,casting=false;
    double x=0,y=0,z=0,distance=0,dx=0,dy=0,dz=0;
};
struct Action
{
    std::string lease,adapter;
    uint64_t target=0,expires=0,from=0,to=0,milliseconds=0;
    std::string kind;
    std::string pair,peerLease;
    uint64_t peerGeneration=0;
};
struct Bucket
{
    std::string boot;
    uint64_t generation=0,start=0,online=0,eligible=0,productive=0,discarded=0;
    uint64_t casting=0,duelCasting=0;
    uint32_t body=0;
    std::vector<Action> actions;
};
class Ledger
{
    Sample previous;
    Bucket current;
    std::deque<Bucket> completed;
    bool initialized=false;
public:
    void Observe(Sample const& s,uint32_t elapsed)
    {
        if(!s.body||!s.generation||s.boot.empty()||!s.wall||!s.steady)return;
        bool same=initialized&&s.boot==previous.boot&&s.body==previous.body&&s.generation==previous.generation;
        auto start=s.wall/Minute*Minute;
        if(!same){completed.clear();current={};initialized=true;}
        if(current.start && start>current.start && same){
            completed.push_back(current);if(completed.size()>16)completed.pop_front();current={};
        }
        // Backwards wall time must never mutate a previously completed bucket.
        if(same && s.wall<=previous.wall){previous.online=false;previous.eligible=false;return;}
        if(!current.start){current.boot=s.boot;current.body=s.body;current.generation=s.generation;current.start=start;}
        uint64_t dt=same&&s.steady>previous.steady?s.steady-previous.steady:0;
        uint64_t dw=same&&s.wall>previous.wall?s.wall-previous.wall:0;
        bool continuous=dt>0&&dt<=MaxGap&&dw>0&&dw<=MaxGap&&elapsed>0&&elapsed<=MaxGap&&
            std::abs(double(dt)-double(dw))<=25 && previous.wall>=current.start && start==current.start;
        if(!continuous){current.discarded++;previous=s;return;}
        // Never extrapolate beyond either native elapsed or monotonic duration.
        uint64_t duration=std::min<uint64_t>(std::min(dt,dw),elapsed);
        if(s.online&&previous.online)current.online+=duration;
        bool eligible=s.online&&previous.online&&s.eligible&&previous.eligible&&
            s.map==previous.map&&s.phase==previous.phase;
        if(eligible)current.eligible+=duration;
        bool bound=eligible&&!s.lease.empty()&&s.lease==previous.lease&&s.adapter==previous.adapter&&
            s.target&&s.target==previous.target&&s.expires==previous.expires&&s.wall<s.expires&&
            s.dx==previous.dx&&s.dy==previous.dy&&s.dz==previous.dz;
        double displacement=std::sqrt(std::pow(s.x-previous.x,2)+std::pow(s.y-previous.y,2)+std::pow(s.z-previous.z,2));
        bool navigation=bound&&(s.adapter=="quest"||s.adapter=="gather")&&!s.casting&&!previous.casting&&s.moving&&previous.moving&&s.motion&&s.motion==previous.motion&&
            s.progress>previous.progress&&s.progress-previous.progress<=MaxGap&&
            std::isfinite(displacement)&&displacement>0.001&&displacement<=20.0*duration/1000.0&&
            std::isfinite(s.distance)&&std::isfinite(previous.distance)&&s.distance>=0&&s.distance+0.001<previous.distance;
        // Same native Spell observation, not just the same spell ID. Only a
        // decreasing real cast timer credits time; replacements, pushback,
        // cancelled/finalized casts and skipped frames cannot invent duration.
        bool duel=s.adapter=="duel"&&!s.pair.empty()&&!s.peerLease.empty()&&s.peerLease!=s.lease&&
            s.peerGeneration&&s.pair==previous.pair&&s.peerLease==previous.peerLease&&s.peerGeneration==previous.peerGeneration;
        bool casting=bound&&(s.adapter=="gather"||duel)&&s.casting&&previous.casting&&
            !s.moving&&!previous.moving&&s.cast&&s.cast==previous.cast&&
            s.spell&&s.spell==previous.spell&&s.remaining&&previous.remaining>s.remaining&&
            previous.remaining-s.remaining<=duration+25&&std::isfinite(displacement)&&displacement<=0.001;
        if(navigation||casting){
            std::string kind=casting?(duel?"duel_cast":"gather_cast"):"navigation";
            auto found=std::find_if(current.actions.begin(),current.actions.end(),[&](Action const& a){
                return a.lease==s.lease&&a.adapter==s.adapter&&a.target==s.target&&a.expires==s.expires&&a.kind==kind&&
                    a.pair==s.pair&&a.peerLease==s.peerLease&&a.peerGeneration==s.peerGeneration;});
            if(found==current.actions.end()&&current.actions.size()<16){
                current.actions.push_back({s.lease,s.adapter,s.target,s.expires,previous.wall,s.wall,0,kind,
                    s.pair,s.peerLease,s.peerGeneration});
                found=std::prev(current.actions.end());
            }
            if(found!=current.actions.end()){
                duration=std::min(duration,casting?previous.remaining-s.remaining:s.progress-previous.progress);
                found->to=s.wall;found->milliseconds+=duration;
                if(casting){current.casting+=duration;if(duel)current.duelCasting+=duration;}
                else current.productive+=duration;
            }else current.discarded++;
        }
        previous=s;
    }
    std::vector<Bucket> Read(std::string const& boot,uint64_t generation) const
    {
        if(!initialized||previous.boot!=boot||previous.generation!=generation)return {};
        return {completed.begin(),completed.end()};
    }
};
inline std::mutex mutex;
inline std::map<uint32_t,Ledger> ledgers;
inline void Observe(Sample const& s,uint32_t elapsed)
{
    std::lock_guard<std::mutex> lock(mutex);
    if(!ledgers.count(s.body)&&ledgers.size()>=100)return;
    ledgers[s.body].Observe(s,elapsed);
}
inline std::vector<Bucket> Read(uint32_t body,std::string const& boot,uint64_t generation)
{
    std::lock_guard<std::mutex> lock(mutex);auto it=ledgers.find(body);
    return it==ledgers.end()?std::vector<Bucket>{}:it->second.Read(boot,generation);
}
}
