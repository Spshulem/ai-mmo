#pragma once
#include "AiMmoDungeonEncounterSpell.h"
#include "Spell.h"

namespace AiMmoDungeonEncounterAuthority
{
// Lives only on the stack of actual Unit::Kill. No pointer enters a mailbox,
// callback, shared gate or retained receipt. Merely finding a corpse is not
// evidence that this actor's finite action caused its death.
class ScopedNativeDefeat
{
    Player* owner=nullptr;
    Unit* victim=nullptr;
    Request request;
    std::string action;
    uint32_t spellId=0;
    uint64_t generation=0;
public:
    ScopedNativeDefeat(Unit* killer,Unit* target,WeaponAttackType attack,SpellInfo const* info,Spell const* spell)
    {
        auto* p=killer?killer->ToPlayer():nullptr;
        auto view=p?p->soulEncounterMail.Read():std::nullopt;
        if(!p||!target||!target->IsAlive()||!view||target->GetGUID().GetRawValue()!=view->request.targetGuid||
            !CurrentEncounterScope(p,view->request))return;
        auto now=AiMmoContinuousDuel::Now();
        if(!info&&!spell&&attack==BASE_ATTACK){
            auto swing=p->soulEncounterMail.ReadMelee();
            if(!swing||!AllowsMeleeImpact(p,target))return;
            action=swing->id;
        }else{
            auto cast=p->soulEncounterMail.ReadCast();
            if(!info||!spell||!cast||cast->heal||spell->GetSoulDungeonCastAction()!=cast->id||
                !p->soulEncounterMail.CastEffectCurrent(view->request,info->Id,view->request.targetGuid,false,now,NativeGate()))return;
            action=cast->id;spellId=info->Id;
        }
        owner=p;victim=target;request=view->request;generation=p->soulChatAuthority.Generation();
    }
    ~ScopedNativeDefeat()
    {
        auto* motor=std::getenv("AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED");
        if(!owner||!Enabled()||!motor||std::string(motor)!="1"||!owner->IsAlive()||!owner->IsInWorld()||
            !victim||victim->IsAlive()||!victim->IsInWorld()||owner->GetMap()!=victim->GetMap()||
            NativeBoot()!=request.boot||owner->soulChatAuthority.Generation()!=generation||
            !owner->GetGroup()||owner->GetGroup()->GetGUID().GetCounter()!=request.group||owner->GetGroup()->GetMembersCount()!=5||
            owner->GetMapId()!=request.map||owner->GetInstanceId()!=request.instance||
            owner->GetPhaseMask()!=request.phase||victim->GetPhaseMask()!=request.targetPhase||
            victim->GetGUID().GetRawValue()!=request.targetGuid)return;
        owner->soulEncounterMail.RecordNativeDefeat(request,action,spellId,true,AiMmoContinuousDuel::Now(),NativeGate());
    }
    ScopedNativeDefeat(ScopedNativeDefeat const&)=delete;
    ScopedNativeDefeat& operator=(ScopedNativeDefeat const&)=delete;
};
}
