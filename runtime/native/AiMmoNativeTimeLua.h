#pragma once
#include "AiMmoNativeTime.h"
#include "AiMmoContinuousDuel.h"
#include "Playerbots.h"
namespace LuaPlayer
{
inline int ReadSoulNativeTime(lua_State* L,Player* p)
{
    auto* ai=p?GET_PLAYERBOT_AI(p):nullptr;
    if(!ai||ai->IsRealPlayer()||!p->GetSession()||!p->GetSession()->IsBot()||
        !AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter())){lua_pushnil(L);return 1;}
    std::string boot;{std::lock_guard<std::mutex> lock(AiMmoContinuousDuel::bootMutex);boot=AiMmoContinuousDuel::currentBoot;}
    auto rows=AiMmoNativeTime::Read(p->GetGUID().GetCounter(),boot,p->soulChatAuthority.Generation());
    lua_newtable(L);int index=0;
    for(auto const& r:rows){
        lua_newtable(L);
        auto number=[&](char const* key,uint64_t n){lua_pushnumber(L,n);lua_setfield(L,-2,key);};
        auto text=[&](char const* key,std::string const& t){lua_pushstring(L,t.c_str());lua_setfield(L,-2,key);};
        text("format","native-update-intervals-v4");text("boot_id",r.boot);number("character_guid",r.body);
        number("native_generation",r.generation);number("start_ms",r.start);number("end_ms",r.start+AiMmoNativeTime::Minute);
        number("online_ms",r.online);number("eligible_ms",r.eligible);number("productive_navigation_ms",r.productive);number("discarded_samples",r.discarded);
        number("productive_casting_ms",r.casting);
        number("productive_duel_casting_ms",r.duelCasting);
        number("productive_quest_casting_ms",r.questCasting);
        number("productive_melee_ms",r.melee);
        number("productive_duel_melee_ms",r.duelMelee);
        lua_newtable(L);int action=0;
        for(auto const& a:r.actions){
            lua_newtable(L);text("lease_id",a.lease);text("adapter",a.adapter);number("target_id",a.target);
            text("kind",a.kind);
            if(a.kind=="duel_cast"||a.kind=="duel_melee"){
                text("pair_id",a.pair);text("peer_lease_id",a.peerLease);number("peer_native_generation",a.peerGeneration);
            }
            if(a.kind=="quest_cast"||a.kind=="quest_melee"||a.kind=="duel_melee")
                text("execution_target_guid",std::to_string(a.enemy)); // Raw GUID can exceed JSON's safe integer range.
            number("expires_at_ms",a.expires);number("from_ms",a.from);number("to_ms",a.to);number("milliseconds",a.milliseconds);
            lua_rawseti(L,-2,++action);
        }
        lua_setfield(L,-2,"actions");lua_rawseti(L,-2,++index);
    }
    return 1;
}
}
