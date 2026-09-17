#pragma once
#include "AiMmoSoulPvp.h"
#include "AiMmoSoulAuthority.h"
#include "BattleGroundJoinAction.h"
#include "Playerbots.h"
#include "LFGMgr.h"
#include "Battleground.h"
#include "UpdateTime.h"
#include <sys/stat.h>

namespace LuaPlayer
{
inline bool SoulWarsongReady(Player* p)
{
    auto* ai=p ? GET_PLAYERBOT_AI(p) : nullptr;
    auto const* quest=ai ? std::get_if<NewRpgInfo::DoQuest>(&ai->rpgInfo.data) : nullptr;
    return ai && !ai->IsRealPlayer() && !ai->HasRealPlayerMaster() &&
        !ai->rendezvousTarget && !ai->reagentTravel.valid && (!quest || quest->commitmentId.empty()) &&
        AiMmoSoulPvp::Selected(std::getenv("AI_MMO_SOUL_PVP_ALLIANCE_GUIDS"),
            std::getenv("AI_MMO_SOUL_PVP_HORDE_GUIDS"),p->GetGUID().GetCounter(),p->GetTeamId()) &&
        p->GetSession() && p->GetSession()->IsBot() && p->IsInWorld() && p->IsAlive() &&
        !p->IsInCombat() && !p->IsNonMeleeSpellCast(false) && !p->GetGroup() &&
        !p->GetTradeData() && !p->IsInFlight() && !p->IsBeingTeleported() &&
        !p->InBattleground() && !p->InBattlegroundQueue() && p->GetMap() &&
        !p->GetMap()->IsDungeon() && p->GetLevel()>=50 && p->GetLevel()<=59 &&
        sLFGMgr->GetState(p->GetGUID())==lfg::LFG_STATE_NONE &&
        sWorldUpdateTime.GetLastUpdateTime()<=500 && sWorldUpdateTime.GetPercentile(95)<=1000;
}
inline std::string SoulWarsongSnapshot(Player* p)
{
    auto* ai=GET_PLAYERBOT_AI(p);
    auto const* quest=std::get_if<NewRpgInfo::DoQuest>(&ai->rpgInfo.data);
    return std::to_string(p->soulChatAuthority.Generation())+":"+
        std::to_string(p->GetGUID().GetCounter())+":"+std::to_string(p->GetTeamId())+":"+
        std::to_string(p->GetLevel())+":"+std::to_string(p->GetMapId())+":"+
        std::to_string(p->GetInstanceId())+":"+std::to_string(p->GetPhaseMask())+":"+
        std::to_string(ai->rpgInfo.data.index())+":"+std::to_string(quest ? quest->questId : 0);
}
inline int ReadSoulWarsongOpportunity(lua_State* L, Player* p)
{
    if(!SoulWarsongReady(p)) { lua_pushnil(L);return 1; }
    ALE::Push(L,SoulWarsongSnapshot(p));return 1;
}
inline int ReadSoulWarsongProgress(lua_State* L, Player* p)
{
    auto snapshot=ALE::CHECKVAL<std::string>(L,2);
    auto prefix=std::to_string(p->soulChatAuthority.Generation())+":"+
        std::to_string(p->GetGUID().GetCounter())+":";
    auto* bg=p->GetBattleground();
    if(snapshot.rfind(prefix,0)!=0 || !p->IsInWorld() || !bg || bg->GetBgTypeID()!=BATTLEGROUND_WS)
    { lua_pushnil(L);return 1; }
    lua_newtable(L);
    lua_pushnumber(L,bg->GetInstanceID());lua_setfield(L,-2,"instance_id");
    lua_pushstring(L,bg->GetStatus()==STATUS_WAIT_LEAVE ? "completed" : "entered");lua_setfield(L,-2,"phase");
    return 1;
}
class SoulWarsongAction : public BGJoinAction
{
public:
    explicit SoulWarsongAction(PlayerbotAI* ai):BGJoinAction(ai) {}
    bool QueueOne() { return JoinQueue(BATTLEGROUND_QUEUE_WS); }
};
inline int QueueSoulWarsong(lua_State* L, Player* p)
{
    auto id=ALE::CHECKVAL<std::string>(L,2);
    auto snapshot=ALE::CHECKVAL<std::string>(L,3);
    if(!AiMmoSoulAuthority::ValidId(id) || !SoulWarsongReady(p) || snapshot!=SoulWarsongSnapshot(p))
    { ALE::Push(L,false);return 1; }
    // Trusted Lua presents a durable claimed soul decision, not chat text.
    // One native attempt per decision survives reload/restart. Never clear the
    // older trial marker or replay an uncertain packet from a prior decision.
    if(mkdir(("/azerothcore/env/dist/logs/ai-mmo-soul-pvp-"+id+".once").c_str(),0700)!=0)
    { ALE::Push(L,false);return 1; }
    bool issued=SoulWarsongAction(GET_PLAYERBOT_AI(p)).QueueOne();
    ALE::Push(L,issued);return 1; // Enqueued packet, not queue/entry/match proof.
}
}
