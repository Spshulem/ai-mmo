#pragma once
#include "AiMmoNativeTime.h"
#include "AiMmoContinuousDuel.h"
#include "AiMmoSpellCompletion.h"
#include "Player.h"

namespace AiMmoNativeTime
{
struct MeleeImpactToken {Sample scope;uint64_t before=0;};
inline std::optional<MeleeImpactToken> BeforeMeleeDamage(Unit* attacker,Unit* victim,
    DamageEffectType type,CleanDamage const* clean,SpellInfo const* info,Spell const* spell)
{
    auto* p=attacker?attacker->ToPlayer():nullptr;
    if(!p||!victim||type!=DIRECT_DAMAGE||!clean||info||spell||!victim->IsAlive()||
        p->GetVictim()!=victim||!AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter()))return {};
    auto scope=MeleeScope(p->GetGUID().GetCounter(),p->soulChatAuthority.Generation(),
        victim->GetGUID().GetRawValue(),AiMmoContinuousDuel::Now());
    return scope?std::optional<MeleeImpactToken>{{*scope,victim->GetHealth()}}:std::nullopt;
}
inline void AfterMeleeDamage(std::optional<MeleeImpactToken> const& token,Unit* attacker,Unit* victim)
{
    auto* p=attacker?attacker->ToPlayer():nullptr;
    if(!token||!p||!victim||p->GetGUID().GetCounter()!=token->scope.body||
        p->soulChatAuthority.Generation()!=token->scope.generation||
        victim->GetGUID().GetRawValue()!=token->scope.enemy||victim->GetHealth()>=token->before)return;
    RecordMeleeImpact(token->scope,AiMmoContinuousDuel::Now(),AiMmoSpellCompletion::ClockNow(),token->before-victim->GetHealth());
}
}
