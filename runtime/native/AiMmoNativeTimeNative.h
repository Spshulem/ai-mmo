#pragma once
#include "AiMmoNativeTime.h"
#include "AiMmoContinuousDuel.h"
#include "MoveSpline.h"
namespace AiMmoNativeTime
{
inline void Pulse(PlayerbotAI* ai,uint32_t elapsed)
{
    Player* p=ai?ai->GetBot():nullptr;
    if(!p||!AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter()))return;
    Sample s;
    {std::lock_guard<std::mutex> lock(AiMmoContinuousDuel::bootMutex);s.boot=AiMmoContinuousDuel::currentBoot;}
    s.body=p->GetGUID().GetCounter();s.generation=p->soulChatAuthority.Generation();s.wall=AiMmoContinuousDuel::Now();
    s.steady=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
    s.online=p->GetSession()&&p->GetSession()->IsBot()&&!ai->IsRealPlayer()&&p->IsInWorld()&&
        !p->GetSession()->isLogingOut()&&!p->IsDuringRemoveFromWorld();
    // Physical availability, independent of model budget and consent. This
    // observer never grants either. Combat flags alone contribute no activity.
    s.eligible=s.online&&p->IsAlive()&&p->GetMap()&&!ai->HasRealPlayerMaster()&&
        !p->IsBeingTeleported()&&!p->IsInFlight()&&!p->GetTransport()&&!p->GetTradeData();
    s.map=p->GetMapId();s.phase=p->GetPhaseMask();s.x=p->GetPositionX();s.y=p->GetPositionY();s.z=p->GetPositionZ();
    if(s.eligible&&!p->IsInCombat()&&!p->GetGroup()&&!p->InBattleground()&&!p->duel&&
        !p->IsNonMeleeSpellCast(false)&&p->movespline&&!p->movespline->Finalized()){
        auto const* q=std::get_if<NewRpgInfo::DoQuest>(&ai->rpgInfo.data);
        auto request=q?ai->questActivity.ObserveCurrent(s.wall,q->questId,0,q->commitmentId):std::nullopt;
        if(request&&q->pos&&q->pos.GetMapId()==s.map){
            s.lease=request->commitment;s.adapter="quest";s.target=request->quest;s.expires=request->expires;
            s.dx=q->pos.GetPositionX();s.dy=q->pos.GetPositionY();s.dz=q->pos.GetPositionZ();
        }else if(!q&&p->soulGathering.phase=="walking"&&p->soulGathering.Current(s.wall,s.generation,s.map,s.phase)){
            auto const& r=p->soulGathering.request;auto* node=p->GetMap()->GetGameObject(ObjectGuid(r.node));
            if(node&&node->IsInWorld()&&node->isSpawned()&&node->GetSpawnId()==r.spawn&&node->GetEntry()==r.entry&&p->InSamePhase(node)){
                s.lease=r.id;s.adapter="gather";s.target=r.spawn;s.expires=r.expires;
                s.dx=node->GetPositionX();s.dy=node->GetPositionY();s.dz=node->GetPositionZ();
            }
        }
        if(!s.lease.empty()){
            s.motion=p->movespline->GetId();s.progress=std::max<int32>(0,p->movespline->timePassed());s.moving=true;
            s.distance=std::sqrt(std::pow(s.x-s.dx,2)+std::pow(s.y-s.dy,2)+std::pow(s.z-s.dz,2));
        }
    }
    Observe(s,elapsed);
}
}
