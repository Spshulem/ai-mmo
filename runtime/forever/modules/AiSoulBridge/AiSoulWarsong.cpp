// SPDX-License-Identifier: GPL-2.0-or-later
// See AiSoulWarsong.h. Engine-free pieces live in AiSoulWarsongCore.h.

#include "AiSoulWarsong.h"
#include "AiSoulAdapter.h"
#include "AiSoulChat.h"
#include "AiSoulLeaseGate.h"
#include "AiSoulWarsongCore.h"

#include "Battleground.h"
#include "BattlegroundMgr.h"
#include "BattlegroundScore.h"
#include "Config.h"
#include "DB2Stores.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "LFGMgr.h"
#include "Log.h"
#include "Map.h"
#include "PhaseShift.h"
#include "Player.h"
#include "SharedDefines.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Api/PlayerbotAPI.h"
#include "Bot/BotAI.h"
#include "Bot/BotRegistry.h"
#include "Bot/BotSnapshot.h"
#include "Fleet/BotPool.h"
#include "Fleet/OwnerRegistry.h"
#include "Services.h"
#include "Threading/SnapshotPublisher.h"
#endif

#include <rapidjson/document.h>
#include <rapidjson/stringbuffer.h>
#include <rapidjson/writer.h>

#include <cerrno>
#include <cstdlib>
#include <shared_mutex>
#include <sys/stat.h>
#include <unordered_map>

namespace AiSoul::Warsong
{

namespace
{

using Writer = rapidjson::Writer<rapidjson::StringBuffer>;

constexpr std::uint64_t kTeamTickMs = 1000;

// Read once: the 3.3.5 realm reads the same environment (getenv in the native gates, os.getenv in 07_soul_pvp.lua).
Cohort g_alliance;
Cohort g_horde;

// Gate state: last observed team of each listed body. Written on the world thread, read by PlayerbotV2 fillers.
std::shared_mutex g_teamMtx;
std::unordered_map<std::uint32_t, unsigned> g_teams;
std::uint64_t g_nextTeamTickMs = 0;

Bracket g_bracket;

std::uint32_t PhaseOf(WorldObject const* o)
{
    auto const& phases = o->GetPhaseShift().GetPhases();
    return phases.empty() ? 0u : static_cast<std::uint32_t>(phases.begin()->Id);
}

unsigned TeamOf(Player const* p)
{
    return p->GetTeamId() == TEAM_HORDE ? 1u : 0u;
}

Status StatusOf(Battleground const* bg)
{
    switch (bg->GetStatus())
    {
        case STATUS_WAIT_QUEUE:  return Status::WaitQueue;
        case STATUS_WAIT_JOIN:   return Status::WaitJoin;
        case STATUS_IN_PROGRESS: return Status::InProgress;
        case STATUS_WAIT_LEAVE:  return Status::WaitLeave;
        default:                 return Status::None;
    }
}

// Warsong Gulch's first bracket from Forever's data: the battleground template of BATTLEGROUND_WS (BattlemasterList)
// names the map, PVPDifficulty gives the bracket's levels for it. Classic 1.60: map 489, bracket 0 = levels 10-19.
Bracket const& PilotBracket()
{
    if (g_bracket.Valid())
        return g_bracket;
    BattlegroundTemplate const* tmpl = sBattlegroundMgr->GetBattlegroundTemplateByTypeId(BATTLEGROUND_WS);
    if (!tmpl || tmpl->MapIDs.empty() || tmpl->MapIDs.front() <= 0)
        return g_bracket;
    std::uint32_t const map = static_cast<std::uint32_t>(tmpl->MapIDs.front());
    PVPDifficultyEntry const* first = DB2Manager::GetBattlegroundBracketById(map, BG_BRACKET_ID_FIRST);
    if (!first)
        return g_bracket;
    Bracket b;
    b.map_id = map;
    b.bracket_id = first->RangeIndex;
    b.min_level = first->MinLevel;
    b.max_level = first->MaxLevel;
    b.min_players_per_team = tmpl->GetMinPlayersPerTeam();
    b.max_players_per_team = tmpl->GetMaxPlayersPerTeam();
    if (b.Valid())
    {
        g_bracket = b;
        TC_LOG_INFO("server.worldserver", "[ai-soul-warsong] pilot bracket map={} bracket={} levels={}-{} players={}-{} per team",
                    b.map_id, b.bracket_id, b.min_level, b.max_level, b.min_players_per_team, b.max_players_per_team);
    }
    return g_bracket;
}

void WriteBracket(Writer& w)
{
    Bracket const& b = PilotBracket();
    w.Key("bracket");
    w.StartObject();
    w.Key("map_id");               w.Uint(b.map_id);
    w.Key("bracket_id");           w.Uint(b.bracket_id);
    w.Key("min_level");            w.Uint(b.min_level);
    w.Key("max_level");            w.Uint(b.max_level);
    w.Key("min_players_per_team"); w.Uint(b.min_players_per_team);
    w.Key("max_players_per_team"); w.Uint(b.max_players_per_team);
    w.EndObject();
}

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
Playerbot::BotAI* AiOf(Player const* p)
{
    if (!p || !p->GetSession() || !p->GetSession()->IsBot() || !Playerbot::Services::Initialized())
        return nullptr;
    return Playerbot::Services::Registry().ai(p->GetGUID().GetCounter());
}
#endif

// A PlayerbotV2 world bot (the 3.3.5 PlayerbotAI that is not a real player).
bool WorldBot(Player const* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return AiOf(p) != nullptr;
#else
    (void)p;
    return false;
#endif
}

bool Unowned(Player const* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return Playerbot::Services::Owners().GetOwner(p->GetGUID().GetCounter()).account_id == 0;
#else
    (void)p;
    return false;
#endif
}

// AiMmoSoulPvp::NativeIdle. 3.3.5 also required an empty session packet queue because its queue join was a packet
// awaiting core processing. On Forever the soul's join is a synchronous Playerbot::API call (the queue exists or not
// once it returns) and PlayerbotV2 queues nothing of its own for a gated body (patch 0009), so no join can be in flight.
bool NativeIdle(Player const* p)
{
    return p && p->GetSession() && p->GetSession()->IsBot() && p->IsInWorld() && !p->InBattleground() &&
           !p->InBattlegroundQueue();
}

// LuaPlayer::SoulWarsongReady.
bool Ready(Player* p)
{
    if (!WorldBot(p) || !Unowned(p))
        return false;
    std::uint32_t const guid = static_cast<std::uint32_t>(p->GetGUID().GetCounter());
    // 3.3.5: no auction travel, rendezvous, reagent travel or owned quest commitment. On Forever every native
    // commitment holds the body's soul lease slot.
    if (QuerySoulHold(guid))
        return false;
    return PilotEligible(g_alliance, g_horde, Chat::InChatCohort(guid), guid, TeamOf(p), p->GetLevel(), PilotBracket()) &&
           NativeIdle(p) && p->IsAlive() && !p->IsInCombat() && !p->IsNonMeleeSpellCast(false) && !p->GetGroup() &&
           !p->GetTradeData() && !p->IsInFlight() && !p->IsBeingTeleported() && p->GetMap() && !p->GetMap()->IsDungeon() &&
           sLFGMgr->GetState(p->GetGUID()) == lfg::LFG_STATE_NONE && WorldLoadReady();
}

// LuaPlayer::SoulWarsongSnapshot.
std::string SnapshotOf(Player* p)
{
    std::uint32_t state = 0;
    std::uint32_t quest = 0;
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (Playerbot::BotAI* ai = AiOf(p))
    {
        state = static_cast<std::uint32_t>(ai->state());
        if (auto snap = Playerbot::Services::Snapshots().latest(p->GetGUID().GetCounter()))
            quest = snap->quest_log.current_quest_id;
    }
#endif
    return Snapshot(Adapter::NativeGenerationOf(p), static_cast<std::uint32_t>(p->GetGUID().GetCounter()), TeamOf(p),
                    p->GetLevel(), p->GetMapId(), p->GetInstanceId(), PhaseOf(p), state, quest);
}

ReaderResult SnapshotResult(ReaderCall const& call, char const* flag, bool present, std::string const& snapshot)
{
    ReaderResult r;
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("observed_at_ms"); w.Uint64(call.now_ms);
    w.Key(flag);             w.Bool(present);
    if (present)
    {
        r.snapshot = snapshot;
        w.Key("snapshot"); w.String(snapshot.c_str(), static_cast<rapidjson::SizeType>(snapshot.size()));
    }
    WriteBracket(w);
    w.EndObject();
    r.json = std::string(buf.GetString(), buf.GetSize());
    return r;
}

// ReadSoulWarsongOpportunity: the snapshot when SoulWarsongReady, else absent (3.3.5 nil).
ReaderResult ReadOpportunity(ReaderCall const& call)
{
    Player* p = call.body;
    bool const ready = p && Ready(p);
    return SnapshotResult(call, "available", ready, ready ? SnapshotOf(p) : std::string());
}

// ReadSoulWarsongIdle: evidence about prior execution, never permission for another match. Quest, group, level and load
// readiness cannot hide native queue absence.
ReaderResult ReadIdle(ReaderCall const& call)
{
    Player* p = call.body;
    bool const idle = p && WorldBot(p) && Chat::InChatCohort(p->GetGUID().GetCounter()) && NativeIdle(p) &&
                      !p->IsBeingTeleported() && p->GetMap() && !p->GetMap()->IsBattlegroundOrArena();
    return SnapshotResult(call, "idle", idle, idle ? SnapshotOf(p) : std::string());
}

// ReadSoulWarsongProgress {snapshot}: the body's Warsong battleground and, for the fixed cohort, its native scoreboard.
// It observes contribution; it never dispatches combat, chooses an objective, or extends a queue opt-in.
ReaderResult ReadProgress(ReaderCall const& call)
{
    ReaderResult r;
    Player* p = call.body;
    rapidjson::Document params;
    std::string snapshot;
    if (call.params && !params.Parse(call.params->c_str()).HasParseError() && params.IsObject())
        if (auto it = params.FindMember("snapshot"); it != params.MemberEnd() && it->value.IsString())
            snapshot.assign(it->value.GetString(), it->value.GetStringLength());
    std::uint32_t const guid = p ? static_cast<std::uint32_t>(p->GetGUID().GetCounter()) : 0;
    std::uint64_t const native = p ? Adapter::NativeGenerationOf(p) : 0;
    Battleground* bg = p ? p->GetBattleground() : nullptr;
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("observed_at_ms"); w.Uint64(call.now_ms);
    if (!p || !SnapshotOwnedBy(snapshot, native, guid) || !p->IsInWorld() || !bg || bg->GetTypeID() != BATTLEGROUND_WS)
    {
        w.Key("in_battleground"); w.Bool(false);
        w.EndObject();
        r.json = std::string(buf.GetString(), buf.GetSize());
        return r;
    }
    Status const status = StatusOf(bg);
    w.Key("in_battleground"); w.Bool(true);
    w.Key("instance_id");     w.Uint(bg->GetInstanceID());
    w.Key("phase");           w.String(ProgressPhase(status));
    if (ScoreReadable(Chat::InChatCohort(guid), status))
    {
        BattlegroundScore const* score = bg->GetBattlegroundScore(p);
        if (score && bg->GetPlayers().count(p->GetGUID()))
        {
            w.Key("native_score");
            w.StartObject();
            w.Key("character_guid");    w.Uint(guid);
            w.Key("native_generation"); w.Uint64(native);
            w.Key("instance_id");       w.Uint(bg->GetInstanceID());
            w.Key("map_id");            w.Uint(p->GetMapId());
            w.Key("observed_at_ms");    w.Uint64(call.now_ms);
            w.Key("match_elapsed_ms");  w.Uint(bg->GetElapsedTime());
            w.Key("damage_done");       w.Uint(score->GetDamageDone());
            w.Key("healing_done");      w.Uint(score->GetHealingDone());
            w.Key("killing_blows");     w.Uint(score->GetKillingBlows());
            w.Key("format");            w.String("native-warsong-score-v1");
            w.Key("evidence_source");   w.String("native_battleground_scoreboard");
            w.Key("phase");             w.String(ProgressPhase(status));
            w.Key("match_in_progress"); w.Bool(status == Status::InProgress);
            if (status == Status::WaitLeave)
            {
                w.Key("winner_pvp_team_id"); w.Uint(static_cast<unsigned>(bg->GetWinner()));
            }
            w.EndObject();
        }
    }
    w.EndObject();
    r.json = std::string(buf.GetString(), buf.GetSize());
    return r;
}

AdmitResult Denied(char const* reason)
{
    AdmitResult a;
    a.admitted = false;
    a.native_reason = reason;
    return a;
}

std::string QueueReceipt(Player* p, bool queued, char const* result)
{
    Bracket const& b = PilotBracket();
    BattlegroundQueueTypeId const qid = BattlegroundMgr::BGQueueTypeId(BATTLEGROUND_WS, BattlegroundQueueIdType::Battleground, false, 0);
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("format");          w.String("native-warsong-queue-v1");
    w.Key("character_guid");  w.Uint(static_cast<unsigned>(p->GetGUID().GetCounter()));
    w.Key("native_generation"); w.Uint64(Adapter::NativeGenerationOf(p));
    w.Key("bg_type_id");      w.Uint(BATTLEGROUND_WS);
    w.Key("map_id");          w.Uint(b.map_id);
    w.Key("bracket_id");      w.Uint(b.bracket_id);
    w.Key("queued");          w.Bool(queued);
    w.Key("in_queue");        w.Bool(p->InBattlegroundQueueForBattlegroundQueueType(qid));
    w.Key("api_result");      w.String(result);
    w.Key("evidence_source"); w.String("native_battleground_queue");
    w.EndObject();
    return std::string(buf.GetString(), buf.GetSize());
}

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
char const* ResultName(Playerbot::Result r)
{
    switch (r)
    {
        case Playerbot::Result::Ok:                return "ok";
        case Playerbot::Result::NotReady:          return "not_ready";
        case Playerbot::Result::OutOfRange:        return "out_of_range";
        case Playerbot::Result::InvalidTarget:     return "invalid_target";
        case Playerbot::Result::NotEnoughResource: return "not_enough_resource";
        case Playerbot::Result::NotKnown:          return "not_known";
        case Playerbot::Result::ServerRefused:     return "server_refused";
        case Playerbot::Result::InventoryFull:     return "inventory_full";
        case Playerbot::Result::Locked:            return "locked";
        case Playerbot::Result::Other:             return "other";
    }
    return "other";
}
#endif

// warsong_queue (LuaPlayer::QueueSoulWarsong): the lease id is the claimed soul decision. The engine core has already
// recomputed warsong_opportunity against fence.snapshot. One native attempt per decision survives reloads and restarts:
// the marker directory is created before the queue call and never removed, so an uncertain attempt is not replayed.
// The receipt is the native queue membership after the call, not entry or a match.
class WarsongQueueLease : public NativeLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Player* p = call.body;
        std::string const& id = *call.lease_id;
        rapidjson::Document d;
        if (!ValidId(id) || d.Parse(paramsJson.c_str()).HasParseError() || !d.IsObject())
            return Denied("invalid_decision");
        if (auto it = d.FindMember("decision_id"); it == d.MemberEnd() || !it->value.IsString() || id != it->value.GetString())
            return Denied("invalid_decision");
        if (!Ready(p))
            return Denied("not_ready");
        std::string const marker = MarkerPath(sConfigMgr->GetStringDefault("LogsDir", ""), id);
        if (marker.empty())
            return Denied("marker_unavailable");
        if (mkdir(marker.c_str(), 0700) != 0)
            return Denied(errno == EEXIST ? "decision_consumed" : "marker_unavailable");
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
        Playerbot::Result const result = Playerbot::API(p).bg_queue(ObjectGuid::Empty, BATTLEGROUND_WS);
        bool const queued = result == Playerbot::Result::Ok;
        char const* const name = ResultName(result);
#else
        bool const queued = false;
        char const* const name = "unavailable";
#endif
        TC_LOG_INFO("server.worldserver", "[ai-soul-warsong] {} queue_dispatch={} ({}) decision={}", p->GetName(),
                    queued ? "issued" : "rejected", name, id);
        AdmitResult a;
        a.admitted = true;
        a.native_reason = queued ? "native_queue_joined" : "native_queue_refused";
        a.phase = "dispatched";
        a.immediate = true;
        a.outcome = LeaseOutcome{ queued ? "completed" : "failed", true, a.native_reason, QueueReceipt(p, queued, name) };
        return a;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& /*call*/) override { return std::nullopt; }
    // The queue is the soul's one attempt; nothing native is undone or retried.
    void Cancel(LeaseCall const& /*call*/, std::string const& /*reason*/) override { }
};

// Patch 0009 gate: PlayerbotV2 fillers, group builders and queue intents leave the soul's Warsong cohort alone.
bool Gated(std::uint64_t botId)
{
    if (botId == 0 || botId > 0xffffffffull)
        return false;
    std::uint32_t const guid = static_cast<std::uint32_t>(botId);
    if (!Listed(g_alliance, g_horde, guid))
        return false;
    std::shared_lock<std::shared_mutex> lk(g_teamMtx);
    auto it = g_teams.find(guid);
    return QueueGated(g_alliance, g_horde, guid, it != g_teams.end(), it != g_teams.end() ? it->second : 0u);
}

void TickTeams(std::uint64_t nowMs)
{
    if (nowMs < g_nextTeamTickMs)
        return;
    g_nextTeamTickMs = nowMs + kTeamTickMs;
    for (Cohort const* list : { &g_alliance, &g_horde })
        for (unsigned i = 0; i < list->size; ++i)
            if (Player* p = Adapter::Instance().FindPlayer(list->ids[i]))
            {
                unsigned const team = TeamOf(p);
                std::unique_lock<std::shared_mutex> lk(g_teamMtx);
                g_teams[list->ids[i]] = team;
            }
}

} // namespace

void Register(Adapter& adapter)
{
    g_alliance = Parse(std::getenv("AI_MMO_SOUL_PVP_ALLIANCE_GUIDS"));
    g_horde = Parse(std::getenv("AI_MMO_SOUL_PVP_HORDE_GUIDS"));
    // 07_soul_pvp.lua: a malformed list empties the whole cohort.
    if (!Usable(g_alliance, g_horde))
    {
        if (g_alliance.size || g_horde.size || !g_alliance.valid || !g_horde.valid)
            TC_LOG_ERROR("server.worldserver", "[ai-soul-warsong] invalid AI_MMO_SOUL_PVP_*_GUIDS; Warsong cohort disabled");
        g_alliance = Cohort{};
        g_horde = Cohort{};
    }
    SoulProtocol& protocol = adapter.Protocol();
    protocol.RegisterReader("warsong_idle", &ReadIdle);
    protocol.RegisterReader("warsong_opportunity", &ReadOpportunity);
    protocol.RegisterReader("warsong_progress", &ReadProgress);
    LeaseAdapterSpec spec;
    spec.reader = "warsong_opportunity";
    spec.make = [] { return std::make_unique<WarsongQueueLease>(); };
    protocol.RegisterLeaseAdapter("warsong_queue", std::move(spec));
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    Playerbot::Pool::SetSoulQueueGateFn(&Gated);
#endif
    adapter.RegisterTick(&TickTeams);
    TC_LOG_INFO("server.worldserver", "[ai-soul-warsong] cohort alliance={} horde={}", g_alliance.size, g_horde.size);
}

} // namespace AiSoul::Warsong
