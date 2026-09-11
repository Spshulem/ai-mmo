#pragma once
#include "AiMmoRendezvous.h"
#include "AiMmoMeetingPermit.h"
#include "PlayerbotAI.h"
#include "AiObjectContext.h"
#include "Playerbots.h"
#include "TravelMgr.h"
#include "Timer.h"
#include "UpdateTime.h"
#include "MovementActions.h"
#include "PathGenerator.h"
#include <algorithm>
#include <cstdlib>
#include <chrono>

inline bool AiMmoRendezvousAuthorized(PlayerbotAI* ai, std::string const& text);

// One actor-owned travel leg. No peer pointers, teleport, trade or completion
// credit. The durable bilateral meeting dispatcher must be implemented before
// enabling the private trial gate. Restart never authorizes a replay.
struct AiMmoRendezvousTarget
{
    static bool JourneyIntact(PlayerbotAI* ai, bool allowSoloQuest = false)
    {
        auto* p = ai ? ai->GetBot() : nullptr;
        auto const* quest = ai ? std::get_if<NewRpgInfo::DoQuest>(&ai->rpgInfo.data) : nullptr;
        return p && p->IsInWorld() && p->IsAlive() && !p->GetGroup() &&
            !p->InBattleground() && !p->InBattlegroundQueue() && !p->IsBeingTeleported() &&
            !p->IsInFlight() && !p->GetTradeData() &&
            !ai->HasRealPlayerMaster() && WorldPosition(p).isOverworld() &&
            (!quest || (allowSoloQuest && quest->questId && quest->commitmentId.empty() &&
                p->GetQuestStatus(quest->questId) == QUEST_STATUS_INCOMPLETE));
    }
    static bool Eligible(PlayerbotAI* ai, bool allowSoloQuest = false)
    {
        auto* p = ai ? ai->GetBot() : nullptr;
        return JourneyIntact(ai, allowSoloQuest) && !p->IsInCombat() && !p->IsNonMeleeSpellCast(false);
    }
    WorldPosition point;
    WorldPosition waypoint;
    std::string operation;
    uint32 spawnId;
    AiMmoRendezvous::Leg leg;
    AiMmoRendezvous::SoloPause pause;
    uint32 routeChecked = 0;
    bool OwnsPause(PlayerbotAI* ai) const
    {
        auto const* marker = std::get_if<NewRpgInfo::PausedSoloQuest>(&ai->rpgInfo.data);
        return marker && marker->operation == operation;
    }
    void AdvanceWaypoint(Player* player)
    {
        if (!player || player->GetMapId() != point.GetMapId()) return;
        routeChecked = getMSTime();
        float const dx = point.GetPositionX() - player->GetPositionX();
        float const dy = point.GetPositionY() - player->GetPositionY();
        float const dz = point.GetPositionZ() - player->GetPositionZ();
        float const remaining = std::hypot(std::hypot(dx, dy), dz);
        if (!std::isfinite(remaining) || remaining <= 5.0f) { waypoint = point; return; }
        float const step = std::min(250.0f, remaining);
        float const ratio = step / remaining;
        if (player->IsFlying())
        {
            // Flying mounts do not have a navmesh path. Keep movement native,
            // but stage it in the same bounded segments rather than asking the
            // core to cross the continent in one spline.
            waypoint = WorldPosition(point.GetMapId(), player->GetPositionX() + dx * ratio,
                player->GetPositionY() + dy * ratio, player->GetPositionZ() + dz * ratio,
                point.GetOrientation());
            return;
        }

        // PathGenerator is intentionally bounded to three local probes. A raw
        // straight-line interpolation can land across a cliff or inside bad
        // terrain; MoveTo then retries the same impossible point until the leg
        // stalls. Use the furthest navmesh endpoint that makes real progress,
        // while keeping Playerbots movement and collision authoritative.
        float const heading = std::atan2(dy, dx);
        float bestGain = 0.0f;
        WorldPosition best;
        constexpr float offsets[] = {0.0f, 0.78539816339f, -0.78539816339f};
        for (float const offset : offsets)
        {
            float x = player->GetPositionX() + std::cos(heading + offset) * step;
            float y = player->GetPositionY() + std::sin(heading + offset) * step;
            float z = player->GetPositionZ() + dz * ratio;
            player->UpdateAllowedPositionZ(x, y, z);
            PathGenerator path(player);
            path.CalculatePath(x, y, z, false);
            PathType const type = path.GetPathType();
            auto const& points = path.GetPath();
            if ((type != PATHFIND_NORMAL && type != PATHFIND_INCOMPLETE) || points.size() < 2) continue;
            auto const& end = points.back();
            float const traveled = std::hypot(std::hypot(end.x - player->GetPositionX(), end.y - player->GetPositionY()),
                end.z - player->GetPositionZ());
            float const left = std::hypot(std::hypot(point.GetPositionX() - end.x, point.GetPositionY() - end.y),
                point.GetPositionZ() - end.z);
            float const gain = remaining - left;
            // The core may return a bounded incomplete route for long travel,
            // but the final leg must terminate at the exact meeting anchor.
            if (remaining <= 250.0f && (type != PATHFIND_NORMAL || left > 5.0f)) continue;
            if (!std::isfinite(traveled) || !std::isfinite(gain) || traveled < 5.0f || gain <= bestGain) continue;
            bestGain = gain;
            best = WorldPosition(point.GetMapId(), end.x, end.y, end.z, point.GetOrientation());
        }
        if (bestGain > 0.0f) waypoint = best;
    }
    void ResumeSolo(PlayerbotAI* ai)
    {
        if (!pause.quest) return;
        bool const owns = OwnsPause(ai);
        auto const* quest = sObjectMgr->GetQuestTemplate(pause.quest);
        uint32 const resume = pause.Finish(owns, Eligible(ai), quest &&
            ai->GetBot()->GetQuestStatus(pause.quest) == QUEST_STATUS_INCOMPLETE);
        if (!owns) return; // A newer selection always wins, even in the same tick.
        if (resume)
        {
            ai->rpgInfo.ChangeToDoQuest(resume, quest);
            ai->rpgInfo.SetMoveFarTo(WorldPosition(ai->GetBot()));
        }
        else ai->rpgInfo.ChangeToIdle();
    }
    AiMmoRendezvous::Leg::State Observe(PlayerbotAI* ai)
    {
        auto* p = ai->GetBot();
        if (p && p->GetMapId() == point.GetMapId() && p->GetDistance(point) > 5.0f &&
            p->GetDistance(waypoint) <= 10.0f) AdvanceWaypoint(p);
        else if (p && p->GetMapId() == point.GetMapId() && !p->isMoving() &&
            p->GetDistance(point) > 5.0f && p->GetDistance(waypoint) > 10.0f &&
            uint32(getMSTime() - routeChecked) >= 15000)
            AdvanceWaypoint(p);
        auto before = leg.state;
        auto* target = ai->GetAiObjectContext()->GetValue<TravelTarget*>("travel target")->Get();
        leg.CheckOwnership(getMSTime(), AiMmoRendezvousAuthorized(ai,
            "go rendezvous " + operation + " " + std::to_string(spawnId)),
            target && target->getDestination() == &destination);
        bool const journeyIntact = p && JourneyIntact(ai) && (!pause.quest || OwnsPause(ai)) &&
            p->GetMapId() == point.GetMapId() && p->GetPhaseMask() == destination.phase;
        bool const temporarilyBusy = journeyIntact && (p->IsInCombat() || p->IsNonMeleeSpellCast(false));
        auto state = temporarilyBusy ? leg.Pause(getMSTime()) :
            leg.Observe(getMSTime(), p ? p->GetDistance(point) : 0, journeyIntact);
        if (p && before == AiMmoRendezvous::Leg::State::Traveling && state == AiMmoRendezvous::Leg::State::Waiting)
            p->StopMoving();
        if (state != AiMmoRendezvous::Leg::State::Traveling && state != AiMmoRendezvous::Leg::State::Waiting)
            ResumeSolo(ai);
        return state;
    }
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
            if (p != ai->GetBot()) return false;
            auto state = owner->Observe(ai);
            return state == AiMmoRendezvous::Leg::State::Traveling || state == AiMmoRendezvous::Leg::State::Waiting;
        }
        std::string const getName() override { return "AiMmoRendezvousDestination"; }
        std::string const getTitle() override { return "agreed meeting point"; }
    } destination;
    AiMmoRendezvousTarget(PlayerbotAI* ai, CreatureData const& spawn, AiMmoRendezvous::Command const& command)
        : point(spawn.mapid, spawn.posX, spawn.posY, spawn.posZ, spawn.orientation), waypoint(point),
          operation(command.operation), spawnId(command.spawn), destination(this, ai)
    {
        AdvanceWaypoint(ai->GetBot());
        destination.addPoint(&waypoint);
        leg.Start(getMSTime(), ai->GetBot()->GetDistance(point));
    }
};

// A failed agreement leaves its native target available for lossless terminal
// observation. A later, independently authorized agreement may retire it only
// after Observe has proved that the old leg is terminal. Active and unstarted
// legs remain immutable and cannot be overwritten.
inline bool CanRetireAiMmoRendezvous(PlayerbotAI* ai)
{
    if (!ai || !ai->rendezvousTarget) return true;
    ai->rendezvousTarget->Observe(ai);
    return ai->rendezvousTarget->leg.Terminal();
}

inline bool RetireAiMmoRendezvous(PlayerbotAI* ai)
{
    if (!CanRetireAiMmoRendezvous(ai)) return false;
    auto const meeting = ai->rendezvousTarget;
    if (!meeting) return true;
    auto* target = ai->GetAiObjectContext()->GetValue<TravelTarget*>("travel target")->Get();
    if (target && target->getDestination() == &meeting->destination)
    {
        target->setTarget(TravelMgr::instance().nullTravelDestination,
            TravelMgr::instance().nullWorldPosition, true);
        target->setStatus(TRAVEL_STATUS_EXPIRED);
        target->setExpireIn(1000);
    }
    ai->rendezvousTarget.reset();
    return true;
}

inline bool AiMmoRendezvousScopeAuthorized(PlayerbotAI* ai, std::string const& text)
{
    AiMmoRendezvous::Command command;
    char const* trial = std::getenv("AI_MMO_RENDEZVOUS_TRIAL_ID");
    char const* enabled = std::getenv("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED");
    char const* spawnText = std::getenv("AI_MMO_RENDEZVOUS_SPAWN_ID");
    uint32 spawn = 0;
    if (ai && ai->GetBot() && enabled && std::string(enabled) == "1" && AiMmoRendezvous::Parse(text, command) &&
        AiMmoRendezvous::MeetingPermitRegistry().HasActor(ai->GetBot()->GetGUID().GetCounter()))
        return AiMmoRendezvous::MeetingPermitRegistry().Allows(ai->GetBot()->GetGUID().GetCounter(),
            reinterpret_cast<uintptr_t>(ai->GetBot()), command.operation, command.spawn, 0, false);
    return ai && ai->GetBot() && enabled && std::string(enabled) == "1" && trial && spawnText && AiMmoRendezvous::Number(spawnText, spawn) &&
        AiMmoRendezvous::Parse(text, command) && command.operation == trial && command.spawn == spawn &&
        AiMmoRendezvous::Selected(std::getenv("AI_MMO_RENDEZVOUS_FIRST_GUID"),
            std::getenv("AI_MMO_RENDEZVOUS_SECOND_GUID"), ai->GetBot()->GetGUID().GetCounter());
}

inline bool AiMmoRendezvousAuthorized(PlayerbotAI* ai, std::string const& text)
{
    AiMmoRendezvous::Command command;
    if (!AiMmoRendezvousScopeAuthorized(ai, text) || !AiMmoRendezvous::Parse(text, command) ||
        ai->rendezvousCancellation.Matches(command.operation, command.spawn)) return false;
    if (!AiMmoRendezvous::MeetingPermitRegistry().HasActor(ai->GetBot()->GetGUID().GetCounter())) return true;
    char const* dynamic = std::getenv("AI_MMO_DYNAMIC_MEETINGS_ENABLED");
    if (!dynamic || std::string(dynamic) != "1") return false;
    auto const now = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
    return AiMmoRendezvous::MeetingPermitRegistry().Allows(ai->GetBot()->GetGUID().GetCounter(),
        reinterpret_cast<uintptr_t>(ai->GetBot()), command.operation, command.spawn, now, true);
}

// Shared read-only preflight for native offers and dispatch. Reading readiness
// never installs a target, reserves an actor, or consumes the travel attempt.
inline CreatureData const* ReadAiMmoRendezvousReadiness(PlayerbotAI* ai, std::string const& text)
{
    if (!AiMmoRendezvous::LoadReady(sWorldUpdateTime.GetLastUpdateTime(),
        sWorldUpdateTime.GetPercentile(95))) return nullptr;
    if (!AiMmoRendezvousAuthorized(ai, text) || !AiMmoRendezvousTarget::JourneyIntact(ai, true) || ai->rendezvousTarget ||
        !ai->HasStrategy("travel", BOT_STATE_NON_COMBAT)) return nullptr;
    AiMmoRendezvous::Command command;
    if (!AiMmoRendezvous::Parse(text, command)) return nullptr;
    auto* bot = ai->GetBot();
    auto const* spawn = sObjectMgr->GetCreatureData(command.spawn);
    if (!spawn || spawn->mapid != bot->GetMapId() || !(spawn->phaseMask & bot->GetPhaseMask())) return nullptr;
    auto const* info = sObjectMgr->GetCreatureTemplate(spawn->id1);
    auto const* faction = info ? sFactionTemplateStore.LookupEntry(info->faction) : nullptr;
    if (!faction || Unit::GetFactionReactionTo(bot->GetFactionTemplateEntry(), faction) < REP_NEUTRAL) return nullptr;
    auto* target = ai->GetAiObjectContext()->GetValue<TravelTarget*>("travel target")->Get();
    if (!target || target->isForced()) return nullptr;
    WorldPosition point(spawn->mapid, spawn->posX, spawn->posY, spawn->posZ, spawn->orientation);
    float distance = bot->GetDistance(point);
    if (!std::isfinite(distance) || distance > 5000.0f) return nullptr;
    return spawn;
}

inline bool InstallAiMmoRendezvous(PlayerbotAI* ai, std::string const& text)
{
    auto const* spawn = ReadAiMmoRendezvousReadiness(ai, text);
    if (!spawn) return false;
    AiMmoRendezvous::Command command;
    if (!AiMmoRendezvous::Parse(text, command)) return false;
    auto* target = ai->GetAiObjectContext()->GetValue<TravelTarget*>("travel target")->Get();
    auto meeting = std::make_shared<AiMmoRendezvousTarget>(ai, *spawn, command);
    if (meeting->leg.state != AiMmoRendezvous::Leg::State::Traveling) return false;
    if (auto const* quest = std::get_if<NewRpgInfo::DoQuest>(&ai->rpgInfo.data))
    {
        if (!meeting->pause.Capture(quest->questId, quest->commitmentId.empty())) return false;
        ai->rpgInfo.data = NewRpgInfo::PausedSoloQuest{command.operation};
    }
    target->setTarget(&meeting->destination, &meeting->waypoint);
    target->setForced(false); // Preserve native retry and inactivity checks.
    target->setRadius(5.0f);
    target->setExpireIn(300000);
    ai->rendezvousTarget = meeting;
    return true;
}
