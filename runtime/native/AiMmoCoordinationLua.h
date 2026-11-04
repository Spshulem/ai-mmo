#pragma once
#include "AiMmoCoordinationNative.h"
#include "AiMmoCoordinationFollowLua.h"
#include "AiMmoCoordinationAttackLua.h"
#include "AiMmoCoordinationTime.h"
#include <cmath>

namespace LuaUnit
{
inline int ReadSoulCoordinationContext(lua_State* L,Unit* unit)
{
    auto* bot=unit?unit->ToPlayer():nullptr;
    auto* peer=ALE::CHECKOBJ<Player>(L,2);
    auto command=ALE::CHECKVAL<std::string>(L,3);
    bool scoped=bot&&AiMmoContinuousDuel::Selected(bot->GetGUID().GetCounter());
    auto r=AiMmoCoordinationNative::Capture(bot,peer,command);
    if(r){ALE::Push(L,r->snapshot);lua_pushnumber(L,r->observed);}
    else{lua_pushnil(L);lua_pushnil(L);}
    ALE::Push(L,scoped);return 3;
}
inline int IssueSoulCoordinationCommand(lua_State* L,Unit* unit)
{
    auto* bot=unit?unit->ToPlayer():nullptr;
    auto* peer=ALE::CHECKOBJ<Player>(L,2);
    auto command=ALE::CHECKVAL<std::string>(L,3),id=ALE::CHECKVAL<std::string>(L,4);
    auto snapshot=ALE::CHECKVAL<std::string>(L,5);
    auto observedRaw=ALE::CHECKVAL<double>(L,6),expiresRaw=ALE::CHECKVAL<double>(L,7);
    if(!std::isfinite(observedRaw)||observedRaw<=0||observedRaw>9007199254740991.0||std::floor(observedRaw)!=observedRaw||
       !std::isfinite(expiresRaw)||expiresRaw<=0||expiresRaw>9007199254740991.0||std::floor(expiresRaw)!=expiresRaw)
    {ALE::Push(L,false);return 1;}
    auto observed=static_cast<uint64_t>(observedRaw),expires=static_cast<uint64_t>(expiresRaw);
    auto r=AiMmoCoordinationNative::Capture(bot,peer,command);
    if(!r || r->snapshot!=snapshot){ALE::Push(L,false);return 1;}
    r->decision=id;r->observed=observed;r->expires=expires;
    AiMmoCoordinationBinding::Dispatch dispatch(*r,AiMmoContinuousDuel::Now(),true);
    if(!dispatch.Admitted()){ALE::Push(L,false);return 1;}
    // Preserve self-command routing and the separate native chat gate. Never
    // forge a whisper from the human, reassign the master, or open a permit.
    AiMmoCoordinationFollow::BeginNative(bot,peer,*r);
    AiMmoCoordinationAttack::BeginNative(bot,peer,*r);
    auto originalMotion=bot->movespline?bot->movespline->GetId():0;
    {std::lock_guard<std::mutex> lock(AiMmoCoordinationTime::mutex);
        AiMmoCoordinationTime::ledger.Begin(*r,AiMmoContinuousDuel::Now());}
    bot->Whisper(command,LANG_UNIVERSAL,bot);
    {std::lock_guard<std::mutex> lock(AiMmoCoordinationTime::mutex);
        AiMmoCoordinationTime::ledger.Returned(*r,originalMotion,AiMmoContinuousDuel::Now(),dispatch.Succeeded());}
    AiMmoCoordinationFollow::DispatchedNative(*r,dispatch.Succeeded());
    AiMmoCoordinationAttack::DispatchedNative(*r,dispatch.Succeeded());
    // This is a native action return only, NOT physical completion evidence.
    ALE::Push(L,dispatch.Succeeded());return 1;
}
}
