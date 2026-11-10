// SPDX-License-Identifier: GPL-2.0-or-later
// See AiSoulSnapshots.h. The line formats are those of the 3.3.5 patches
// mod-playerbots-objective-snapshot.patch, -travel-snapshot.patch and
// -activity-diagnostics.patch.

#include "AiSoulSnapshots.h"
#include "AiSoulAdapter.h"
#include "AiSoulWorldTick.h"

#include "Config.h"
#include "GameTime.h"
#include "Player.h"
#include "Timer.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Bot/BotAI.h"
#include "Bot/BotRegistry.h"
#include "Bot/BotSnapshot.h"
#include "Services.h"
#include "Threading/SnapshotPublisher.h"
#endif

#include <sstream>
#include <vector>

namespace AiSoul::Snapshots
{

namespace
{

std::vector<ObjectiveFields> g_objectiveFields;
QuestCancellationSource g_questCancellation;

// mod-playerbots ActivityType: TRAVEL 3, DETAILED_MOVE 6, PARTY 7, ALL 8 (MAX 9).
constexpr int kActivityTypes = 9;

ReaderResult TextResult(ReaderCall const& call, std::string const& text)
{
    ReaderResult r;
    r.json = "{\"observed_at_ms\":" + std::to_string(call.now_ms) + ",\"text\":" + JsonQuote(text) + "}";
    return r;
}

ReaderResult Unavailable(char const* error)
{
    ReaderResult r;
    r.ok = false;
    r.error = error;
    return r;
}

/** The objective snapshot (PlayerbotAI objectiveSnapshots on 3.3.5), read from PlayerbotV2's published snapshot. */
ReaderResult ReadObjective(ReaderCall const& call)
{
    Player* bot = call.body;
    if (!bot)
        return Unavailable("actor_unavailable");
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    std::uint64_t const id = bot->GetGUID().GetCounter();
    Playerbot::BotAI* ai = bot->GetSession() && bot->GetSession()->IsBot() && Playerbot::Services::Initialized()
        ? Playerbot::Services::Registry().ai(id) : nullptr;
    auto snap = ai ? Playerbot::Services::Snapshots().latest(id) : nullptr;
    if (!ai || !snap || !bot->GetMap())
        return TextResult(call, "format=native-objective-v1 unavailable=1");
    std::uint32_t const captured = getMSTime();
    auto const& log = snap->quest_log;
    std::uint32_t const quest = log.current_quest_id;
    int const index = quest && log.current_objective.storage_index >= 0 && log.current_objective.storage_index <= 9
        ? log.current_objective.storage_index : -1;
    auto const& poi = log.current_objective_poi;
    bool const target = quest && poi.valid && poi.map_id == bot->GetMapId();
    std::uint32_t const now = GameTime::GetGameTimeMS();
    bool const manual = ai->is_manual_mode(now);
    bool const follow = ai->owner_follow_order() || (manual && ai->owner_command() == Playerbot::BotAI::OwnerCommand::Follow);
    auto const& track = ai->objective_track();
    std::uint32_t const stuck = quest && track.quest_id == quest ? track.stuck_ticks : 0;
    std::ostringstream out;
    out << "format=native-objective-v1 captured_ms=" << captured
        << " quest_id=" << quest
        << " objective_index=" << index
        << " target_set=" << target
        << " target_distance=" << (target ? bot->GetDistance(poi.x, poi.y, poi.z) : -1.0f)
        << " moving=" << bot->isMoving()
        << " in_combat=" << bot->IsInCombat()
        // mod-playerbots "new rpg" = the autonomous life loop; PlayerbotV2 runs it unless an owner order holds the bot.
        << " strategy_new_rpg=" << !manual
        << " strategy_follow=" << follow
        << " stuck_attempts=" << stuck
        // AiPlayerbot.SummonWhenGroup: PlayerbotV2 sets a grouped bot down by its player (CatchUpToOwner).
        << " summon_on_group=" << sConfigMgr->GetBoolDefault("Playerbot.Behavior.CatchUpToOwner", true);
    std::string line = out.str();
    for (ObjectiveFields const& f : g_objectiveFields)
        f(bot, line);
    line += " read_ms=" + std::to_string(getMSTime());
    return TextResult(call, line);
#else
    (void)call;
    return TextResult(call, "format=native-objective-v1 unavailable=1");
#endif
}

/** HandleRemoteCommand("activity"): cached AllowActivity gates; PlayerbotV2 caches none (zero timer = unknown). */
ReaderResult ReadActivity(ReaderCall const& call)
{
    if (!call.body)
        return Unavailable("actor_unavailable");
    std::ostringstream out;
    for (int i = 0; i < kActivityTypes; ++i)
        out << "gate_" << i << "=unknown ";
    out << "travel_index=3 detailed_move_index=6 party_index=7";
    return TextResult(call, out.str());
}

ReaderResult ReadQuestCancellation(ReaderCall const& call)
{
    if (!call.body)
        return Unavailable("actor_unavailable");
    std::optional<std::string> line = g_questCancellation ? g_questCancellation(call.body) : std::nullopt;
    std::uint32_t const now = getMSTime();
    if (!line)
        return TextResult(call, "format=native-quest-cancellation-v1 unavailable=1 captured_ms=" + std::to_string(now) +
                                " read_ms=" + std::to_string(now));
    return TextResult(call, *line + " read_ms=" + std::to_string(now));
}

} // namespace

void AddObjectiveFields(ObjectiveFields fields)
{
    g_objectiveFields.push_back(std::move(fields));
}

void SetQuestCancellationSource(QuestCancellationSource source)
{
    g_questCancellation = std::move(source);
}

void AppendLoadGroup(std::string& line, bool reagentLease)
{
    WorldTick& ticks = WorldTicks();
    std::ostringstream out;
    out << " reagent_lease=" << reagentLease
        << " world_tick_max_ms=" << ticks.GetMaxUpdateTimeOfCurrentTable()
        << " world_tick_last_ms=" << ticks.GetLastUpdateTime()
        << " world_tick_p95_ms=" << ticks.GetPercentile(95)
        << " activity_all=0 activity_all_ms=0"
        << " activity_travel=0 activity_travel_ms=0"
        << " activity_move=0 activity_move_ms=0";
    line += out.str();
}

void Register(Adapter& adapter)
{
    adapter.Protocol().RegisterReader("objective", &ReadObjective);
    adapter.Protocol().RegisterReader("activity", &ReadActivity);
    adapter.Protocol().RegisterReader("quest_cancellation", &ReadQuestCancellation);
}

} // namespace AiSoul::Snapshots
