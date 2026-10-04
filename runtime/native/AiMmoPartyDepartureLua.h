#pragma once
#include "AiMmoPartyDepartureNative.h"
#include <cmath>
#include <sys/stat.h>

namespace LuaPlayer
{
inline int ReadSoulPartyDepartureObservation(lua_State* L, Player* p)
{
    if (!AiMmoPartyDeparture::Ready(p)) { lua_pushnil(L); return 1; }
    lua_newtable(L);
    auto number = [&](char const* key, double value) { lua_pushnumber(L,value); lua_setfield(L,-2,key); };
    number("character_guid",p->GetGUID().GetCounter()); number("native_generation",p->soulChatAuthority.Generation());
    number("group_guid",p->GetGroup()->GetGUID().GetCounter()); number("member_count",p->GetGroup()->GetMembersCount());
    number("map_id",p->GetMapId()); number("instance_id",p->GetInstanceId()); number("phase_mask",p->GetPhaseMask());
    lua_pushboolean(L,true); lua_setfield(L,-2,"execution_available");
    lua_pushboolean(L,p->GetGroup()->isLFGGroup()); lua_setfield(L,-2,"lfg_party");
    lua_pushboolean(L,p->GetGroup()->isLFGGroup()); lua_setfield(L,-2,"deserter_possible");
    lua_pushstring(L,"native_party_departure_opportunity"); lua_setfield(L,-2,"evidence_source"); return 1;
}
inline int ExecuteSoulPartyDeparture(lua_State* L, Player* p)
{
    AiMmoPartyDeparture::Request r;
    r.lease = ALE::CHECKVAL<std::string>(L,2); r.boot = ALE::CHECKVAL<std::string>(L,3);
    r.body = p->GetGUID().GetCounter(); r.group = ALE::CHECKVAL<uint32>(L,4);
    r.generation = ALE::CHECKVAL<uint64>(L,5); auto expiry = ALE::CHECKVAL<double>(L,6);
    r.map = ALE::CHECKVAL<uint32>(L,7); r.instance = ALE::CHECKVAL<uint32>(L,8);
    r.phase = ALE::CHECKVAL<uint32>(L,9); r.members = ALE::CHECKVAL<uint32>(L,10);
    auto now = AiMmoInstanceExit::Now(); auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    if (!ai || !AiMmoPartyDeparture::Ready(p) || !AiMmoContinuousDuel::BootMatches(r.boot) ||
        !std::isfinite(expiry) || std::floor(expiry) != expiry || expiry <= now || expiry - now > 30000)
    { ALE::Push(L,false); return 1; }
    r.expires = static_cast<uint64>(expiry);
    if (!ai->partyDeparture.CanAdmit(r,now) || p->GetGroup()->GetGUID().GetCounter() != r.group ||
        p->soulChatAuthority.Generation() != r.generation || p->GetMapId() != r.map ||
        p->GetInstanceId() != r.instance || p->GetPhaseMask() != r.phase || p->GetGroup()->GetMembersCount() != r.members)
    { ALE::Push(L,false); return 1; }
    // Consume before the native handler. A restart, callback loss or ambiguous
    // result cannot replay this irreversible self-leave command.
    if (mkdir(("/azerothcore/env/dist/logs/ai-mmo-party-departure-"+r.lease+".once").c_str(),0700) != 0)
    { ALE::Push(L,false); return 1; }
    ALE::Push(L,AiMmoPartyDeparture::Execute(p,r,now)); return 1;
}
inline int ReadSoulPartyDepartureReceipt(lua_State* L, Player* p)
{
    auto id = ALE::CHECKVAL<std::string>(L,2); auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    if (!ai || !p->GetSession() || !p->GetSession()->IsBot() || !p->IsInWorld() ||
        ai->partyDeparture.request.lease != id || p->soulChatAuthority.Generation() != ai->partyDeparture.request.generation)
    { lua_pushnil(L); return 1; }
    auto const& ledger = ai->partyDeparture; auto const& r = ledger.request;
    lua_newtable(L);
    auto number = [&](char const* key,double value){lua_pushnumber(L,value);lua_setfield(L,-2,key);};
    auto string = [&](char const* key,std::string const& value){lua_pushstring(L,value.c_str());lua_setfield(L,-2,key);};
    string("lease_id",r.lease); string("boot_id",r.boot); string("phase",ledger.phase); string("reason",ledger.reason);
    number("character_guid",r.body); number("native_generation",r.generation); number("group_guid",r.group);
    number("map_id",r.map); number("instance_id",r.instance); number("phase_mask",r.phase);
    number("member_count_before",r.members); number("member_count_after",ledger.membersAfter);
    number("admitted_at_ms",ledger.admittedAt); number("departed_at_ms",ledger.departedAt); number("expires_at_ms",r.expires);
    lua_pushboolean(L,ledger.ownRemoved); lua_setfield(L,-2,"own_membership_removed");
    lua_pushboolean(L,ledger.peersRetained); lua_setfield(L,-2,"peers_retained");
    string("evidence_source","native_party_membership_transition"); return 1;
}
}
