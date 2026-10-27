#pragma once
#include "AiMmoDungeonLootReplay.h"
#include "AiMmoDungeonLootConsent.h"
#include "AiMmoDungeonEncounterImpact.h"
#include "LootMgr.h"
#include "WorldPacket.h"
#include "Opcodes.h"

namespace AiMmoDungeonLoot
{
inline bool Enabled(){auto* v=std::getenv("AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED");
    return AiMmoDungeonEncounterAuthority::Enabled()&&v&&std::string(v)=="1";}
// Actual current owned Player/corpse values, never peer Player pointers.
inline Creature* Scope(Player* p,Request const& r,bool opened=false)
{
    auto* ai=p?GET_PLAYERBOT_AI(p):nullptr;auto now=AiMmoContinuousDuel::Now();
    if(!Enabled()||!ai||ai->IsRealPlayer()||ai->HasRealPlayerMaster()||!Valid(r,now,AiMmoContinuousDuel::Selected)||
        p->GetGUID().GetCounter()!=r.body||p->soulChatAuthority.Generation()!=r.nativeGeneration||
        AiMmoDungeonEncounterAuthority::NativeBoot()!=r.boot||!p->IsAlive()||!p->IsInWorld()||
        p->IsDuringRemoveFromWorld()||p->IsBeingTeleported()||p->IsInFlight()||p->GetTradeData()||
        p->IsInCombat()||p->IsNonMeleeSpellCast(false)||p->InBattleground()||p->InBattlegroundQueue()||
        !p->GetSession()||!p->GetSession()->IsBot()||p->GetSession()->isLogingOut()||
        (opened?p->GetLootGUID()!=ObjectGuid(r.target):bool(p->GetLootGUID()))||
        !p->GetMap()||!p->GetMap()->IsDungeon()||p->GetMapId()!=r.map||p->GetInstanceId()!=r.instance||
        p->GetPhaseMask()!=r.phase||p->soulGathering.Active()||p->soulDuel.Active()||ai->instanceExit.Active()||
        ai->auctionTravel.Active()||ai->rendezvousTarget||ai->reagentTravel.valid)return nullptr;
    auto* quest=std::get_if<NewRpgInfo::DoQuest>(&ai->rpgInfo.data);
    if(quest&&!quest->commitmentId.empty())return nullptr;
    if(opened){auto permission=p->soulDungeonLoot.Read();
        if(!permission||!(permission->request==r)||permission->phase!="executing")return nullptr;}
    auto actor=p->soulEncounterMail.ReadActor();auto defeat=p->soulEncounterMail.ReadNativeDefeat();
    if(!actor||!defeat||actor->boot!=r.boot||actor->nativeGeneration!=r.nativeGeneration||
        actor->actorGeneration!=r.actorGeneration||defeat->action!=r.action||defeat->observed!=r.defeatAt)return nullptr;
    auto const& origin=defeat->request;
    if(origin.boot!=r.boot||origin.body!=r.body||origin.run!=r.encounter||origin.dispatch!=r.dispatch||
        origin.map!=r.map||origin.instance!=r.instance||origin.group!=r.group||origin.phase!=r.phase||
        origin.targetPhase!=r.targetPhase||origin.targetGuid!=r.target||origin.targetEntry!=r.entry)return nullptr;
    bool own=false;
    for(unsigned i=0;i<5;++i){auto const& m=origin.roster[i];if(m.body!=r.roster[i])return nullptr;
        if(m.body==r.body)own=m.lease==r.defeatLease&&m.nativeGeneration==r.nativeGeneration&&m.actorGeneration==r.actorGeneration;}
    auto* group=p->GetGroup();
    if(!own||!group||!group->isLFGGroup()||group->isRaidGroup()||group->isBGGroup()||group->isBFGroup()||
        group->GetMembersCount()!=5||group->GetGUID().GetCounter()!=r.group||group->GetLootMethod()!=r.method)return nullptr;
    std::set<uint32_t> bodies;
    for(auto const& m:group->GetMemberSlots())if(!m.guid.IsPlayer()||!bodies.insert(m.guid.GetCounter()).second)return nullptr;
    unsigned i=0;for(auto body:bodies)if(i>=5||r.roster[i++]!=body)return nullptr;
    if(i!=5)return nullptr;
    auto* corpse=p->GetMap()->GetCreature(ObjectGuid(r.target));
    if(!corpse||corpse->IsAlive()||!corpse->IsInWorld()||corpse->GetEntry()!=r.entry||corpse->GetPhaseMask()!=r.targetPhase||
        corpse->IsPet()||corpse->GetOwnerGUID()||corpse->GetCharmerGUID()||!p->isAllowedToLoot(corpse)||
        p->GetDistance(corpse)>5.0f||!p->IsWithinLOSInMap(corpse)||r.slot>=corpse->loot.items.size()||
        (corpse->loot.loot_type!=LOOT_NONE&&corpse->loot.loot_type!=LOOT_CORPSE))return nullptr;
    auto const& item=corpse->loot.items[r.slot];
    if(item.is_looted||item.freeforall||item.needs_quest||item.is_blocked||item.itemid!=r.item||item.count!=r.count||
        !item.AllowedForPlayer(p,corpse->GetGUID())||
        (!item.rollWinnerGUID.IsEmpty()&&item.rollWinnerGUID!=p->GetGUID()))return nullptr;
    return corpse;
}
inline bool Pulse(PlayerbotAI* ai)
{
    auto* p=ai?ai->GetBot():nullptr;if(!p)return false;
    auto view=p->soulDungeonLoot.Read();if(!view||view->phase!="pending")return false;
    auto const r=view->request;auto now=AiMmoContinuousDuel::Now();
    bool ready=Scope(p,r)!=nullptr;
    if(!p->soulDungeonLoot.Begin(r,now,ready,[now](Request const& exact){
        return ReserveOnce(exact,now,AiMmoContinuousDuel::Selected);}))return true;
    if(!PersistedCurrent(r)||!Scope(p,r)){
        p->soulDungeonLoot.Finish(r,AiMmoContinuousDuel::Now(),"native_consent_or_transport_uncertain");return true;
    }
    // Normal corpse opening owns distribution/roll initialization and rights.
    // Opening is not custody. Recheck the exact ordinary slot afterward and
    // attempt exactly one normal opcode: never money, a peer item, or a loop.
    p->StopMoving();p->GetMotionMaster()->Clear(false);
    auto permission=p->soulDungeonLoot.Read();
    if(permission&&permission->request==r&&permission->phase=="executing"&&Scope(p,r))
        p->SendLoot(ObjectGuid(r.target),LOOT_CORPSE);
    if(Scope(p,r,true)){
        if(PersistedCurrent(r)&&Scope(p,r,true)){
            WorldPacket packet(CMSG_AUTOSTORE_LOOT_ITEM,1);packet<<uint8(r.slot);
            p->GetSession()->HandleAutostoreLootItemOpcode(packet);
        }else{
            p->soulDungeonLoot.Finish(r,AiMmoContinuousDuel::Now(),"native_consent_or_transport_uncertain");
        }
    }
    if(p->GetLootGUID()==ObjectGuid(r.target))p->GetSession()->DoLootRelease(ObjectGuid(r.target));
    p->soulDungeonLoot.Finish(r,AiMmoContinuousDuel::Now(),"native_slot_attempt_without_custody");return true;
}
}
