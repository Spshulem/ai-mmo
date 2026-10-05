#pragma once
#include "Player.h"
#include "Group.h"
#include "Creature.h"
#include "Map.h"
#include "MotionMaster.h"
#include "WorldSession.h"
#include "AiMmoDungeonEncounterGate.h"

namespace AiMmoDungeonEncounterAuthority
{
inline bool ApproachReached(Player* p,Creature* target,Request const& r)
{
    for(auto const& m:r.roster)if(m.body==r.body)
        return m.role==4?p->GetDistance(target)<=20.0f:p->IsWithinMeleeRange(target);
    return true;
}
// Called on the native owner thread BEFORE spline position changes. An active
// movement cannot evade revocation by leaving its original group/map/phase.
inline void UpdateApproachMovement(Unit* unit)
{
    auto* p=unit?unit->ToPlayer():nullptr;if(!p)return;
    auto action=p->soulEncounterMail.ReadApproach();if(!action||!action->executing)return;
    auto v=p->soulEncounterMail.Read();auto a=p->soulEncounterMail.ReadActor();
    auto* target=v&&p->GetMap()?p->GetMap()->GetCreature(ObjectGuid(v->request.targetGuid)):nullptr;
    auto* flag=std::getenv("AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED");
    bool valid=Enabled()&&flag&&std::string(flag)=="1"&&v&&a&&target&&p->IsAlive()&&p->IsInWorld()&&
        !p->IsDuringRemoveFromWorld()&&p->GetSession()&&p->GetSession()->IsBot()&&!p->GetSession()->isLogingOut()&&
        !p->IsBeingTeleported()&&!p->IsNonMeleeSpellCast(false)&&!p->HasUnitState(UNIT_STATE_NOT_MOVE)&&
        !p->InBattleground()&&!p->InBattlegroundQueue()&&!p->GetTradeData()&&!p->GetLootGUID()&&!p->IsInFlight()&&
        a->nativeGeneration==p->soulChatAuthority.Generation()&&a->boot==NativeBoot()&&
        p->GetMap()->IsDungeon()&&p->GetMapId()==v->request.map&&p->GetInstanceId()==v->request.instance&&
        p->GetGroup()&&p->GetGroup()->isLFGGroup()&&!p->GetGroup()->isRaidGroup()&&
        !p->GetGroup()->isBGGroup()&&!p->GetGroup()->isBFGroup()&&p->GetGroup()->GetMembersCount()==5&&
        p->GetGroup()->GetGUID().GetCounter()==v->request.group&&p->GetPhaseMask()==v->request.phase&&
        target->IsInWorld()&&target->IsAlive()&&!target->IsPet()&&target->GetOwnerGUID().IsEmpty()&&
        target->GetCharmerGUID().IsEmpty()&&p->GetMap()==target->GetMap()&&
        target->GetPhaseMask()==v->request.targetPhase&&target->GetEntry()==v->request.targetEntry&&
        p->IsHostileTo(target)&&p->IsValidAttackTarget(target)&&p->GetDistance(target)<=60.0f&&p->IsWithinLOSInMap(target);
    if(valid){
        std::set<uint32_t> bodies;
        for(auto const& m:p->GetGroup()->GetMemberSlots()){
            if(!m.guid.IsPlayer()||!AiMmoContinuousDuel::Selected(m.guid.GetCounter())||!bodies.insert(m.guid.GetCounter()).second){valid=false;break;}
        }
        unsigned i=0;for(auto body:bodies)if(i>=5||v->request.roster[i++].body!=body)valid=false;
        if(i!=5)valid=false;
        auto* victim=target->GetVictim();
        if(victim&&(!victim->GetGUID().IsPlayer()||!bodies.count(victim->GetGUID().GetCounter())))valid=false;
        if(p->GetVictim()&&p->GetVictim()!=target)valid=false;
        for(auto* attacker:p->getAttackers())if(attacker!=target)valid=false;
    }
    if(!valid||ApproachReached(p,target,v->request)||
        !p->soulEncounterMail.ApproachCurrent(v->request,AiMmoContinuousDuel::Now(),NativeGate())){
        p->GetMotionMaster()->Clear(false);p->StopMoving();p->soulEncounterMail.FinishApproach();
    }
}
inline Player* GuardedOwner(Unit* unit)
{
    auto* p=unit?unit->GetCharmerOrOwnerPlayerOrPlayerItself():nullptr;
    return p&&Enabled()&&p->soulEncounterMail.Guarded()&&
        p->GetMap()&&p->GetMap()->IsDungeon()&&p->GetMapId()==36?p:nullptr;
}
inline bool AllowsMeleeImpact(Unit* attacker,Unit* target)
{
    auto* p=GuardedOwner(attacker);if(!p)return true;
    auto v=p->soulEncounterMail.Read();auto a=p->soulEncounterMail.ReadActor();
    if(attacker!=p||!target||!v||!a||!target->ToCreature()||!target->IsAlive()||
        !p->IsAlive()||!p->IsInWorld()||p->IsBeingTeleported()||p->IsNonMeleeSpellCast(false)||
        !p->GetGroup()||!p->GetGroup()->isLFGGroup()||p->GetGroup()->GetMembersCount()!=5||
        target->ToCreature()->IsPet()||!target->GetOwnerGUID().IsEmpty()||!target->GetCharmerGUID().IsEmpty()||
        !p->IsHostileTo(target)||p->GetTradeData()||p->GetLootGUID()||p->IsInFlight()||
        a->nativeGeneration!=p->soulChatAuthority.Generation()||a->boot!=NativeBoot()||
        p->GetMap()!=target->GetMap()||p->GetInstanceId()!=v->request.instance||
        p->GetGroup()->GetGUID().GetCounter()!=v->request.group||p->GetPhaseMask()!=v->request.phase||
        target->GetPhaseMask()!=v->request.targetPhase||target->GetGUID().GetRawValue()!=v->request.targetGuid||
        target->GetEntry()!=v->request.targetEntry||!p->IsValidAttackTarget(target)||
        !p->IsWithinMeleeRange(target)||!p->IsWithinLOSInMap(target))return false;
    std::set<uint32_t> bodies;
    for(auto const& member:p->GetGroup()->GetMemberSlots()){
        if(!member.guid.IsPlayer()||!bodies.insert(member.guid.GetCounter()).second)return false;
    }
    unsigned i=0;for(auto body:bodies)if(i>=5||v->request.roster[i++].body!=body)return false;
    if(i!=5)return false;
    return p->soulEncounterMail.MeleeImpact(v->request,AiMmoContinuousDuel::Now(),NativeGate());
}
}
