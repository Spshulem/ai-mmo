#pragma once
#include "AiMmoCoordinationAttack.h"
#include "AiMmoContinuousDuel.h"
#include "Player.h"
#include "Group.h"
#include "ObjectAccessor.h"
#include "WorldSession.h"
#include "Spell.h"
#include "SpellInfo.h"
#include <sstream>

namespace AiMmoCoordinationAttack
{
inline bool ActorScope(Player* bot,Player* peer,AiMmoCoordinationBinding::Request const& r)
{
    std::string boot;
    {std::lock_guard<std::mutex> lock(AiMmoContinuousDuel::bootMutex);boot=AiMmoContinuousDuel::currentBoot;}
    if(!bot||!peer||bot==peer||boot!=r.boot||!AiMmoContinuousDuel::Selected(bot->GetGUID().GetCounter())||
        bot->GetGUID().GetCounter()!=r.body||peer->GetGUID().GetCounter()!=r.peer||
        bot->soulChatAuthority.Generation()!=r.generation||peer->soulChatAuthority.Generation()!=r.peerGeneration||
        !bot->IsInWorld()||!peer->IsInWorld()||bot->IsDuringRemoveFromWorld()||peer->IsDuringRemoveFromWorld()||
        !bot->GetSession()||!bot->GetSession()->IsBot()||bot->GetSession()->isLogingOut()||
        !peer->GetSession()||peer->GetSession()->isLogingOut()||
        bot->IsBeingTeleported()||peer->IsBeingTeleported()||bot->IsInFlight()||peer->IsInFlight()||
        bot->GetTransport()||peer->GetTransport()||bot->GetTradeData()||peer->GetTradeData()||
        !bot->GetGroup()||bot->GetGroup()!=peer->GetGroup()||bot->GetGroup()->GetLeaderGUID()!=peer->GetGUID()||
        bot->GetTeamId()!=peer->GetTeamId()||bot->GetMapId()!=peer->GetMapId()||
        bot->GetInstanceId()!=peer->GetInstanceId()||!(bot->GetPhaseMask()&peer->GetPhaseMask()))return false;
    std::ostringstream s;
    s<<r.boot<<':'<<r.body<<':'<<r.generation<<':'<<r.peer<<':'<<r.peerGeneration<<':'
        <<bot->GetMapId()<<':'<<bot->GetInstanceId()<<':'<<bot->GetPhaseMask()<<':'<<peer->GetPhaseMask()<<':'
        <<bot->GetGroup()->GetGUID().GetRawValue()<<':'<<r.target<<':'<<r.command;
    return s.str()==r.snapshot;
}
inline bool DamageScope(Player* bot,Player* peer,Unit* target,AiMmoCoordinationBinding::Request const& r,bool terminal)
{
    if(!ActorScope(bot,peer,r)||!bot->IsAlive()||!peer->IsAlive()||!target||!target->IsInWorld()||
        target->GetGUID().GetRawValue()!=r.target||target->GetMapId()!=bot->GetMapId()||
        target->GetInstanceId()!=bot->GetInstanceId()||!(target->GetPhaseMask()&bot->GetPhaseMask()))return false;
    // A native lethal hit can clear selection/victim before Kill returns. Its
    // pre-impact token already bound the original target; do not require a dead
    // object to remain attackable merely to report the actual health loss.
    if(terminal&&!target->IsAlive()&&target->GetHealth()==0)return true;
    return target->IsAlive()&&bot->IsValidAttackTarget(target)&&bot->GetVictim()==target&&
        peer->GetTarget().GetRawValue()==r.target;
}
struct Token{AiMmoCoordinationBinding::Request request;Impact impact;};
inline std::optional<Token> BeforeDamage(Unit* attacker,Unit* victim,DamageEffectType type,
    CleanDamage const* clean,SpellInfo const* info,Spell const* spell)
{
    auto* bot=attacker?attacker->ToPlayer():nullptr;
    if(!bot||!victim||!AiMmoContinuousDuel::Selected(bot->GetGUID().GetCounter()))return std::nullopt;
    std::optional<AiMmoCoordinationBinding::Request> r;
    {std::lock_guard<std::mutex> lock(mutex);r=ledger.Current(bot->GetGUID().GetCounter(),
        bot->soulChatAuthority.Generation(),AiMmoContinuousDuel::Now());}
    if(!r)return std::nullopt;
    auto* peer=bot->GetGroup()?ObjectAccessor::FindConnectedPlayer(bot->GetGroup()->GetLeaderGUID()):nullptr;
    if(!DamageScope(bot,peer,victim,*r,false))return std::nullopt;
    Impact hit;hit.target=victim->GetGUID().GetRawValue();hit.healthBefore=victim->GetHealth();
    hit.weapon=type==DIRECT_DAMAGE&&clean&&!info&&!spell;
    if(!hit.weapon){
        // No old projectile, pet/proxy, periodic aura, reflected or triggered
        // proc can borrow a newly accepted callout's attribution.
        if(type!=SPELL_DIRECT_DAMAGE||!info||!spell||spell->GetSpellInfo()!=info||
            spell->GetCaster()!=bot||spell->GetOriginalCaster()!=bot||spell->IsTriggered()||
            spell->m_targets.GetUnitTargetGUID().GetRawValue()!=r->target)return std::nullopt;
        hit.spell=info->Id;hit.castCreated=spell->AiMmoCreatedSteady();
    }
    return Token{*r,hit};
}
inline void AfterDamage(std::optional<Token> const& token,Unit* attacker,Unit* victim)
{
    if(!token||!attacker||!victim)return;
    auto* bot=attacker->ToPlayer();auto const& r=token->request;
    auto* peer=bot&&bot->GetGroup()?ObjectAccessor::FindConnectedPlayer(bot->GetGroup()->GetLeaderGUID()):nullptr;
    auto hit=token->impact;hit.healthAfter=victim->GetHealth();
    hit.damage=hit.healthBefore>hit.healthAfter?hit.healthBefore-hit.healthAfter:0;
    hit.wall=AiMmoContinuousDuel::Now();hit.steady=AiMmoSpellCompletion::ClockNow();
    hit.scope=DamageScope(bot,peer,victim,r,true);
    std::lock_guard<std::mutex> lock(mutex);
    if(auto* track=ledger.Get(r.body,r.generation,r.decision))track->Record(hit);
}
}
