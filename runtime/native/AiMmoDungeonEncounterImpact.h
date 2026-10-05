#pragma once
#include "Player.h"
#include "Group.h"
#include "Creature.h"
#include "Map.h"
#include "AiMmoDungeonEncounterGate.h"

namespace AiMmoDungeonEncounterAuthority
{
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
