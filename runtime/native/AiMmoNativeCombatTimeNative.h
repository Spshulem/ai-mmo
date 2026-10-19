#pragma once
#include "AiMmoNativeTime.h"
#include "AiMmoOwnedQuestTarget.h"
#include "LootValues.h"
#include "ObjectMgr.h"

namespace AiMmoNativeTime
{
// Read the already admitted, exact quest owner. Do not call Active(), which
// may retire authority, or use ordinary XP targets as proof of quest scope.
inline void CaptureQuestCombat(PlayerbotAI* ai,Sample& s)
{
    Player* p=ai?ai->GetBot():nullptr;
    auto const* q=ai?std::get_if<NewRpgInfo::DoQuest>(&ai->rpgInfo.data):nullptr;
    if(!s.eligible||!s.lease.empty()||!p||!q||p->GetGroup()||p->InBattleground()||p->duel||p->isMoving()||
        ai->questControl.Revoked(q->commitmentId)||p->GetQuestStatus(q->questId)!=QUEST_STATUS_INCOMPLETE)return;
    auto request=ai->questActivity.ObserveCurrent(s.wall,q->questId,0,q->commitmentId);
    auto admitted=ai->questActivity.ObserveAdmittedSteady(s.wall,q->questId,0,q->commitmentId);
    auto* target=p->GetVictim();
    if(!request||!admitted||!target||!target->ToCreature()||!target->IsInWorld()||!target->IsAlive()||
        !p->IsValidAttackTarget(target)||p->GetMap()!=target->GetMap()||!p->InSamePhase(target)||
        !p->IsWithinLOSInMap(target))return;
    auto const* quest=sObjectMgr->GetQuestTemplate(q->questId);
    auto const& statuses=p->getQuestStatusMap();auto status=statuses.find(q->questId);
    if(!quest||status==statuses.end()||!AiMmoOwnedQuestTarget::Needed(*quest,status->second,target->GetEntry(),
        [target](uint32 item,uint32 entry){return entry==target->GetEntry()&&AiMmoOwnedQuestTarget::DropsItem(
            DropMapValue::GetLootTemplate(target->GetGUID(),LOOT_CORPSE),item);}))return;
    auto* cast=p->GetCurrentSpell(CURRENT_GENERIC_SPELL);
    if(cast){
        if(cast->getState()!=SPELL_STATE_PREPARING||!cast->GetSpellInfo()||cast->GetSpellInfo()->IsPositive()||
            cast->GetCaster()!=p||cast->GetOriginalCaster()!=p||cast->IsTriggered()||
            cast->m_targets.GetUnitTargetGUID()!=target->GetGUID()||cast->GetCastTimeRemaining()<=0||
            cast->AiMmoCreatedSteady()<=admitted||cast->AiMmoCreatedSteady()>s.steady)return;
        auto observation=cast->ObserveAiMmoCompletion();
        if(!observation||observation->Read()!=AiMmoSpellCompletion::State::Pending)return;
        s.casting=true;s.cast=observation->Identity();s.spell=cast->GetSpellInfo()->Id;s.remaining=cast->GetCastTimeRemaining();
    }else{
        if(p->IsNonMeleeSpellCast(false)||!p->HasUnitState(UNIT_STATE_MELEE_ATTACKING)||!p->IsWithinMeleeRange(target))return;
        s.melee=true;
    }
    s.lease=request->commitment;s.adapter="quest";s.target=request->quest;s.expires=request->expires;
    s.enemy=target->GetGUID().GetRawValue();
}
inline void CaptureDuelMelee(PlayerbotAI* ai,Sample& s)
{
    Player* p=ai?ai->GetBot():nullptr;auto* peer=p&&p->duel?p->duel->Opponent:nullptr;
    if(!s.eligible||!s.lease.empty()||!p||!peer||!AiMmoContinuousDuel::Enabled()||
        !AiMmoContinuousDuel::Safe(p,true)||!AiMmoContinuousDuel::Safe(peer,true)||
        !AiMmoContinuousDuel::CurrentNativePair(p,peer,s.wall)||
        p->soulDuel.phase!="started"||peer->soulDuel.phase!="started"||
        p->duel->State!=DUEL_STATE_IN_PROGRESS||peer->duel->State!=DUEL_STATE_IN_PROGRESS||
        !p->soulDuel.startedSteady||p->soulDuel.startedSteady!=peer->soulDuel.startedSteady||
        p->isMoving()||p->IsNonMeleeSpellCast(false)||p->GetVictim()!=peer||
        !p->HasUnitState(UNIT_STATE_MELEE_ATTACKING)||!p->IsWithinMeleeRange(peer)||!p->IsWithinLOSInMap(peer))return;
    auto const& r=p->soulDuel.request;
    s.lease=r.lease;s.adapter="duel";s.target=r.peer;s.expires=r.expires;
    s.pair=r.pair;s.peerLease=r.peerLease;s.peerGeneration=r.peerGeneration;s.enemy=peer->GetGUID().GetRawValue();s.melee=true;
}
}
