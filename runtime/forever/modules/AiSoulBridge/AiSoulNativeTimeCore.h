// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulNativeTimeCore - engine-free native update-interval ledger of the
// native time family (F5), ported one-to-one from the 3.3.5 header
// runtime/native/AiMmoNativeTime.h (namespace AiMmoNativeTime ->
// AiSoul::NativeTime). Every credit rule, bound and bucket is unchanged so
// both realms emit the same native-update-intervals-v5 rows.
//
// AiSoulNativeTime.cpp captures samples from the PlayerbotV2 per-bot tick
// (runtime/forever/patches/0004) and melee impacts from the damage observer.
// tests/native-time.test.cpp builds this file standalone.

#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <deque>
#include <map>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

// Observation only. No command, consent, lease admission, renewal or retirement.
// These are conservative bounded native update intervals, never uptime or a
// promise of completed gameplay. Missing frames remain uncovered time.
namespace AiSoul::NativeTime
{
constexpr uint64_t Minute = 60000, MaxGap = 1000, MaxMeleeSpan = 5000;
struct Sample
{
    std::string boot, lease, adapter;
    std::string pair,peerLease;
    uint64_t peerGeneration=0;
    uint64_t wall=0, steady=0, generation=0, expires=0, target=0, motion=0, progress=0;
    uint64_t cast=0,spell=0,remaining=0;
    uint64_t enemy=0;
    uint32_t body=0, map=0, phase=0;
    bool online=false, eligible=false, moving=false,casting=false,melee=false;
    double x=0,y=0,z=0,distance=0,dx=0,dy=0,dz=0;
    std::string decision,snapshot;
    uint64_t observed=0,dispatched=0;
};
struct Action
{
    std::string lease,adapter;
    uint64_t target=0,expires=0,from=0,to=0,milliseconds=0;
    std::string kind;
    std::string pair,peerLease;
    uint64_t peerGeneration=0;
    uint64_t enemy=0;
    std::string decision,snapshot;
    uint64_t observed=0,dispatched=0;
};
struct Bucket
{
    std::string boot;
    uint64_t generation=0,start=0,online=0,eligible=0,productive=0,discarded=0;
    uint64_t casting=0,duelCasting=0,questCasting=0,melee=0,duelMelee=0;
    uint64_t follow=0;
    uint32_t body=0;
    std::vector<Action> actions;
};
class Ledger
{
    Sample previous;
    Bucket current;
    std::deque<Bucket> completed;
    bool initialized=false;
    uint64_t hitWall=0,hitSteady=0,hitSerial=0,seenHit=0,meleeFrom=0,meleeDuration=0;
    static bool SameAuthority(Sample const& a,Sample const& b)
    {
        return a.boot==b.boot&&a.body==b.body&&a.generation==b.generation&&a.lease==b.lease&&
            a.adapter==b.adapter&&a.target==b.target&&a.expires==b.expires&&a.enemy==b.enemy&&
            a.map==b.map&&a.phase==b.phase&&a.pair==b.pair&&a.peerLease==b.peerLease&&a.peerGeneration==b.peerGeneration&&
            a.decision==b.decision&&a.snapshot==b.snapshot&&a.observed==b.observed&&a.dispatched==b.dispatched;
    }
    bool AddAction(Sample const& s,std::string const& kind,uint64_t from,uint64_t to,uint64_t duration)
    {
        if(!duration||to<=from||duration>to-from)return false;
        auto found=std::find_if(current.actions.begin(),current.actions.end(),[&](Action const& a){
            return a.lease==s.lease&&a.adapter==s.adapter&&a.target==s.target&&a.expires==s.expires&&a.kind==kind&&
                a.pair==s.pair&&a.peerLease==s.peerLease&&a.peerGeneration==s.peerGeneration&&a.enemy==s.enemy&&
                a.decision==s.decision&&a.snapshot==s.snapshot&&a.observed==s.observed&&a.dispatched==s.dispatched;});
        if(found==current.actions.end()&&current.actions.size()<16){
            current.actions.push_back({s.lease,s.adapter,s.target,s.expires,from,to,0,kind,
                s.pair,s.peerLease,s.peerGeneration,s.enemy,s.decision,s.snapshot,s.observed,s.dispatched});
            found=std::prev(current.actions.end());
        }
        if(found==current.actions.end()){current.discarded++;return false;}
        found->to=to;found->milliseconds+=duration;return true;
    }
public:
    // Impact hooks can observe only a recent, already scoped native update.
    // The returned token grants no attack authority. No cooldown is measured.
    std::optional<Sample> MeleeScope(uint32_t body,uint64_t generation,uint64_t enemy,uint64_t now) const
    {
        if(!initialized||!previous.melee||!previous.online||!previous.eligible||previous.moving||previous.casting||
            previous.body!=body||previous.generation!=generation||!enemy||previous.enemy!=enemy||
            previous.lease.empty()||!previous.target||now<previous.wall||now-previous.wall>MaxGap||now>=previous.expires)
            return {};
        return previous;
    }
    bool RecordMeleeImpact(Sample const& token,uint64_t wall,uint64_t steady,uint64_t damage)
    {
        if(!damage||!MeleeScope(token.body,token.generation,token.enemy,wall)||!SameAuthority(token,previous)||
            steady<previous.steady||steady-previous.steady>MaxGap||wall<hitWall||steady<hitSteady)return false;
        hitWall=wall;hitSteady=steady;++hitSerial;return true;
    }
    void Observe(Sample const& s,uint32_t elapsed)
    {
        if(!s.body||!s.generation||s.boot.empty()||!s.wall||!s.steady)return;
        bool same=initialized&&s.boot==previous.boot&&s.body==previous.body&&s.generation==previous.generation;
        auto start=s.wall/Minute*Minute;
        if(!same){completed.clear();current={};initialized=true;hitWall=hitSteady=hitSerial=seenHit=meleeFrom=meleeDuration=0;}
        if(current.start && start>current.start && same){
            completed.push_back(current);if(completed.size()>16)completed.pop_front();current={};meleeFrom=meleeDuration=0;
        }
        // Backwards wall time must never mutate a previously completed bucket.
        if(same && s.wall<=previous.wall){previous.online=false;previous.eligible=false;meleeFrom=meleeDuration=0;return;}
        if(!current.start){current.boot=s.boot;current.body=s.body;current.generation=s.generation;current.start=start;}
        uint64_t dt=same&&s.steady>previous.steady?s.steady-previous.steady:0;
        uint64_t dw=same&&s.wall>previous.wall?s.wall-previous.wall:0;
        bool continuous=dt>0&&dt<=MaxGap&&dw>0&&dw<=MaxGap&&elapsed>0&&elapsed<=MaxGap&&
            std::abs(double(dt)-double(dw))<=25 && previous.wall>=current.start && start==current.start;
        if(!continuous){current.discarded++;previous=s;meleeFrom=meleeDuration=0;seenHit=hitSerial;return;}
        // Never extrapolate beyond either native elapsed or monotonic duration.
        uint64_t duration=std::min<uint64_t>(std::min(dt,dw),elapsed);
        if(s.online&&previous.online)current.online+=duration;
        bool eligible=s.online&&previous.online&&s.eligible&&previous.eligible&&
            s.map==previous.map&&s.phase==previous.phase;
        if(eligible)current.eligible+=duration;
        bool follow=s.adapter=="coordination"&&s.lease.empty()&&!s.decision.empty()&&!s.snapshot.empty()&&s.peerGeneration&&
            s.observed&&s.dispatched>=s.observed&&previous.wall>=s.dispatched&&s.wall<s.observed+60000&&
            s.expires>s.dispatched&&s.expires-s.dispatched<=45000&&SameAuthority(s,previous);
        bool bound=eligible&&(!s.lease.empty()||follow)&&s.lease==previous.lease&&s.adapter==previous.adapter&&
            s.target&&s.target==previous.target&&s.expires==previous.expires&&s.wall<s.expires&&
            s.dx==previous.dx&&s.dy==previous.dy&&s.dz==previous.dz;
        double displacement=std::sqrt(std::pow(s.x-previous.x,2)+std::pow(s.y-previous.y,2)+std::pow(s.z-previous.z,2));
        bool navigation=bound&&(s.adapter=="quest"||s.adapter=="gather"||follow)&&!s.melee&&!previous.melee&&!s.casting&&!previous.casting&&s.moving&&previous.moving&&s.motion&&s.motion==previous.motion&&
            s.progress>previous.progress&&s.progress-previous.progress<=MaxGap&&
            std::isfinite(displacement)&&displacement>0.001&&displacement<=20.0*duration/1000.0&&
            std::isfinite(s.distance)&&std::isfinite(previous.distance)&&s.distance>=0&&s.distance+0.001<previous.distance;
        // Same native Spell observation, not just the same spell ID. Only a
        // decreasing real cast timer credits time; replacements, pushback,
        // cancelled/finalized casts and skipped frames cannot invent duration.
        bool duel=s.adapter=="duel"&&!s.pair.empty()&&!s.peerLease.empty()&&s.peerLease!=s.lease&&
            s.peerGeneration&&s.pair==previous.pair&&s.peerLease==previous.peerLease&&s.peerGeneration==previous.peerGeneration;
        bool questCast=s.adapter=="quest"&&s.enemy&&s.enemy==previous.enemy;
        bool casting=bound&&(s.adapter=="gather"||duel||questCast)&&s.casting&&previous.casting&&
            !s.moving&&!previous.moving&&s.cast&&s.cast==previous.cast&&
            s.spell&&s.spell==previous.spell&&s.remaining&&previous.remaining>s.remaining&&
            previous.remaining-s.remaining<=duration+25&&std::isfinite(displacement)&&displacement<=0.001;
        if(navigation||casting){
            std::string kind=casting?(duel?"duel_cast":questCast?"quest_cast":"gather_cast"):follow?"follow_navigation":"navigation";
            auto measured=std::min(duration,casting?previous.remaining-s.remaining:s.progress-previous.progress);
            if(AddAction(s,kind,previous.wall,s.wall,measured)){
                if(casting){current.casting+=measured;if(duel)current.duelCasting+=measured;if(questCast)current.questCasting+=measured;}
                else {current.productive+=measured;if(follow)current.follow+=measured;}
            }
        }
        bool melee=bound&&(s.adapter=="quest"||duel)&&s.melee&&previous.melee&&s.enemy&&
            SameAuthority(s,previous)&&!s.moving&&!previous.moving&&!s.casting&&!previous.casting&&
            std::isfinite(displacement)&&displacement<=0.001;
        bool newHit=hitSerial!=seenHit&&hitWall>=previous.wall&&hitWall<=s.wall&&
            hitSteady>=previous.steady&&hitSteady<=s.steady;
        if(!melee){meleeFrom=meleeDuration=0;}
        else {
            // Credit only continuously observed frames BETWEEN actual damaging
            // strikes. An isolated hit, idle cooldown, range/LOS loss, new target,
            // expired lease, skipped frame or missing closing hit earns no time.
            if(meleeFrom&&s.wall-meleeFrom>MaxMeleeSpan)meleeFrom=meleeDuration=0;
            if(newHit){
                uint64_t tail=s.wall-hitWall;
                uint64_t measured=meleeDuration+(duration>tail?duration-tail:0);
                if(meleeFrom&&AddAction(s,duel?"duel_melee":"quest_melee",meleeFrom,hitWall,measured)){
                    current.melee+=measured;if(duel)current.duelMelee+=measured;
                }
                meleeFrom=s.wall;meleeDuration=0;
            }else if(meleeFrom)meleeDuration+=duration;
        }
        seenHit=hitSerial;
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
inline std::optional<Sample> MeleeScope(uint32_t body,uint64_t generation,uint64_t enemy,uint64_t now)
{
    std::lock_guard<std::mutex> lock(mutex);auto it=ledgers.find(body);
    return it==ledgers.end()?std::optional<Sample>{}:it->second.MeleeScope(body,generation,enemy,now);
}
inline void RecordMeleeImpact(Sample const& token,uint64_t wall,uint64_t steady,uint64_t damage)
{
    std::lock_guard<std::mutex> lock(mutex);auto it=ledgers.find(token.body);
    if(it!=ledgers.end())it->second.RecordMeleeImpact(token,wall,steady,damage);
}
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
