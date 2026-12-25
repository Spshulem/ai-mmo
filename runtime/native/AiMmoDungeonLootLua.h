#pragma once
#include "AiMmoDungeonLootNative.h"
#include "Item.h"
#include <iomanip>
#include <sstream>
namespace LuaPlayer
{
inline int SubmitSoulDungeonLoot(lua_State* L,Player* p)
{
    AiMmoDungeonLoot::Request r;auto wire=ALE::CHECKVAL<std::string>(L,2);
    bool okay=p&&AiMmoDungeonLoot::Enabled()&&AiMmoDungeonLoot::Decode(wire,p->GetGUID().GetCounter(),
        AiMmoContinuousDuel::Now(),AiMmoContinuousDuel::Selected,r)&&AiMmoDungeonLoot::Scope(p,r)&&
        p->soulDungeonLoot.Submit(r,AiMmoContinuousDuel::Now(),AiMmoContinuousDuel::Selected);
    ALE::Push(L,okay);return 1; // queued only; normal storage runs on AI owner update
}
inline int CancelSoulDungeonLoot(lua_State* L,Player* p)
{
    if(p)p->soulDungeonLoot.Cancel(ALE::CHECKVAL<std::string>(L,2),AiMmoContinuousDuel::Now());
    return 0;
}
inline int ReadSoulDungeonLootReceipt(lua_State* L,Player* p)
{
    auto lease=ALE::CHECKVAL<std::string>(L,2);auto view=p?p->soulDungeonLoot.Read():std::nullopt;
    auto actor=p?p->soulEncounterMail.ReadActor():std::nullopt;
    if(!view||!actor||view->request.lease!=lease||view->request.body!=p->GetGUID().GetCounter()||
        !AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter())||!p->IsInWorld()||p->IsDuringRemoveFromWorld()||
        !p->GetSession()||!p->GetSession()->IsBot()||p->GetSession()->isLogingOut()||
        view->request.nativeGeneration!=p->soulChatAuthority.Generation()||actor->boot!=view->request.boot||
        actor->nativeGeneration!=view->request.nativeGeneration||actor->actorGeneration!=view->request.actorGeneration||
        AiMmoDungeonEncounterAuthority::NativeBoot()!=view->request.boot){lua_pushnil(L);return 1;}
    auto const& r=view->request;lua_newtable(L);
    auto string=[L](char const* key,std::string const& s){lua_pushstring(L,s.c_str());lua_setfield(L,-2,key);};
    auto number=[L](char const* key,uint64_t n){lua_pushnumber(L,n);lua_setfield(L,-2,key);};
    string("lease_id",r.lease);string("boot_id",r.boot);string("encounter_id",r.encounter);string("dispatch_id",r.dispatch);
    string("defeat_lease_id",r.defeatLease);string("defeat_action_id",r.action);
    string("phase",view->phase);string("reason",view->reason);string("evidence_source","native_corpse_inventory_acquisition");
    number("character_guid",r.body);number("native_generation",r.nativeGeneration);number("actor_generation",r.actorGeneration);
    number("defeat_observed_at_ms",r.defeatAt);number("expires_at_ms",r.expires);number("observed_at_ms",view->observed);
    number("map_id",r.map);number("instance_id",r.instance);number("group_guid",r.group);
    number("phase_mask",r.phase);number("target_phase_mask",r.targetPhase);number("target_entry",r.entry);
    std::ostringstream target;target<<std::hex<<std::setfill('0')<<std::setw(16)<<r.target;string("target_guid",target.str());
    number("loot_method",r.method);number("slot",r.slot);number("item_id",r.item);number("quantity",r.count);
    string("item_guid",std::to_string(view->itemGuid));
    lua_newtable(L);unsigned i=0;
    for(auto body:r.roster){lua_pushnumber(L,body);lua_rawseti(L,-2,++i);}
    lua_setfield(L,-2,"member_character_guids");
    auto* owned=view->itemGuid?p->GetItemByGuid(ObjectGuid(view->itemGuid)):nullptr;
    bool custody=view->phase=="completed"&&owned&&owned->GetEntry()==r.item&&owned->GetCount()>=r.count&&
        Player::IsInventoryPos(owned->GetBagSlot(),owned->GetSlot());
    lua_pushboolean(L,custody);lua_setfield(L,-2,"in_inventory");
    lua_pushboolean(L,view->itemGuid!=0);lua_setfield(L,-2,"custody_observed");
    lua_pushboolean(L,false);lua_setfield(L,-2,"dungeon_completion_observed");return 1;
}
}
