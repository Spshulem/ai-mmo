#pragma once
#include "AiMmoNativeTime.h"
#include "AiMmoContinuousDuel.h"
#include "AiMmoContinuousDuelNative.h"
#include "MoveSpline.h"
#include "Spell.h"
#include "AiMmoNativeCombatTimeNative.h"
#include "AiMmoNativeFollowTimeNative.h"
namespace AiMmoNativeTime
{
inline void CaptureDuelCast(PlayerbotAI* ai,Sample& s)
{
    Player* p=ai?ai->GetBot():nullptr;
    auto* peer=p&&p->duel?p->duel->Opponent:nullptr;
    if(!s.eligible||!p||!peer||!AiMmoContinuousDuel::Enabled()||
        !AiMmoContinuousDuel::Safe(p,true)||!AiMmoContinuousDuel::Safe(peer,true)||
        !AiMmoContinuousDuel::CurrentNativePair(p,peer,s.wall)||
        p->soulDuel.phase!="started"||peer->soulDuel.phase!="started"||
        p->duel->State!=DUEL_STATE_IN_PROGRESS||peer->duel->State!=DUEL_STATE_IN_PROGRESS||
        p->isMoving()||!p->IsWithinLOSInMap(peer))return;
    auto const& r=p->soulDuel.request;
    auto* cast=p->GetCurrentSpell(CURRENT_GENERIC_SPELL);
    if(!cast||cast->getState()!=SPELL_STATE_PREPARING||!cast->GetSpellInfo()||
        cast->GetSpellInfo()->IsPositive()||cast->GetCaster()!=p||cast->GetOriginalCaster()!=p||cast->IsTriggered()||
        cast->m_targets.GetUnitTargetGUID()!=peer->GetGUID()||cast->GetCastTimeRemaining()<=0||
        !p->soulDuel.startedSteady||p->soulDuel.startedSteady!=peer->soulDuel.startedSteady||
        cast->AiMmoCreatedSteady()<=p->soulDuel.startedSteady||cast->AiMmoCreatedSteady()>s.steady)return;
    auto observation=cast->ObserveAiMmoCompletion();
    if(!observation||observation->Read()!=AiMmoSpellCompletion::State::Pending)return;
    s.lease=r.lease;s.adapter="duel";s.target=r.peer;s.expires=r.expires;
    s.pair=r.pair;s.peerLease=r.peerLease;s.peerGeneration=r.peerGeneration;
    s.casting=true;s.cast=observation->Identity();s.spell=cast->GetSpellInfo()->Id;s.remaining=cast->GetCastTimeRemaining();
}
inline Sample Capture(PlayerbotAI* ai)
{
    Player* p=ai?ai->GetBot():nullptr;
    if(!p||!AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter()))return {};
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
    CaptureDuelCast(ai,s);
    CaptureDuelMelee(ai,s);
    CaptureQuestCombat(ai,s);
    CaptureCoordinationFollow(ai,s);
    if(s.eligible&&s.lease.empty()&&!p->IsInCombat()&&!p->GetGroup()&&!p->InBattleground()&&!p->duel){
        bool walking=!p->IsNonMeleeSpellCast(false)&&p->movespline&&!p->movespline->Finalized();
        auto const* q=std::get_if<NewRpgInfo::DoQuest>(&ai->rpgInfo.data);
        auto request=q?ai->questActivity.ObserveCurrent(s.wall,q->questId,0,q->commitmentId):std::nullopt;
        if(walking&&request&&q->pos&&q->pos.GetMapId()==s.map){
            s.lease=request->commitment;s.adapter="quest";s.target=request->quest;s.expires=request->expires;
            s.dx=q->pos.GetPositionX();s.dy=q->pos.GetPositionY();s.dz=q->pos.GetPositionZ();
        }else if(!q&&p->soulGathering.Current(s.wall,s.generation,s.map,s.phase)){
            auto const& r=p->soulGathering.request;auto* node=p->GetMap()->GetGameObject(ObjectGuid(r.node));
            if(node&&node->IsInWorld()&&node->isSpawned()&&node->GetSpawnId()==r.spawn&&node->GetEntry()==r.entry&&p->InSamePhase(node)){
                if(p->soulGathering.phase=="walking"&&walking){
                    s.lease=r.id;s.adapter="gather";s.target=r.spawn;s.expires=r.expires;
                }else if(p->soulGathering.phase=="casting"&&!p->isMoving()&&
                    p->GetDistance(node)<=INTERACTION_DISTANCE&&p->IsWithinLOSInMap(node)){
                    auto* cast=p->GetCurrentSpell(CURRENT_GENERIC_SPELL);
                    if(cast&&cast->getState()==SPELL_STATE_PREPARING&&cast->GetSpellInfo()->Id==r.spell&&
                        cast->m_targets.GetGOTargetGUID().GetRawValue()==r.node&&cast->GetCastTimeRemaining()>0){
                        auto observation=cast->ObserveAiMmoCompletion();
                        if(observation&&observation->Read()==AiMmoSpellCompletion::State::Pending){
                            s.lease=r.id;s.adapter="gather";s.target=r.spawn;s.expires=r.expires;
                            s.casting=true;s.cast=observation->Identity();s.spell=r.spell;s.remaining=cast->GetCastTimeRemaining();
                        }
                    }
                }
                if(!s.lease.empty()){s.dx=node->GetPositionX();s.dy=node->GetPositionY();s.dz=node->GetPositionZ();}
            }
        }
        if(!s.lease.empty()&&!s.casting){
            s.motion=p->movespline->GetId();s.progress=std::max<int32>(0,p->movespline->timePassed());s.moving=true;
            s.distance=std::sqrt(std::pow(s.x-s.dx,2)+std::pow(s.y-s.dy,2)+std::pow(s.z-s.dz,2));
        }
    }
    return s;
}
inline void Pulse(PlayerbotAI* ai,uint32_t elapsed)
{
    auto sample=Capture(ai);
    if(sample.body)Observe(sample,elapsed);
}
}
