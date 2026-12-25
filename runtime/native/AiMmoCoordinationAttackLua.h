#pragma once
#include "AiMmoCoordinationAttackNative.h"

namespace AiMmoCoordinationAttack
{
inline void BeginNative(Player* bot,Player* peer,AiMmoCoordinationBinding::Request const& r)
{
    auto* prior=bot?bot->GetVictim():nullptr;
    bool scope=ActorScope(bot,peer,r);
    std::lock_guard<std::mutex> lock(mutex);
    ledger.Begin(r,AiMmoContinuousDuel::Now(),AiMmoSpellCompletion::ClockNow(),
        prior?prior->GetGUID().GetRawValue():0,scope);
}
inline void DispatchedNative(AiMmoCoordinationBinding::Request const& r,bool succeeded)
{
    std::lock_guard<std::mutex> lock(mutex);
    if(auto* track=ledger.Get(r.body,r.generation,r.decision))track->Dispatched(succeeded);
}
}
namespace LuaUnit
{
inline int ReadSoulCoordinationAttack(lua_State* L,Unit* unit)
{
    auto* bot=unit?unit->ToPlayer():nullptr;auto* peer=ALE::CHECKOBJ<Player>(L,2);
    auto id=ALE::CHECKVAL<std::string>(L,3);
    if(!bot||!peer||!AiMmoContinuousDuel::Selected(bot->GetGUID().GetCounter())){lua_pushnil(L);return 1;}
    std::optional<AiMmoCoordinationAttack::Receipt> receipt;
    {std::lock_guard<std::mutex> lock(AiMmoCoordinationAttack::mutex);
        if(auto* track=AiMmoCoordinationAttack::ledger.Get(bot->GetGUID().GetCounter(),bot->soulChatAuthority.Generation(),id))
            receipt=track->Read();}
    if(!receipt||!AiMmoCoordinationAttack::ActorScope(bot,peer,receipt->request)||
        AiMmoContinuousDuel::Now()>receipt->impact.wall+300000){lua_pushnil(L);return 1;}
    auto const& w=*receipt;auto const& r=w.request;auto const& hit=w.impact;
    lua_newtable(L);
    auto number=[&](char const* k,uint64_t v){lua_pushnumber(L,v);lua_setfield(L,-2,k);};
    auto text=[&](char const* k,std::string const& v){lua_pushstring(L,v.c_str());lua_setfield(L,-2,k);};
    text("format","native-consented-target-damage-v1");text("decision_id",r.decision);text("boot_id",r.boot);
    text("snapshot",r.snapshot);number("character_guid",r.body);number("player_guid",r.peer);
    number("native_generation",r.generation);number("peer_native_generation",r.peerGeneration);
    text("target_guid",std::to_string(r.target));number("observed_at_ms",r.observed);number("expires_at_ms",r.expires);
    number("started_at_ms",w.started);number("damage_at_ms",hit.wall);number("impact_elapsed_ms",w.elapsed);
    number("health_before",hit.healthBefore);number("health_after",hit.healthAfter);number("damage",hit.damage);
    text("source",hit.weapon?"native_weapon_health_loss":"native_new_spell_health_loss");
    number("spell_id",hit.spell);number("cast_after_dispatch_ms",w.castAfterDispatch);
    return 1;
}
}
