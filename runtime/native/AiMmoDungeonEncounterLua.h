#pragma once
#include "AiMmoDungeonEncounterTransport.h"
#include "AiMmoDungeonEncounterMailbox.h"
#include "AiMmoDungeonEncounterGate.h"
#include "AiMmoDungeonEncounterImpact.h"
#include <cmath>
#include "Creature.h"
#include "Map.h"

namespace LuaPlayer
{
inline int BindSoulDungeonEncounterActor(lua_State* L,Player* p)
{
    using namespace AiMmoDungeonEncounterAuthority;
    auto boot=ALE::CHECKVAL<std::string>(L,2);double epoch=ALE::CHECKVAL<double>(L,3);
    bool bound=p&&AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter())&&AiMmoContinuousDuel::BootMatches(boot)&&
        std::isfinite(epoch)&&epoch>=0&&epoch<=9007199254740991.0&&std::floor(epoch)==epoch&&
        p->soulEncounterMail.BindActor({boot,p->soulChatAuthority.Generation(),uint64_t(epoch)},
            [](Request const& r){NativeGate().Withdraw(r);});
    ALE::Push(L,bound);return 1;
}
inline bool DecodeSoulEncounter(lua_State* L,Player* p,AiMmoDungeonEncounterAuthority::Request& r)
{
    return p&&AiMmoDungeonEncounterTransport::Decode(ALE::CHECKVAL<std::string>(L,2),p->GetGUID().GetCounter(),
        AiMmoContinuousDuel::Now(),AiMmoContinuousDuel::Selected,r);
}
inline int SubmitSoulDungeonEncounter(lua_State* L,Player* p)
{
    using namespace AiMmoDungeonEncounterAuthority;Request r;
    bool accepted=Enabled()&&DecodeSoulEncounter(L,p,r)&&p->soulEncounterMail.Submit(r,AiMmoContinuousDuel::Now(),
        p->GetGUID().GetCounter(),p->soulChatAuthority.Generation(),NativeBoot(),AiMmoContinuousDuel::Selected);
    ALE::Push(L,accepted);return 1; // queued values, not native admission
}
inline int AcknowledgeSoulDungeonEncounterConsume(lua_State* L,Player* p)
{
    using namespace AiMmoDungeonEncounterAuthority;Request r;
    bool accepted=Enabled()&&DecodeSoulEncounter(L,p,r)&&p->soulEncounterMail.Acknowledge(r,
        p->soulChatAuthority.Generation(),ALE::CHECKVAL<bool>(L,3),[](Request const& exact){NativeGate().Withdraw(exact);});
    ALE::Push(L,accepted);return 1;
}
inline int CancelSoulDungeonEncounter(lua_State* L,Player* p)
{
    using namespace AiMmoDungeonEncounterAuthority;
    // Cancellation remains possible after deadline. Read the stored immutable
    // request, not a decoder that rejects expired requests; verify the lease.
    auto view=p->soulEncounterMail.Read();auto lease=ALE::CHECKVAL<std::string>(L,2);bool cancelled=false;
    if(view)for(auto const& m:view->request.roster)if(m.body==p->GetGUID().GetCounter()&&m.lease==lease)
        cancelled=p->soulEncounterMail.Cancel(view->request,p->soulChatAuthority.Generation(),
            [](Request const& r){NativeGate().Withdraw(r);});
    ALE::Push(L,cancelled);return 1;
}
inline int SubmitSoulDungeonMeleeAction(lua_State* L,Player* p)
{
    using namespace AiMmoDungeonEncounterAuthority;Request r;
    auto id=ALE::CHECKVAL<std::string>(L,3);double expires=ALE::CHECKVAL<double>(L,4);
    bool queued=Enabled()&&DecodeSoulEncounter(L,p,r)&&std::isfinite(expires)&&expires>0&&
        expires<=9007199254740991.0&&std::floor(expires)==expires&&
        p->soulEncounterMail.SubmitMelee(r,id,uint64_t(expires),AiMmoContinuousDuel::Now());
    ALE::Push(L,queued);return 1;
}
inline int SubmitSoulDungeonApproachAction(lua_State* L,Player* p)
{
    using namespace AiMmoDungeonEncounterAuthority;Request r;
    auto id=ALE::CHECKVAL<std::string>(L,3);double expires=ALE::CHECKVAL<double>(L,4);
    bool queued=Enabled()&&DecodeSoulEncounter(L,p,r)&&std::isfinite(expires)&&expires>0&&
        expires<=9007199254740991.0&&std::floor(expires)==expires&&
        p->soulEncounterMail.SubmitApproach(r,id,uint64_t(expires),AiMmoContinuousDuel::Now());
    ALE::Push(L,queued);return 1;
}
inline int ReadSoulDungeonEncounter(lua_State* L,Player* p)
{
    auto view=p->soulEncounterMail.Read();auto lease=ALE::CHECKVAL<std::string>(L,2);
    if(!view){lua_pushnil(L);return 1;}
    AiMmoDungeonEncounterAuthority::Member const* own=nullptr;
    for(auto const& m:view->request.roster)if(m.body==p->GetGUID().GetCounter()&&m.lease==lease)own=&m;
    if(!own||own->nativeGeneration!=p->soulChatAuthority.Generation()){lua_pushnil(L);return 1;}
    lua_newtable(L);
    auto string=[L](char const* key,std::string const& v){lua_pushstring(L,v.c_str());lua_setfield(L,-2,key);};
    auto number=[L](char const* key,uint64_t v){lua_pushnumber(L,v);lua_setfield(L,-2,key);};
    string("lease_id",lease);string("boot_id",view->request.boot);string("encounter_id",view->request.run);
    string("dispatch_id",view->request.dispatch);string("phase",view->phase);string("reason",view->reason);
    string("evidence_source","native_encounter_owner_bridge");number("character_guid",own->body);
    number("native_generation",own->nativeGeneration);number("actor_generation",own->actorGeneration);
    number("expires_at_ms",view->request.expires);number("observed_at_ms",view->observed);
    auto action=p->soulEncounterMail.ReadMelee();
    if(action){string("melee_action_id",action->id);lua_pushboolean(L,!action->spent&&action->expires>AiMmoContinuousDuel::Now());lua_setfield(L,-2,"melee_action_pending");}
    auto* target=p->GetMap()?p->GetMap()->GetCreature(ObjectGuid(view->request.targetGuid)):nullptr;
    auto approach=p->soulEncounterMail.ReadApproach();
    lua_pushboolean(L,approach&&(approach->executing||(!approach->spent&&approach->expires>AiMmoContinuousDuel::Now())));lua_setfield(L,-2,"approach_action_pending");
    lua_pushboolean(L,target&&target->IsAlive()&&p->GetDistance(target)<=60.0f&&
        !AiMmoDungeonEncounterAuthority::ApproachReached(p,target,view->request));lua_setfield(L,-2,"approach_needed");
    lua_pushboolean(L,target&&p->IsWithinMeleeRange(target)&&p->isAttackReady(BASE_ATTACK));lua_setfield(L,-2,"melee_ready");
    lua_pushboolean(L,false);lua_setfield(L,-2,"gameplay_completion_observed");return 1;
}
}
