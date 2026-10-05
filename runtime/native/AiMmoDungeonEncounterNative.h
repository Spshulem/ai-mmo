#pragma once
#include "AiMmoDungeonEncounterMailbox.h"
#include "AiMmoDungeonEncounterGate.h"
#include "AiMmoDungeonEncounterReplay.h"
#include "AiMmoDungeonRole.h"
#include "Group.h"
#include "Creature.h"
#include "AiMmoDungeonEncounterImpact.h"
#include "PathGenerator.h"
#include "MoveSplineInit.h"
#include "AiMmoDungeonEncounterCastNative.h"
#include "AiMmoDungeonLootNative.h"

namespace AiMmoDungeonEncounterAuthority
{
inline bool MotorEnabled(){auto* v=std::getenv("AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED");return v&&std::string(v)=="1";}
// All object reads occur on this Player's AI update thread. Only copied values
// enter the shared gate; neither a peer Player nor a target pointer is retained.
inline Snapshot OwnSnapshot(Player* p,Request const& r,Mailbox::Actor const& actor)
{
    Snapshot s;
    auto* ai=p?GET_PLAYERBOT_AI(p):nullptr;auto* group=p?p->GetGroup():nullptr;
    if(!Enabled()||!ai||ai->IsRealPlayer()||ai->HasRealPlayerMaster()||!p->GetSession()||
        !p->GetSession()->IsBot()||p->GetSession()->isLogingOut()||!p->IsInWorld()||p->IsDuringRemoveFromWorld()||
        !p->IsAlive()||(p->IsNonMeleeSpellCast(false)&&!BoundOwnedCast(p))||p->InBattleground()||p->InBattlegroundQueue()||
        p->GetTradeData()||p->GetLootGUID()||p->IsInFlight()||p->IsBeingTeleported()||
        !p->GetMap()||!p->GetMap()->IsDungeon()||p->GetMapId()!=36||!p->GetInstanceId()||
        !group||!group->isLFGGroup()||group->isRaidGroup()||group->isBGGroup()||group->isBFGroup()||
        group->GetMembersCount()!=5||sLFGMgr->GetDungeonMapId(group->GetGUID())!=36||
        !AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter())||!AiMmoContinuousDuel::BootMatches(r.boot))return s;
    std::set<uint32_t> bodies;
    for(auto const& member:group->GetMemberSlots()){
        if(!member.guid.IsPlayer()||!AiMmoContinuousDuel::Selected(member.guid.GetCounter())||
            !bodies.insert(member.guid.GetCounter()).second)return s;
    }
    if(bodies.size()!=5||!bodies.count(p->GetGUID().GetCounter()))return s;
    auto* target=p->GetMap()->GetCreature(ObjectGuid(r.targetGuid));
    if(!target||!target->IsInWorld()||!target->IsAlive()||target->IsPet()||
        !target->GetOwnerGUID().IsEmpty()||!target->GetCharmerGUID().IsEmpty()||target->GetMap()!=p->GetMap()||
        !p->InSamePhase(target)||!p->IsHostileTo(target)||!p->IsValidAttackTarget(target)||
        p->GetDistance(target)>60.0f||!p->IsWithinLOSInMap(target))return s;
    // Do not acquire an encounter already fighting outside the exact roster.
    auto* victim=target->GetVictim();
    if(victim&&(!victim->GetGUID().IsPlayer()||!bodies.count(victim->GetGUID().GetCounter())))return s;
    if(p->IsInCombat()){
        auto view=p->soulEncounterMail.Read();
        if(!view||view->phase!="consumed"||view->cancel||!Exact(view->request,r))return s;
        if(p->GetVictim()&&p->GetVictim()!=target)return s;
        for(auto* attacker:p->getAttackers())if(attacker!=target)return s;
    }
    auto* quest=std::get_if<NewRpgInfo::DoQuest>(&ai->rpgInfo.data);
    if(ai->instanceExit.Active()||ai->auctionTravel.Active()||ai->rendezvousTarget||ai->reagentTravel.valid||p->soulDuel.Active()||
        p->soulGathering.Active()||(quest&&!quest->commitmentId.empty()))return s;
    s.body=p->GetGUID().GetCounter();s.nativeGeneration=p->soulChatAuthority.Generation();
    s.actorGeneration=actor.actorGeneration;s.boot=NativeBoot();s.role=AiMmoDungeonAuthority::SoulDungeonRoleReader(ai).Read();
    s.map=p->GetMapId();s.instance=p->GetInstanceId();s.group=group->GetGUID().GetCounter();
    s.phase=p->GetPhaseMask();s.targetPhase=target->GetPhaseMask();s.targetEntry=target->GetEntry();
    s.targetGuid=target->GetGUID().GetRawValue();std::copy(bodies.begin(),bodies.end(),s.roster.begin());s.ready=true;return s;
}
inline bool Pulse(PlayerbotAI* ai)
{
    Player* p=ai?ai->GetBot():nullptr;
    if(!p||!AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter()))return false;
    if(AiMmoDungeonLoot::Pulse(ai))return true;
    auto* group=p->GetGroup();
    p->soulEncounterMail.SetGuarded(Enabled()&&!ai->IsRealPlayer()&&!ai->HasRealPlayerMaster()&&
        group&&group->isLFGGroup()&&group->GetMembersCount()==5);
    auto view=p->soulEncounterMail.Read();auto actor=p->soulEncounterMail.ReadActor();
    if(view&&actor){
        auto snapshot=OwnSnapshot(p,view->request,*actor);
        p->soulEncounterMail.Advance(snapshot,AiMmoContinuousDuel::Now(),NativeGate(),AiMmoContinuousDuel::Selected,
            [](Request const& r,Member const& own){return ReserveEncounterOnce(r,own,AiMmoContinuousDuel::Now(),AiMmoContinuousDuel::Selected);});
        auto* target=p->GetMap()?p->GetMap()->GetCreature(ObjectGuid(view->request.targetGuid)):nullptr;
        DriveCast(p,view->request,snapshot);
        p->soulEncounterMail.PublishCastOffer(ObserveCastOffer(p,view->request));
        UpdateApproachMovement(p);
        if(MotorEnabled()&&target&&!ApproachReached(p,target,view->request)&&
            !p->HasUnitState(UNIT_STATE_NOT_MOVE)&&
            p->soulEncounterMail.BeginApproach(view->request,snapshot,AiMmoContinuousDuel::Now(),NativeGate())){
            p->GetMotionMaster()->Clear(false);p->StopMoving();
            // Use actual navigation only, never a forced/direct fallback, fly,
            // speed override, or teleport. A new ticket is needed after 2s.
            PathGenerator path(p);
            if(path.CalculatePath(target->GetPositionX(),target->GetPositionY(),target->GetPositionZ(),false)&&
                path.GetPathType()==PATHFIND_NORMAL&&path.GetPath().size()>=2){
                UpdateApproachMovement(p);
                if(p->soulEncounterMail.ApproachCurrent(view->request,AiMmoContinuousDuel::Now(),NativeGate())){
                    Movement::MoveSplineInit move(p);move.MovebyPath(path.GetPath());move.SetWalk(false);move.Launch();
                }
            }else p->soulEncounterMail.FailApproach(view->request,AiMmoContinuousDuel::Now(),
                [](Request const& r){NativeGate().Withdraw(r);});
        }
        if(MotorEnabled()&&target&&p->IsWithinMeleeRange(target)&&p->isAttackReady(BASE_ATTACK)&&
            p->soulEncounterMail.BeginMelee(view->request,snapshot,AiMmoContinuousDuel::Now(),NativeGate())){
            // Native weapons, timers, hit/miss/armor and damage remain genuine.
            // This is one synchronous base swing, never persistent autoattack.
            if(p->Attack(target,true)){
                p->AttackerStateUpdate(target,BASE_ATTACK);
                p->resetAttackTimer(BASE_ATTACK);
                p->AttackStop();
            }
            p->soulEncounterMail.FinishMelee();
        }
    }
    // Once enabled, this pilot's first dungeon is exclusively owner-authorized.
    // Do not fall through to an unrestricted AI combat strategy while waiting
    // for consent, after expiration or with no encounter permit. No teleport,
    // loot, role/spec initialization or group eviction starts here. Combat is
    // limited to separately ticketed path movement and one base swing above.
    return Enabled()&&!ai->IsRealPlayer()&&!ai->HasRealPlayerMaster()&&
        p->GetMap()&&p->GetMap()->IsDungeon()&&p->GetMapId()==36;
}
}
