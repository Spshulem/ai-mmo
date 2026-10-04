#pragma once
#include "AiMmoContinuousDuelNative.h"
#include <cmath>
#include <sys/stat.h>

namespace LuaPlayer
{
inline int ReadSoulDuelObservation(lua_State* L, Player* p)
{
    auto* peer = ALE::CHECKOBJ<Player>(L,2);
    if (!AiMmoContinuousDuel::Enabled() || !AiMmoContinuousDuel::NearbyPair(p,peer) ||
        !AiMmoGathering::LoadReady()) { lua_pushnil(L); return 1; }
    lua_newtable(L);
    auto number = [&](char const* key, double value) { lua_pushnumber(L,value); lua_setfield(L,-2,key); };
    number("character_guid",p->GetGUID().GetCounter()); number("peer_character_guid",peer->GetGUID().GetCounter());
    number("native_generation",p->soulChatAuthority.Generation()); number("peer_native_generation",peer->soulChatAuthority.Generation());
    number("map_id",p->GetMapId()); number("actor_phase_mask",p->GetPhaseMask()); number("peer_phase_mask",peer->GetPhaseMask());
    number("distance_yards",p->GetDistance(peer));
    lua_pushboolean(L,true); lua_setfield(L,-2,"outdoor_solo_bot_pair");
    lua_pushboolean(L,true); lua_setfield(L,-2,"execution_available");
    lua_pushstring(L,"native_duel_peer"); lua_setfield(L,-2,"evidence_source"); return 1;
}
inline int ExecuteSoulDuelPair(lua_State* L, Player* p)
{
    auto* peer = ALE::CHECKOBJ<Player>(L,2);
    auto pair = ALE::CHECKVAL<std::string>(L,3), id = ALE::CHECKVAL<std::string>(L,4),
        peerId = ALE::CHECKVAL<std::string>(L,5), boot = ALE::CHECKVAL<std::string>(L,6);
    auto generation = ALE::CHECKVAL<uint64>(L,7), peerGeneration = ALE::CHECKVAL<uint64>(L,8);
    auto expiry = ALE::CHECKVAL<double>(L,9);
    auto map = ALE::CHECKVAL<uint32>(L,10), phase = ALE::CHECKVAL<uint32>(L,11), peerPhase = ALE::CHECKVAL<uint32>(L,12);
    auto now = AiMmoContinuousDuel::Now();
    if (!AiMmoContinuousDuel::Enabled() || !AiMmoContinuousDuel::BootMatches(boot) ||
        !AiMmoContinuousDuel::NearbyPair(p,peer) || !AiMmoGathering::LoadReady() ||
        !std::isfinite(expiry) || std::floor(expiry) != expiry || expiry <= now || expiry - now > 120000 ||
        p->soulChatAuthority.Generation() != generation || peer->soulChatAuthority.Generation() != peerGeneration ||
        p->GetMapId() != map || p->GetPhaseMask() != phase || peer->GetPhaseMask() != peerPhase)
    { ALE::Push(L,false); return 1; }
    AiMmoContinuousDuel::Request a{pair,id,peerId,boot,p->GetGUID().GetCounter(),peer->GetGUID().GetCounter(),map,
        phase,peerPhase,generation,peerGeneration,static_cast<uint64>(expiry)};
    AiMmoContinuousDuel::Request b{pair,peerId,id,boot,peer->GetGUID().GetCounter(),p->GetGUID().GetCounter(),map,
        peerPhase,phase,peerGeneration,generation,static_cast<uint64>(expiry)};
    if (!p->soulDuel.CanAdmit(a,now,true) || !peer->soulDuel.CanAdmit(b,now,true))
    { ALE::Push(L,false); return 1; }
    // Both independently claimed plans are consumed before either participant
    // can request/accept. Each lease has persistent replay protection across
    // native restart; a partial marker failure stays uncertain, never replayed.
    if (mkdir(("/azerothcore/env/dist/logs/ai-mmo-duel-pair-"+pair+".once").c_str(),0700) != 0 ||
        mkdir(("/azerothcore/env/dist/logs/ai-mmo-duel-lease-"+id+".once").c_str(),0700) != 0 ||
        mkdir(("/azerothcore/env/dist/logs/ai-mmo-duel-lease-"+peerId+".once").c_str(),0700) != 0)
    { ALE::Push(L,false); return 1; }
    bool admitted = p->soulDuel.Admit(a,now,true) && peer->soulDuel.Admit(b,now,true);
    if (admitted)
    { GET_PLAYERBOT_AI(p)->SetNextCheckDelay(0); GET_PLAYERBOT_AI(peer)->SetNextCheckDelay(0); }
    else AiMmoContinuousDuel::Stop(p,peer,"native_duel_pair_admission_failed");
    ALE::Push(L,admitted); return 1; // Admission is not request/start/end proof.
}
inline int ReadSoulDuelReceipt(lua_State* L, Player* p)
{
    auto id = ALE::CHECKVAL<std::string>(L,2);
    auto const& ledger = p->soulDuel; auto const& r = ledger.request;
    if (!p->GetSession() || !p->GetSession()->IsBot() || !p->IsInWorld() || id != r.lease ||
        p->soulChatAuthority.Generation() != r.generation) { lua_pushnil(L); return 1; }
    lua_newtable(L);
    auto number = [&](char const* key, double value) { lua_pushnumber(L,value); lua_setfield(L,-2,key); };
    auto string = [&](char const* key, std::string const& value) { lua_pushstring(L,value.c_str()); lua_setfield(L,-2,key); };
    string("lease_id",r.lease); string("peer_lease_id",r.peerLease); string("pair_id",r.pair); string("boot_id",r.boot);
    string("phase",ledger.phase); string("reason",ledger.reason);
    number("character_guid",r.body); number("peer_character_guid",r.peer);
    number("native_generation",r.generation); number("peer_native_generation",r.peerGeneration);
    number("map_id",r.map); number("actor_phase_mask",r.phase); number("peer_phase_mask",r.peerPhase);
    number("expires_at_ms",r.expires); number("admitted_at_ms",ledger.admittedAt);
    number("requested_at_ms",ledger.requestedAt); number("started_at_ms",ledger.startedAt); number("ended_at_ms",ledger.endedAt);
    number("end_type",ledger.endType); number("winner_character_guid",ledger.winner);
    string("arbiter_guid",std::to_string(ledger.arbiter));
    lua_pushboolean(L,ledger.damageFinish); lua_setfield(L,-2,"native_damage_finish");
    string("evidence_source","native_duel_lifecycle"); return 1;
}
inline int RevokeSoulDuel(lua_State* L, Player* p)
{
    auto id = ALE::CHECKVAL<std::string>(L,2); auto generation = ALE::CHECKVAL<uint64>(L,3);
    bool exact = p->soulDuel.Active() && p->soulDuel.request.lease == id &&
        p->soulChatAuthority.Generation() == generation && p->soulDuel.request.generation == generation;
    if (exact)
    {
        auto* peer = ObjectAccessor::FindPlayer(ObjectGuid::Create<HighGuid::Player>(p->soulDuel.request.peer));
        AiMmoContinuousDuel::Stop(p,peer,"soul_duel_plan_revoked");
    }
    ALE::Push(L,exact); return 1;
}
}

namespace LuaGlobalFunctions
{
inline int BindSoulDuelBoot(lua_State* L)
{
    ALE::Push(L,AiMmoContinuousDuel::BindBoot(ALE::CHECKVAL<std::string>(L,1))); return 1;
}
}
