#pragma once
#include "AiMmoDungeonEncounterSpell.h"
#include "Spell.h"

namespace AiMmoDungeonEncounterAuthority
{
inline bool BoundOwnedCast(Player* p)
{
    auto c=p?p->soulEncounterMail.ReadCast():std::nullopt;
    auto* spell=p?p->GetCurrentSpell(CURRENT_GENERIC_SPELL):nullptr;
    return c&&spell&&spell->GetSoulDungeonCastAction()==c->id&&spell->GetSpellInfo()->Id==c->spell&&
        AllowsSpellCast(p,spell->GetSpellInfo(),c->id,c->recipient);
}
inline void UpdateCastAction(Unit* unit)
{
    auto* p=unit?unit->ToPlayer():nullptr;if(!p)return;auto c=p->soulEncounterMail.ReadCast();
    if(!c||!c->executing)return;
    if(c->completion&&c->completion->Read()!=AiMmoSpellCompletion::State::Pending){p->soulEncounterMail.FinishCast(c->id);return;}
    auto* info=sSpellMgr->GetSpellInfo(c->spell);
    if(!AllowsSpellCast(p,info,c->id,c->recipient)){
        // Cancel only this exact Spell instance, never a new body's cast or a
        // different action with the same spell ID. Delayed impacts stay denied.
        auto* spell=p->GetCurrentSpell(CURRENT_GENERIC_SPELL);
        if(spell&&spell->GetSoulDungeonCastAction()==c->id)p->InterruptNonMeleeSpells(false,c->spell);
        p->soulEncounterMail.FinishCast(c->id);
    }
}
inline std::optional<Mailbox::CastOffer> ObserveCastOffer(Player* p,Request const& r)
{
    if(!CurrentEncounterScope(p,r)||!NativeGate().Allows(r,AiMmoContinuousDuel::Now())||p->IsNonMeleeSpellCast(false))return {};
    uint32_t role=0;for(auto const& m:r.roster)if(m.body==r.body)role=m.role;
    bool heal=role==4;Unit* recipient=CastRecipient(p,r,r.targetGuid,false);
    if(heal){
        recipient=nullptr;float lowest=80;
        for(auto const& m:r.roster){auto* peer=CastRecipient(p,r,m.body,true);
            if(peer&&peer->GetHealthPct()<lowest){lowest=peer->GetHealthPct();recipient=peer;}}
    }
    if(!recipient)return {};
    uint32_t chosen=0;unsigned scanned=0;
    for(auto const& known:p->GetSpellMap()){
        if(++scanned>512)return {}; // bounded without depending on hash order
        auto* info=sSpellMgr->GetSpellInfo(known.first);
        if(!DirectLearnedSpell(p,info,heal)||p->HasSpellCooldown(known.first)||
            !p->IsWithinLOSInMap(recipient)||p->GetDistance(recipient)>info->GetMaxRange(heal,p)||
            info->CalcPowerCost(p,info->GetSchoolMask())>int32(p->GetPower(Powers(info->PowerType))))continue;
        if(known.first>chosen)chosen=known.first;
    }
    if(!chosen)return {};
    return Mailbox::CastOffer{chosen,recipient->GetGUID().GetRawValue(),AiMmoContinuousDuel::Now(),heal};
}
inline void DriveCast(Player* p,Request const& r,Snapshot const& snapshot)
{
    UpdateCastAction(p);auto c=p->soulEncounterMail.ReadCast();if(!c||c->spent)return;
    auto* info=sSpellMgr->GetSpellInfo(c->spell);auto* recipient=CastRecipient(p,r,c->recipient,c->heal);
    bool learned=CurrentEncounterScope(p,r)&&recipient&&DirectLearnedSpell(p,info,c->heal)&&
        !p->IsNonMeleeSpellCast(false)&&!p->HasSpellCooldown(c->spell)&&
        p->IsWithinLOSInMap(recipient)&&p->GetDistance(recipient)<=info->GetMaxRange(c->heal,p);
    if(!p->soulEncounterMail.BeginCast(r,snapshot,AiMmoContinuousDuel::Now(),NativeGate(),learned))return;
    p->GetMotionMaster()->Clear(false);p->StopMoving();
    auto* spell=new Spell(p,info,TRIGGERED_NONE);
    if(!spell->BindSoulDungeonCastAction(c->id)||!p->soulEncounterMail.AttachCastCompletion(c->id,spell->ObserveAiMmoCompletion())){
        delete spell;p->soulEncounterMail.FinishCast(c->id);return;
    }
    SpellCastTargets targets;targets.SetUnitTarget(recipient);
    spell->prepare(&targets); // Native checks, cast time, costs, cooldowns and hit mechanics. No pointer retained.
}
}
