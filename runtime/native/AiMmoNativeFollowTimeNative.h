#pragma once
#include "AiMmoNativeTime.h"
#include "AiMmoCoordinationTime.h"
#include "AiMmoCoordinationNative.h"
#include "MoveSpline.h"
#include "MotionMaster.h"
#include "TargetedMovementGenerator.h"

namespace AiMmoNativeTime
{
inline void CaptureCoordinationFollow(PlayerbotAI* ai,Sample& s)
{
    auto* p=ai?ai->GetBot():nullptr;
    if(!p||!s.eligible||!s.lease.empty()||p->duel||p->IsInCombat()||p->IsNonMeleeSpellCast(false)||
        !p->GetGroup()||!p->movespline||p->movespline->Finalized())return;
    std::optional<AiMmoCoordinationTime::Binding> binding;
    {std::lock_guard<std::mutex> lock(AiMmoCoordinationTime::mutex);
        binding=AiMmoCoordinationTime::ledger.Read(s.body,s.generation,s.wall);}
    if(!binding||binding->request.boot!=s.boot||s.wall<binding->dispatched)return;
    auto const& r=binding->request;
    auto* peer=ObjectAccessor::FindConnectedPlayer(p->GetGroup()->GetLeaderGUID());
    auto current=AiMmoCoordinationNative::Capture(p,peer,"do follow");
    if(!current||current->snapshot!=r.snapshot||p->movespline->GetId()==binding->initialMotion)return;
    auto* generator=p->GetMotionMaster()->top();
    auto* target=generator&&generator->GetMovementGeneratorType()==FOLLOW_MOTION_TYPE?
        static_cast<FollowMovementGenerator<Player> const*>(generator)->GetTarget():nullptr;
    if(!target||target->GetGUID()!=peer->GetGUID())return;
    {std::lock_guard<std::mutex> lock(AiMmoCoordinationTime::mutex);
        if(!AiMmoCoordinationTime::ledger.ObserveMotion(s.body,s.generation,r.decision,s.wall,p->movespline->GetId()))return;}
    s.decision=r.decision;s.snapshot=r.snapshot;s.observed=r.observed;s.dispatched=binding->dispatched;
    s.adapter="coordination";s.target=r.peer;s.expires=r.expires;s.peerGeneration=r.peerGeneration;
    s.dx=peer->GetPositionX();s.dy=peer->GetPositionY();s.dz=peer->GetPositionZ();
    s.distance=std::sqrt(std::pow(s.x-s.dx,2)+std::pow(s.y-s.dy,2)+std::pow(s.z-s.dz,2));
    s.motion=p->movespline->GetId();s.progress=std::max<int32>(0,p->movespline->timePassed());s.moving=true;
}
}
