#pragma once
#include "AiMmoCoordinationFollow.h"
#include "AiMmoCoordinationNative.h"
#include "MoveSpline.h"
#include "MotionMaster.h"
#include "TargetedMovementGenerator.h"

namespace AiMmoCoordinationFollow
{
inline Sample SampleBody(Player* bot,Player* peer,AiMmoCoordinationBinding::Request const& r)
{
    Sample s;s.wall=AiMmoContinuousDuel::Now();
    s.steady=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
    auto current=AiMmoCoordinationNative::Capture(bot,peer,"do follow");
    s.scope=current&&current->snapshot==r.snapshot;
    if(!s.scope)return s;
    s.x=bot->GetPositionX();s.y=bot->GetPositionY();s.z=bot->GetPositionZ();
    s.px=peer->GetPositionX();s.py=peer->GetPositionY();s.pz=peer->GetPositionZ();
    // ServerFacade::GetChaseTarget intentionally returns null for FOLLOW.
    // Read the actual player follow generator after checking its native type.
    auto* generator=bot->GetMotionMaster()->top();
    auto* target=generator&&generator->GetMovementGeneratorType()==FOLLOW_MOTION_TYPE?
        static_cast<FollowMovementGenerator<Player> const*>(generator)->GetTarget():nullptr;
    s.following=target&&target->GetGUID()==peer->GetGUID();
    if(bot->movespline){s.motion=bot->movespline->GetId();s.progress=std::max<int32>(0,bot->movespline->timePassed());s.finalized=bot->movespline->Finalized();}
    return s;
}
inline void BeginNative(Player* bot,Player* peer,AiMmoCoordinationBinding::Request const& r)
{
    if(r.command!="do follow")return;
    auto s=SampleBody(bot,peer,r);std::lock_guard<std::mutex> lock(mutex);ledger.Begin(r,s);
}
inline void DispatchedNative(AiMmoCoordinationBinding::Request const& r,bool succeeded)
{
    std::lock_guard<std::mutex> lock(mutex);
    if(auto* track=ledger.Get(r.body,r.generation,r.decision))track->Dispatched(succeeded);
}
}
namespace LuaUnit
{
inline int ReadSoulCoordinationFollow(lua_State* L,Unit* unit)
{
    auto* bot=unit?unit->ToPlayer():nullptr;auto* peer=ALE::CHECKOBJ<Player>(L,2);
    auto id=ALE::CHECKVAL<std::string>(L,3);
    if(!bot||!peer||!AiMmoContinuousDuel::Selected(bot->GetGUID().GetCounter())){lua_pushnil(L);return 1;}
    std::optional<AiMmoCoordinationFollow::Receipt> receipt;
    {
        std::lock_guard<std::mutex> lock(AiMmoCoordinationFollow::mutex);
        auto* track=AiMmoCoordinationFollow::ledger.Get(bot->GetGUID().GetCounter(),bot->soulChatAuthority.Generation(),id);
        if(track){auto s=AiMmoCoordinationFollow::SampleBody(bot,peer,track->Request());
            track->Observe(s);if(s.scope)receipt=track->Read();}
    }
    if(!receipt){lua_pushnil(L);return 1;}
    auto const& w=*receipt;auto const& r=w.request;
    lua_newtable(L);
    auto number=[&](char const* k,double v){lua_pushnumber(L,v);lua_setfield(L,-2,k);};
    auto text=[&](char const* k,std::string const& v){lua_pushstring(L,v.c_str());lua_setfield(L,-2,k);};
    text("format","native-consented-follow-arrival-v1");text("decision_id",r.decision);text("boot_id",r.boot);
    text("snapshot",r.snapshot);number("character_guid",r.body);number("player_guid",r.peer);
    number("native_generation",r.generation);number("peer_native_generation",r.peerGeneration);
    text("target_guid",std::to_string(r.target));number("observed_at_ms",r.observed);number("expires_at_ms",r.expires);
    number("started_at_ms",w.start.wall);number("arrived_at_ms",w.finish.wall);
    number("initial_distance",AiMmoCoordinationFollow::Gap(w.start));number("final_distance",AiMmoCoordinationFollow::Gap(w.finish));
    number("actor_displacement",w.displacement);number("spline_id",w.finish.motion);
    return 1;
}
}
