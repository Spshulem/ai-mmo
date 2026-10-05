#pragma once
#include "AiMmoDungeonEncounterImpact.h"
#include "SpellInfo.h"
#include "SpellMgr.h"

namespace AiMmoDungeonEncounterAuthority
{
// This vertical slice admits direct single-unit class damage/healing only.
// Auras, channels, triggered/proc chains, AoE, items and GO effects need their
// own impact/lifetime binding; do not silently admit them as direct casts.
inline bool DirectLearnedSpell(Player* p,SpellInfo const* info,bool heal)
{
    if(!p||!info||info->IsPassive()||info->IsChanneled()||info->CalcCastTime(p)>5000||!p->HasSpell(info->Id)||
        info->PowerType<POWER_MANA||info->PowerType>=MAX_POWERS)return false;
    auto it=p->GetSpellMap().find(info->Id);
    if(it==p->GetSpellMap().end()||!it->second||!it->second->Active||it->second->State==PLAYERSPELL_REMOVED||
        !it->second->IsInSpec(p->GetActiveSpec()))return false;
    bool useful=false;
    for(auto const& e:info->Effects){
        if(!e.IsEffect())continue;
        if(e.Effect!=(heal?SPELL_EFFECT_HEAL:SPELL_EFFECT_SCHOOL_DAMAGE)||e.TargetB.GetTarget()!=Targets(0))return false;
        auto target=e.TargetA.GetTarget();
        if(target!=(heal?TARGET_UNIT_TARGET_ALLY:TARGET_UNIT_TARGET_ENEMY)&&target!=TARGET_UNIT_TARGET_ANY)return false;
        useful=true;
    }
    return useful;
}
inline Unit* CastRecipient(Player* p,Request const& r,uint64_t guid,bool heal)
{
    if(!p||!p->GetMap())return nullptr;
    if(!heal)return guid==r.targetGuid?p->GetMap()->GetCreature(ObjectGuid(guid)):nullptr;
    for(auto const& m:r.roster)if(guid==m.body){
        // Resolve only approved current-group references, never a global player search.
        Player* peer=nullptr;unsigned scanned=0;auto* group=p->GetGroup();if(!group)return nullptr;
        for(auto* ref=group->GetFirstMember();ref;ref=ref->next()){
            if(++scanned>5)return nullptr;auto* member=ref->GetSource();
            if(member&&member->GetGUID().GetRawValue()==guid&&member->GetMap()==p->GetMap())peer=member;
        }
        auto a=peer?peer->soulEncounterMail.ReadActor():std::nullopt;
        if(!peer||!a||!peer->IsAlive()||!peer->IsInWorld()||peer->GetMap()!=p->GetMap()||!p->InSamePhase(peer)||
            peer->GetGroup()!=p->GetGroup()||!p->IsFriendlyTo(peer)||peer->soulChatAuthority.Generation()!=m.nativeGeneration||
            a->boot!=r.boot||a->nativeGeneration!=m.nativeGeneration||a->actorGeneration!=m.actorGeneration)return nullptr;
        return peer;
    }
    return nullptr;
}
inline Player* EncounterSpellOwner(Unit* unit)
{
    auto* p=unit?unit->GetCharmerOrOwnerPlayerOrPlayerItself():nullptr;
    if(!p)return nullptr;auto c=p->soulEncounterMail.ReadCast();
    return GuardedOwner(unit)||(c&&c->executing)?p:nullptr;
}
inline bool AllowsSpellCast(Unit* caster,SpellInfo const* info,std::string const& id,uint64_t recipient)
{
    auto* p=EncounterSpellOwner(caster);
    if(!p&&id.empty())return true;
    if(!p)p=caster?caster->ToPlayer():nullptr;
    auto v=p?p->soulEncounterMail.Read():std::nullopt;auto c=p?p->soulEncounterMail.ReadCast():std::nullopt;
    if(!p||caster!=p||!v||!c||!info||!CurrentEncounterScope(p,v->request)||!DirectLearnedSpell(p,info,c->heal))return false;
    auto* target=CastRecipient(p,v->request,recipient,c->heal);
    return target&&p->IsWithinLOSInMap(target)&&p->GetDistance(target)<=info->GetMaxRange(c->heal,p)&&
        p->soulEncounterMail.CastCurrent(v->request,id,info->Id,recipient,AiMmoContinuousDuel::Now(),NativeGate());
}
class ScopedCastImpact
{
    Player* owner=nullptr;std::string id;
public:
    bool allowed=false;
    ScopedCastImpact(Unit* caster,SpellInfo const* info,std::string const& action,uint64_t recipient):id(action)
    {
        allowed=AllowsSpellCast(caster,info,action,recipient);if(!allowed)return;
        auto* p=EncounterSpellOwner(caster);if(!p&&action.empty())return;
        if(!p)p=caster?caster->ToPlayer():nullptr;
        auto v=p?p->soulEncounterMail.Read():std::nullopt;
        if(!v||!info||!p->soulEncounterMail.BeginCastImpact(v->request,action,info->Id,recipient,
            AiMmoContinuousDuel::Now(),NativeGate())){allowed=false;return;}owner=p;
    }
    ~ScopedCastImpact(){if(owner)owner->soulEncounterMail.EndCastImpact(id);}
    ScopedCastImpact(ScopedCastImpact const&)=delete;
};
inline bool AllowsEncounterDamage(Unit* caster,Unit* target,DamageEffectType kind,SpellInfo const* info)
{
    auto* p=EncounterSpellOwner(caster);if(!p)return true;
    auto v=p->soulEncounterMail.Read();
    if(kind==DIRECT_DAMAGE&&!info)return v&&CurrentEncounterScope(p,v->request)&&AllowsMeleeImpact(caster,target);
    return caster==p&&target&&v&&kind==SPELL_DIRECT_DAMAGE&&info&&CurrentEncounterScope(p,v->request)&&
        p->soulEncounterMail.CastEffectCurrent(v->request,info->Id,target->GetGUID().GetRawValue(),false,AiMmoContinuousDuel::Now(),NativeGate());
}
inline bool AllowsEncounterHeal(Unit* caster,Unit* target)
{
    auto* p=EncounterSpellOwner(caster);if(!p)return true;auto v=p->soulEncounterMail.Read();
    return caster==p&&target&&v&&CurrentEncounterScope(p,v->request)&&
        CastRecipient(p,v->request,target->GetGUID().GetRawValue(),true)==target&&
        p->soulEncounterMail.CastEffectCurrent(v->request,0,target->GetGUID().GetRawValue(),true,AiMmoContinuousDuel::Now(),NativeGate());
}
}
