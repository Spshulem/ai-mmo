#pragma once
#include "AiMmoDungeonEncounterTransport.h"
#include "AiMmoDungeonEncounterMailbox.h"
#include "AiMmoDungeonEncounterGate.h"
#include "AiMmoDungeonEncounterImpact.h"
#include <cmath>
#include <sstream>
#include <iomanip>
#include "Creature.h"
#include "Map.h"
#include "LootMgr.h"

namespace LuaPlayer
{
// Copied own-corpse facts only. Defeat is not loot consent, inventory custody,
// an encounter renewal, or permission to open/roll/store any item.
inline void PushSoulDungeonLootObservation(lua_State* L,Player* p,
    AiMmoDungeonEncounterAuthority::Mailbox::NativeDefeat const& defeat)
{
    using namespace AiMmoDungeonEncounterAuthority;
    auto const& r=defeat.request;auto now=AiMmoContinuousDuel::Now();
    auto* group=p->GetGroup();auto* map=p->GetMap();
    auto actor=p->soulEncounterMail.ReadActor();Member const* own=nullptr;
    for(auto const& member:r.roster)if(member.body==r.body)own=&member;
    auto* flag=std::getenv("AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED");
    if(!Enabled()||!flag||std::string(flag)!="1"||now<defeat.observed||now-defeat.observed>30000||
        !actor||!own||p->GetGUID().GetCounter()!=r.body||actor->boot!=r.boot||
        actor->nativeGeneration!=p->soulChatAuthority.Generation()||actor->nativeGeneration!=own->nativeGeneration||
        actor->actorGeneration!=own->actorGeneration||NativeBoot()!=r.boot||!p->IsAlive()||!p->IsInWorld()||
        p->IsDuringRemoveFromWorld()||p->IsBeingTeleported()||
        p->IsInFlight()||p->GetTradeData()||p->GetLootGUID()||!p->GetSession()||!p->GetSession()->IsBot()||
        !map||!map->IsDungeon()||p->GetMapId()!=r.map||p->GetInstanceId()!=r.instance||p->GetPhaseMask()!=r.phase||
        p->GetSession()->isLogingOut()||!group||!group->isLFGGroup()||group->isRaidGroup()||group->isBGGroup()||
        group->isBFGroup()||group->GetGUID().GetCounter()!=r.group||group->GetMembersCount()!=5)return;
    std::set<uint32_t> bodies;
    for(auto const& m:group->GetMemberSlots())if(!m.guid.IsPlayer()||!AiMmoContinuousDuel::Selected(m.guid.GetCounter())||
        !bodies.insert(m.guid.GetCounter()).second)return;
    unsigned i=0;for(auto body:bodies)if(i>=5||r.roster[i++].body!=body)return;
    if(i!=5)return;
    auto* corpse=map->GetCreature(ObjectGuid(r.targetGuid));
    if(!corpse||corpse->IsAlive()||!corpse->IsInWorld()||corpse->GetEntry()!=r.targetEntry||
        corpse->GetPhaseMask()!=r.targetPhase||corpse->IsPet()||!corpse->GetOwnerGUID().IsEmpty()||
        !corpse->GetCharmerGUID().IsEmpty()||p->GetDistance(corpse)>60||!p->IsWithinLOSInMap(corpse))return;
    lua_newtable(L);
    auto number=[L](char const* key,uint64_t n){lua_pushnumber(L,n);lua_setfield(L,-2,key);};
    auto bit=[L](char const* key,bool b){lua_pushboolean(L,b);lua_setfield(L,-2,key);};
    auto string=[L](char const* key,std::string const& s){lua_pushstring(L,s.c_str());lua_setfield(L,-2,key);};
    string("evidence_source","native_attributed_corpse_loot");string("defeat_action_id",defeat.action);
    std::ostringstream hex;hex<<std::hex<<std::setfill('0')<<std::setw(16)<<r.targetGuid;
    string("target_guid",hex.str());number("target_entry",r.targetEntry);number("observed_at_ms",now);
    number("map_id",r.map);number("instance_id",r.instance);number("group_guid",r.group);
    number("phase_mask",r.phase);number("target_phase_mask",r.targetPhase);number("loot_method",group->GetLootMethod());
    lua_pushnumber(L,p->GetDistance(corpse));lua_setfield(L,-2,"distance_yards");
    bit("native_loot_allowed",p->isAllowedToLoot(corpse));number("copper_available",corpse->loot.gold);
    bit("actor_in_combat",p->IsInCombat());
    bit("execution_available",false);bit("custody_observed",false);bit("inventory_capacity_verified",false);
    lua_newtable(L);unsigned added=0;
    // Ordinary corpse slots only. Quest/FFA per-player views and loot rolls
    // require their own adapter; do not allocate them while observing.
    for(unsigned slot=0;slot<corpse->loot.items.size()&&slot<16;++slot){
        auto const& item=corpse->loot.items[slot];
        if(item.is_looted||item.freeforall||item.needs_quest||!item.count||!item.AllowedForPlayer(p,corpse->GetGUID()))continue;
        lua_newtable(L);number("slot",slot);number("item_id",item.itemid);number("count",item.count);
        bit("blocked_by_native_distribution",item.is_blocked);lua_rawseti(L,-2,++added);
    }
    lua_setfield(L,-2,"items");lua_setfield(L,-2,"loot_observation");
}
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
// Fresh owner-thread copy of this body's own attributed defeat. No peer kill
// may become an offer, and an unavailable observation returns nil, not a
// partially populated identity that could mask newer contradictory facts.
inline int ReadSoulDungeonLoot(lua_State* L,Player* p)
{
    auto defeat=p?p->soulEncounterMail.ReadNativeDefeat():std::nullopt;
    if(!defeat){lua_pushnil(L);return 1;}
    auto const& r=defeat->request;
    AiMmoDungeonEncounterAuthority::Member const* own=nullptr;
    for(auto const& m:r.roster)if(m.body==r.body)own=&m;
    if(!own){lua_pushnil(L);return 1;}
    lua_newtable(L);PushSoulDungeonLootObservation(L,p,*defeat);
    lua_getfield(L,-1,"loot_observation");bool available=lua_istable(L,-1);lua_pop(L,1);
    if(!available){lua_pop(L,1);lua_pushnil(L);return 1;}
    auto number=[L](char const* key,uint64_t n){lua_pushnumber(L,n);lua_setfield(L,-2,key);};
    auto string=[L](char const* key,std::string const& s){lua_pushstring(L,s.c_str());lua_setfield(L,-2,key);};
    number("character_guid",own->body);number("native_generation",own->nativeGeneration);
    number("actor_generation",own->actorGeneration);string("encounter_id",r.run);string("dispatch_id",r.dispatch);
    string("defeat_lease_id",own->lease);string("defeat_action_id",defeat->action);
    number("defeat_observed_at_ms",defeat->observed);
    lua_newtable(L);unsigned i=0;
    for(auto const& m:r.roster){lua_pushnumber(L,m.body);lua_rawseti(L,-2,++i);}
    lua_setfield(L,-2,"member_character_guids");return 1;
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
inline int SubmitSoulDungeonCastAction(lua_State* L,Player* p)
{
    using namespace AiMmoDungeonEncounterAuthority;Request r;
    auto id=ALE::CHECKVAL<std::string>(L,3);double expires=ALE::CHECKVAL<double>(L,4),spell=ALE::CHECKVAL<double>(L,5);
    uint64_t recipient=0;auto guid=ALE::CHECKVAL<std::string>(L,6);bool heal=ALE::CHECKVAL<bool>(L,7);
    bool queued=Enabled()&&DecodeSoulEncounter(L,p,r)&&std::isfinite(expires)&&expires>0&&expires<=9007199254740991.0&&
        std::floor(expires)==expires&&std::isfinite(spell)&&spell>0&&spell<=4294967295.0&&std::floor(spell)==spell&&
        AiMmoDungeonEncounterTransport::HexGuid(guid,recipient)&&
        p->soulEncounterMail.SubmitCast(r,id,uint32_t(spell),recipient,heal,uint64_t(expires),AiMmoContinuousDuel::Now());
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
    auto defeat=p->soulEncounterMail.ReadNativeDefeat();
    lua_pushboolean(L,bool(defeat));lua_setfield(L,-2,"target_defeat_observed");
    if(defeat){
        string("defeat_evidence_source","native_unit_kill_action");string("defeat_action_id",defeat->action);
        number("defeat_spell_id",defeat->spell);number("defeat_observed_at_ms",defeat->observed);
        std::ostringstream hex;hex<<std::hex<<std::setfill('0')<<std::setw(16)<<defeat->request.targetGuid;
        string("defeat_target_guid",hex.str());number("defeat_target_entry",defeat->request.targetEntry);
        PushSoulDungeonLootObservation(L,p,*defeat);
    }
    auto action=p->soulEncounterMail.ReadMelee();
    if(action){string("melee_action_id",action->id);lua_pushboolean(L,!action->spent&&action->expires>AiMmoContinuousDuel::Now());lua_setfield(L,-2,"melee_action_pending");}
    auto* target=p->GetMap()?p->GetMap()->GetCreature(ObjectGuid(view->request.targetGuid)):nullptr;
    auto approach=p->soulEncounterMail.ReadApproach();
    auto cast=p->soulEncounterMail.ReadCast();
    lua_pushboolean(L,cast&&(cast->executing||(!cast->spent&&cast->expires>AiMmoContinuousDuel::Now())));lua_setfield(L,-2,"cast_action_pending");
    auto offer=p->soulEncounterMail.ReadCastOffer();
    bool castReady=offer&&offer->observed<=AiMmoContinuousDuel::Now()&&AiMmoContinuousDuel::Now()-offer->observed<=5000;
    lua_pushboolean(L,castReady);lua_setfield(L,-2,"cast_ready");
    if(castReady){
        number("cast_spell_id",offer->spell);std::ostringstream hex;hex<<std::hex<<std::setfill('0')<<std::setw(16)<<offer->recipient;
        string("cast_recipient_guid",hex.str());lua_pushboolean(L,offer->heal);lua_setfield(L,-2,"cast_heal");
    }
    lua_pushboolean(L,approach&&(approach->executing||(!approach->spent&&approach->expires>AiMmoContinuousDuel::Now())));lua_setfield(L,-2,"approach_action_pending");
    lua_pushboolean(L,target&&target->IsAlive()&&p->GetDistance(target)<=60.0f&&
        !AiMmoDungeonEncounterAuthority::ApproachReached(p,target,view->request));lua_setfield(L,-2,"approach_needed");
    lua_pushboolean(L,target&&p->IsWithinMeleeRange(target)&&p->isAttackReady(BASE_ATTACK));lua_setfield(L,-2,"melee_ready");
    lua_pushboolean(L,false);lua_setfield(L,-2,"gameplay_completion_observed");return 1;
}
}
