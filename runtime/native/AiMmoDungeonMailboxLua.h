#pragma once
#include "AiMmoDungeonMailbox.h"
#include "AiMmoDungeonProposal.h"
#include <cmath>

namespace LuaPlayer
{
inline int SubmitSoulDungeonAuthority(lua_State* L, Player* p)
{
    using namespace AiMmoDungeonAuthority;
    Request r;
    r.run = ALE::CHECKVAL<std::string>(L,2); r.dispatch = ALE::CHECKVAL<std::string>(L,3);
    r.boot = ALE::CHECKVAL<std::string>(L,4);
    double expires = ALE::CHECKVAL<double>(L,5);
    r.team = ALE::CHECKVAL<uint32>(L,6); r.body = p->GetGUID().GetCounter(); r.dungeon = 6; r.map = 36;
    bool valid = NativeDungeonEnabled() && std::isfinite(expires) && std::floor(expires) == expires &&
        expires > 0 && expires <= 9007199254740991.0 && ParseRoster(ALE::CHECKVAL<std::string>(L,7),r.roster);
    if (valid) r.expires = uint64_t(expires);
    bool submitted = valid && p->soulDungeonMail.Submit(r, AiMmoContinuousDuel::Now(), r.body,
        p->soulChatAuthority.Generation(), NativeBoot(), AiMmoContinuousDuel::Selected);
    ALE::Push(L,submitted); return 1; // Enqueue acknowledgment, not native admission.
}
inline int DispatchSoulDungeonAuthority(lua_State* L, Player* p)
{
    bool result = AiMmoDungeonAuthority::NativeDungeonEnabled() && p->soulDungeonMail.Command(
        ALE::CHECKVAL<std::string>(L,2), ALE::CHECKVAL<uint64>(L,3), false);
    ALE::Push(L,result); return 1;
}
inline int CancelSoulDungeonAuthority(lua_State* L, Player* p)
{
    bool result = p->soulDungeonMail.Command(ALE::CHECKVAL<std::string>(L,2), ALE::CHECKVAL<uint64>(L,3), true,
        [](AiMmoDungeonAuthority::Request const& r) { AiMmoDungeonAuthority::NativeGate().Withdraw(r); });
    ALE::Push(L,result); return 1; // World/packet cancellation awaits owner update.
}
inline int ReadSoulDungeonAuthority(lua_State* L, Player* p)
{
    auto value = p->soulDungeonMail.Read();
    if (!value) { lua_pushnil(L); return 1; }
    auto lease = ALE::CHECKVAL<std::string>(L,2);
    auto const& r = value->request;
    AiMmoDungeonAuthority::Member const* owner = nullptr;
    for (auto const& member : r.roster) if (member.body == r.body && member.lease == lease) owner = &member;
    if (!owner || owner->generation != p->soulChatAuthority.Generation()) { lua_pushnil(L); return 1; }
    lua_newtable(L);
    auto string = [L](char const* key,std::string const& v){lua_pushstring(L,v.c_str());lua_setfield(L,-2,key);};
    auto number = [L](char const* key,uint64_t v){lua_pushnumber(L,v);lua_setfield(L,-2,key);};
    string("lease_id",lease); string("run_id",r.run); string("dispatch_id",r.dispatch); string("boot_id",r.boot);
    string("phase",value->phase); string("reason",value->reason);
    string("evidence_source","native_dungeon_preparation");
    number("character_guid",r.body); number("native_generation",owner->generation);
    number("expires_at_ms",r.expires); number("observed_at_ms",value->observed);
    number("queued_at_ms",value->queuedAt);
    lua_pushboolean(L,false);lua_setfield(L,-2,"gameplay_completion_observed");return 1;
}
}
