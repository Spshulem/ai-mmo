#pragma once
#include "AiMmoRendezvous.h"
#include "PlayerbotAI.h"
#include "AiObjectContext.h"
#include "Playerbots.h"
#include "TravelMgr.h"
#include "Timer.h"
#include <cstdlib>

// One actor-owned travel leg. No peer pointers, teleport, trade or completion
// credit. The durable bilateral meeting dispatcher must be implemented before
// enabling the private trial gate. Restart never authorizes a replay.
struct AiMmoRendezvousTarget
{
    static bool Eligible(PlayerbotAI* ai)
    {
        auto* p = ai->GetBot();
        return p && p->IsInWorld() && p->IsAlive() && !p->IsInCombat() && !p->GetGroup() &&
            !p->InBattleground() && !p->InBattlegroundQueue() && !p->IsBeingTeleported() &&
            !p->IsInFlight() && !p->GetTradeData() && !p->IsNonMeleeSpellCast(false) &&
            !ai->HasRealPlayerMaster() && WorldPosition(p).isOverworld() &&
            !std::holds_alternative<NewRpgInfo::DoQuest>(ai->rpgInfo.data);
    }
    WorldPosition point;
    AiMmoRendezvous::Leg leg;
    struct Destination : TravelDestination
    {
        AiMmoRendezvousTarget* owner;
        PlayerbotAI* ai;
        uint32 phase;
        Destination(AiMmoRendezvousTarget* target, PlayerbotAI* botAI)
            : TravelDestination(2.0f, 5.0f), owner(target), ai(botAI), phase(botAI->GetBot()->GetPhaseMask()) {}
        bool isActive(Player* p) override
        {
            if (!p) return false;
            bool const eligible = p == ai->GetBot() && Eligible(ai) && p->GetMapId() == owner->point.GetMapId() && p->GetPhaseMask() == phase;
            return owner->leg.Observe(getMSTime(), p->GetDistance(owner->point), eligible) == AiMmoRendezvous::Leg::State::Traveling;
        }
        std::string const getName() override { return "AiMmoRendezvousDestination"; }
        std::string const getTitle() override { return "agreed meeting point"; }
    } destination;
    AiMmoRendezvousTarget(PlayerbotAI* ai, CreatureData const& spawn)
        : point(spawn.mapid, spawn.posX, spawn.posY, spawn.posZ, spawn.orientation), destination(this, ai)
    {
        destination.addPoint(&point);
        leg.Start(getMSTime(), ai->GetBot()->GetDistance(point));
    }
};

inline bool AiMmoRendezvousAuthorized(PlayerbotAI* ai, std::string const& text)
{
    AiMmoRendezvous::Command command;
    char const* trial = std::getenv("AI_MMO_RENDEZVOUS_TRIAL_ID");
    char const* enabled = std::getenv("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED");
    char const* spawnText = std::getenv("AI_MMO_RENDEZVOUS_SPAWN_ID");
    uint32 spawn = 0;
    return ai && ai->GetBot() && enabled && std::string(enabled) == "1" && trial && spawnText && AiMmoRendezvous::Number(spawnText, spawn) &&
        AiMmoRendezvous::Parse(text, command) && command.operation == trial && command.spawn == spawn &&
        AiMmoRendezvous::Selected(std::getenv("AI_MMO_RENDEZVOUS_FIRST_GUID"),
            std::getenv("AI_MMO_RENDEZVOUS_SECOND_GUID"), ai->GetBot()->GetGUID().GetCounter());
}

inline bool InstallAiMmoRendezvous(PlayerbotAI* ai, std::string const& text)
{
    if (!AiMmoRendezvousAuthorized(ai, text) || !AiMmoRendezvousTarget::Eligible(ai) || ai->rendezvousTarget ||
        !ai->HasStrategy("travel", BOT_STATE_NON_COMBAT)) return false;
    AiMmoRendezvous::Command command;
    if (!AiMmoRendezvous::Parse(text, command)) return false;
    auto* bot = ai->GetBot();
    auto const* spawn = sObjectMgr->GetCreatureData(command.spawn);
    if (!spawn || spawn->mapid != bot->GetMapId() || !(spawn->phaseMask & bot->GetPhaseMask())) return false;
    auto const* info = sObjectMgr->GetCreatureTemplate(spawn->id1);
    auto const* faction = info ? sFactionTemplateStore.LookupEntry(info->faction) : nullptr;
    if (!faction || Unit::GetFactionReactionTo(bot->GetFactionTemplateEntry(), faction) < REP_NEUTRAL) return false;
    auto* target = ai->GetAiObjectContext()->GetValue<TravelTarget*>("travel target")->Get();
    if (!target || target->isForced()) return false;
    auto meeting = std::make_shared<AiMmoRendezvousTarget>(ai, *spawn);
    if (meeting->leg.state != AiMmoRendezvous::Leg::State::Traveling) return false;
    target->setTarget(&meeting->destination, &meeting->point);
    target->setForced(false); // Preserve native retry and inactivity checks.
    target->setRadius(5.0f);
    target->setExpireIn(300000);
    ai->rendezvousTarget = meeting;
    return true;
}
