// SPDX-License-Identifier: GPL-2.0-or-later

#include "AiSoulAdapter.h"
#include "AiSoulBridge.h"
#include "AiSoulChat.h"
#include "AiSoulLeaseGate.h"
#include "AiSoulCoordination.h"
#include "AiSoulNativeTime.h"
#include "AiSoulSnapshots.h"
#include "AiSoulMaterialTrade.h"
#include "AiSoulInterrupts.h"
#include "AiSoulZoneAssist.h"
#include "AiSoulGathering.h"
#include "AiSoulQuest.h"
#include "AiSoulDuel.h"
#include "AiSoulProfessions.h"
#include "AiSoulRendezvous.h"
#include "AiSoulWarsong.h"
#include "AiSoulBodyV3.h"
#include "AiSoulAuction.h"
#include "AiSoulDungeon.h"
#include "AiSoulDungeonEncounter.h"

#include "CellImpl.h"
#include "Chat.h"
#include "ChatPackets.h"
#include "Config.h"
#include "Creature.h"
#include "CreatureData.h"
#include "DatabaseEnv.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "GameObject.h"
#include "GameTime.h"
#include "GridNotifiersImpl.h"
#include "Group.h"
#include "Log.h"
#include "Mail.h"
#include "Map.h"
#include "MapManager.h"
#include "MotionMaster.h"
#include "MovementDefines.h"
#include "ObjectAccessor.h"
#include "Player.h"
#include "QuaternionData.h"
#include "QuestDef.h"
#include "SharedDefines.h"
#include "UnitDefines.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Api/PlayerbotAPI.h"
#include "Bot/BotAI.h"
#include "Bot/BotRegistry.h"
#include "Services.h"
#endif

#include <rapidjson/document.h>
#include <rapidjson/stringbuffer.h>
#include <rapidjson/writer.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <list>
#include <random>
#include <shared_mutex>

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
namespace Playerbot
{
// Defined by runtime/forever/patches/0002-playerbot-v2-bot-instance-serial.patch.
std::uint64_t AiMmoBotInstanceSerial(BotId id);
}
#endif

namespace AiSoul
{

namespace
{

constexpr std::uint32_t kAdapterVersion      = 1;
constexpr std::uint32_t kProtocolVersion     = 2;
constexpr std::uint64_t kSessionMs           = 5000;
constexpr std::uint64_t kLeaseTickMs         = 250;
constexpr float         kWitnessRange        = 40.0f;
constexpr std::size_t   kWitnessMax          = 20;
constexpr std::size_t   kMaxBatch            = 32;
constexpr std::size_t   kMaxOutbox           = 256;
constexpr std::size_t   kMaxDelayed          = 512;
constexpr std::size_t   kMaxSnapshotBots     = 800;
constexpr float         kSoulCreatureRange   = 50.0f;
constexpr std::uint64_t kFlushMs             = 250;
constexpr std::uint64_t kHelloRetryMs        = 5000;
constexpr std::uint64_t kHelloRefreshMs      = 5ULL * 60ULL * 1000ULL;

// Features reported in adapter.hello; the sidecar decides all of them.
constexpr char const* kFeatures[] = {
    "presence", "world_events", "observe", "npc_chat", "trade", "chatter", "decide", "jobs",
    "bot_chat", "group", "social", "public_chat", "population", "program", "economy", "social_callout",
    "coordination", "native_time", "activity_audit",
    "material_trade",
    "interrupts", "zone_assist",
    "native_sessions", "soul_progress", "continuous_life", "quest_trials",
    "gathering",
    "continuous_duel",
    "professions", "reagent_travel",
    "meetings",
    "warsong",
    "owned_auction",
    "dungeon_preparation", "dungeon_encounter", "dungeon_loot",
};

using Writer = rapidjson::Writer<rapidjson::StringBuffer>;

bool IsBot(Player const* p)
{
    return p && p->GetSession() && p->GetSession()->IsBot();
}


double Finite(float v)
{
    return std::isfinite(v) ? static_cast<double>(v) : 0.0;
}

void Str(Writer& w, char const* key, std::string const& value)
{
    w.Key(key);
    w.String(value.c_str(), static_cast<rapidjson::SizeType>(value.size()));
}

std::uint32_t TeamOf(Player const* p)
{
    return p->GetTeamId() == TEAM_HORDE ? 1u : 0u;
}

// Lowest phase id the body is in (0 = unphased); the Forever stand-in for 3.3.5's phase mask.
std::uint32_t PhaseOf(WorldObject const* o)
{
    auto const& phases = o->GetPhaseShift().GetPhases();
    return phases.empty() ? 0u : static_cast<std::uint32_t>(phases.begin()->Id);
}

std::string MintBootId()
{
    std::random_device rd;
    std::mt19937_64 gen((static_cast<std::uint64_t>(rd()) << 32) ^ rd() ^
                        static_cast<std::uint64_t>(std::chrono::steady_clock::now().time_since_epoch().count()));
    std::uint64_t const a = gen();
    std::uint64_t const b = gen();
    char buf[37];
    std::snprintf(buf, sizeof(buf), "%08x-%04x-4%03x-%04x-%012llx",
                  static_cast<unsigned>(a >> 32), static_cast<unsigned>((a >> 16) & 0xFFFF),
                  static_cast<unsigned>(a & 0x0FFF), static_cast<unsigned>(0x8000 | ((b >> 48) & 0x3FFF)),
                  static_cast<unsigned long long>(b & 0xFFFFFFFFFFFFULL));
    return buf;
}

void WritePlayerFields(Writer& w, Player const* p)
{
    w.Key("guid");   w.Uint64(p->GetGUID().GetCounter());
    Str(w, "name", p->GetName());
    w.Key("level");  w.Uint(p->GetLevel());
    w.Key("race");   w.Uint(p->GetRace());
    w.Key("class");  w.Uint(p->GetClass());
    w.Key("map");    w.Uint(p->GetMapId());
    w.Key("zone");   w.Uint(p->GetZoneId());
    w.Key("x");      w.Double(Finite(p->GetPositionX()));
    w.Key("y");      w.Double(Finite(p->GetPositionY()));
    w.Key("z");      w.Double(Finite(p->GetPositionZ()));
    w.Key("o");      w.Double(Finite(p->GetOrientation()));
    w.Key("is_bot"); w.Bool(IsBot(p));
    w.Key("generation"); w.Uint(Adapter::Instance().GenerationOf(p->GetGUID().GetCounter()));
    w.Key("team");   w.Uint(TeamOf(p));
    w.Key("instance"); w.Uint(p->GetInstanceId());
    w.Key("phase");  w.Uint(PhaseOf(p));
}

void WritePlayer(Writer& w, char const* key, Player const* p)
{
    w.Key(key);
    w.StartObject();
    WritePlayerFields(w, p);
    w.EndObject();
}

// v2 chat context: the speaker's selected player and group leadership.
void WriteChatContext(Writer& w, Player const* p)
{
    ObjectGuid const target = p->GetTarget();
    if (target.IsPlayer() && target.GetCounter())
    {
        w.Key("selected_guid"); w.Uint64(target.GetCounter());
    }
    if (Group const* g = p->GetGroup())
    {
        w.Key("speaker_is_leader"); w.Bool(g->IsLeader(p->GetGUID()));
    }
}

void WriteCreatureFields(Writer& w, Creature const* c)
{
    w.Key("guid");  w.Uint64(c->GetSpawnId());
    w.Key("entry"); w.Uint(c->GetEntry());
    Str(w, "name", c->GetName());
    w.Key("level"); w.Uint(c->GetLevel());
    w.Key("map");   w.Uint(c->GetMapId());
    w.Key("x");     w.Double(Finite(c->GetPositionX()));
    w.Key("y");     w.Double(Finite(c->GetPositionY()));
    w.Key("z");     w.Double(Finite(c->GetPositionZ()));
}

std::string Finish(rapidjson::StringBuffer const& buf)
{
    return std::string(buf.GetString(), buf.GetSize());
}

std::string StringField(rapidjson::Value const& v, char const* key)
{
    auto it = v.FindMember(key);
    return (it != v.MemberEnd() && it->value.IsString()) ? std::string(it->value.GetString()) : std::string{};
}

double NumberField(rapidjson::Value const& v, char const* key, double fallback)
{
    auto it = v.FindMember(key);
    return (it != v.MemberEnd() && it->value.IsNumber()) ? it->value.GetDouble() : fallback;
}

std::uint64_t GuidField(rapidjson::Value const& v, char const* key)
{
    auto it = v.FindMember(key);
    return (it != v.MemberEnd() && it->value.IsUint64()) ? it->value.GetUint64() : 0;
}

// The member `key` as JSON text ("{}" when absent or not an object).
std::string ObjectText(rapidjson::Value const& v, char const* key)
{
    auto it = v.FindMember(key);
    if (it == v.MemberEnd() || !it->value.IsObject())
        return "{}";
    rapidjson::StringBuffer buf;
    Writer w(buf);
    it->value.Accept(w);
    return Finish(buf);
}

void RawObject(Writer& w, char const* key, std::string const& json)
{
    if (json.empty())
        return;
    w.Key(key);
    w.RawValue(json.c_str(), json.size(), rapidjson::kObjectType);
}

// body reader: the generic v2 observation, same fields and snapshot on both realms.
ReaderResult ReadBody(ReaderCall const& call)
{
    ReaderResult r;
    Player* p = call.body;
    if (!p)
    {
        r.ok = false;
        r.error = "actor_unavailable";
        return r;
    }
    std::uint32_t const map = p->GetMapId();
    std::uint32_t const instance = p->GetInstanceId();
    std::uint32_t const phase = PhaseOf(p);
    bool const alive = p->IsAlive();
    r.snapshot = BodySnapshot(map, instance, phase, alive, p->GetLevel());
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("observed_at_ms"); w.Uint64(call.now_ms);
    Str(w, "snapshot", r.snapshot);
    w.Key("map");       w.Uint(map);
    w.Key("instance");  w.Uint(instance);
    w.Key("phase");     w.Uint(phase);
    w.Key("x");         w.Double(Finite(p->GetPositionX()));
    w.Key("y");         w.Double(Finite(p->GetPositionY()));
    w.Key("z");         w.Double(Finite(p->GetPositionZ()));
    w.Key("o");         w.Double(Finite(p->GetOrientation()));
    w.Key("alive");     w.Bool(alive);
    w.Key("in_combat"); w.Bool(p->IsInCombat());
    w.Key("moving");    w.Bool(p->isMoving());
    w.Key("in_group");  w.Bool(p->GetGroup() != nullptr);
    w.Key("level");     w.Uint(p->GetLevel());
    w.Key("xp");        w.Uint(p->GetXP());
    w.Key("money");     w.Uint64(p->GetMoney());
    w.Key("team");      w.Uint(TeamOf(p));
    w.EndObject();
    r.json = Finish(buf);
    return r;
}

} // namespace

Adapter& Adapter::Instance()
{
    static Adapter instance;
    return instance;
}

Adapter::~Adapter()
{
    Shutdown();
}


void Adapter::Init(SidecarEndpoint const& endpoint)
{
    if (Enabled())
        return;

    endpoint_ = endpoint;
    if (bootId_.empty())
    {
        bootId_ = MintBootId();
        RegisterBuiltins();
    }
    stopping_.store(false, std::memory_order_release);
    worker_ = std::thread(&Adapter::WorkerLoop, this);
    enabled_.store(true, std::memory_order_release);
    nextHelloMs_ = 0;
    TC_LOG_INFO("server.worldserver", "[ai-soul-adapter] enabled (protocol 2, boot {}); sidecar=http://{}:{}", bootId_,
                endpoint_.host, endpoint_.port);
}

std::uint64_t Adapter::EpochMs()
{
    return static_cast<std::uint64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count());
}

std::uint32_t Adapter::GenerationOf(std::uint64_t guidLow)
{
    std::lock_guard<std::mutex> lk(identityMtx_);
    // A body already online when the adapter started counts as its first login.
    std::uint32_t& g = generations_[guidLow];
    if (!g)
        g = 1;
    return g;
}

std::uint64_t Adapter::NativeGenerationOf(Player const* player)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (player && IsBot(player))
        return Playerbot::AiMmoBotInstanceSerial(player->GetGUID().GetCounter());
#else
    (void)player;
#endif
    return 0;
}

void Adapter::RegisterBuiltins()
{
    SoulProtocol::Hooks hooks;
    hooks.find_body = [this](std::uint64_t guid) -> std::optional<BodyState> {
        if (Player* p = FindPlayer(guid))
            return BodyState{ p, GenerationOf(guid), NativeGenerationOf(p) };
        // A far teleport (hearth, instance exit, portal) takes the same login out of the world for a moment.
        Player* t = guid ? ObjectAccessor::FindConnectedPlayer(ObjectGuid::Create<HighGuid::Player>(guid)) : nullptr;
        if (t && t->IsBeingTeleportedFar() && t->GetSession() && !t->GetSession()->PlayerLogout())
            return BodyState{ nullptr, GenerationOf(guid), NativeGenerationOf(t), true };
        return std::nullopt;
    };
    hooks.emit = [this](std::string ev) { Emit(std::move(ev)); };
    hooks.log = [](std::string const& line) { TC_LOG_ERROR("server.worldserver", "[ai-soul-adapter] {}", line); };
    protocol_.Configure(bootId_, std::move(hooks));
    protocol_.RegisterReader("body", &ReadBody);
    protocol_.RegisterLeaseAdapter("wait", WaitLease::Spec());
    RegisterRecoveryFamily(protocol_);
    RegisterPartyFamily(protocol_);
    Coordination::Register(*this);
    NativeTime::Register(*this);
    Snapshots::Register(*this);
    RegisterMaterialTradeFamily(protocol_);
    Interrupts::Register(*this);
    ZoneAssist::Register(*this);
    RegisterGatheringFamily(protocol_);
    RegisterQuestFamily(*this);
    Duel::Register(*this);
    Professions::Register(*this);
    RegisterRendezvousFamily(*this);
    Warsong::Register(*this);
    RegisterAuctionFamily(protocol_);
    RegisterDungeonFamily(protocol_);
    RegisterDungeonEncounterFamily(protocol_);
    BodyV3::Register(*this);
}

void Adapter::RegisterAction(std::string kind, ActionHandler handler)
{
    actions_[std::move(kind)] = std::move(handler);
}

void Adapter::RegisterTick(std::function<void(std::uint64_t)> tick)
{
    ticks_.push_back(std::move(tick));
}

bool Adapter::InCohort(std::uint64_t guidLow) const
{
    std::lock_guard<std::mutex> lk(identityMtx_);
    return cohort_.count(guidLow) != 0;
}

std::vector<std::uint64_t> Adapter::CohortGuids() const
{
    std::lock_guard<std::mutex> lk(identityMtx_);
    std::vector<std::uint64_t> guids(cohort_.begin(), cohort_.end());
    std::sort(guids.begin(), guids.end());
    return guids;
}

std::string Adapter::PlayerRefJson(Player const* p)
{
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    WritePlayerFields(w, p);
    w.EndObject();
    return Finish(buf);
}

void Adapter::Shutdown()
{
    if (!enabled_.exchange(false, std::memory_order_acq_rel))
        return;
    stopping_.store(true, std::memory_order_release);
    client_.Cancel();
    requestCv_.notify_all();
    if (worker_.joinable())
        worker_.join();
    std::lock_guard<std::mutex> lk(outboxMtx_);
    outbox_.clear();
}

// ---------- transport --------------------------------------------------------

void Adapter::Emit(std::string eventJson)
{
    std::lock_guard<std::mutex> lk(outboxMtx_);
    if (outbox_.size() >= kMaxOutbox)
        outbox_.pop_front();
    outbox_.push_back(std::move(eventJson));
}

void Adapter::Submit(Request&& request)
{
    {
        std::lock_guard<std::mutex> lk(requestMtx_);
        requests_.push_back(std::move(request));
    }
    requestCv_.notify_one();
}

void Adapter::WorkerLoop()
{
    while (!stopping_.load(std::memory_order_acquire))
    {
        Request request;
        {
            std::unique_lock<std::mutex> lk(requestMtx_);
            requestCv_.wait(lk, [this] { return stopping_.load(std::memory_order_acquire) || !requests_.empty(); });
            if (stopping_.load(std::memory_order_acquire))
                return;
            request = std::move(requests_.front());
            requests_.pop_front();
        }
        char const* path = request.kind == RequestKind::Events ? "/adapter/v1/events" : "/adapter/v1/poll";
        HttpResult res = client_.Request(endpoint_, "POST", path, request.body);
        std::lock_guard<std::mutex> lk(completedMtx_);
        completed_.push_back(Completed{ request.kind, std::move(res) });
    }
}

void Adapter::Hello()
{
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind"); w.String("adapter.hello");
    w.Key("adapter_version"); w.Uint(kAdapterVersion);
    Str(w, "boot_id", bootId_);
    w.Key("protocol"); w.Uint(kProtocolVersion);
    w.Key("features");
    w.StartArray();
    for (char const* feature : kFeatures)
        w.String(feature);
    w.EndArray();
    w.EndObject();
    Emit(Finish(buf));
}

void Adapter::Flush()
{
    std::vector<std::string> batch;
    {
        std::lock_guard<std::mutex> lk(outboxMtx_);
        while (!outbox_.empty() && batch.size() < kMaxBatch)
        {
            batch.push_back(std::move(outbox_.front()));
            outbox_.pop_front();
        }
    }
    if (batch.empty())
        return;

    std::string body = R"({"core":"forever","events":[)";
    for (std::size_t i = 0; i < batch.size(); ++i)
    {
        if (i)
            body += ',';
        body += batch[i];
    }
    body += "]}";
    eventsInFlight_ = true;
    Submit(Request{ RequestKind::Events, std::move(body) });
}

void Adapter::Poll()
{
    pollInFlight_ = true;
    Submit(Request{ RequestKind::Poll, R"({"core":"forever","max":32})" });
}

void Adapter::OnWorldUpdate(std::uint64_t nowMs)
{
    if (!Enabled())
        return;

    TickSoulFamilies(nowMs);

    std::deque<Completed> done;
    {
        std::lock_guard<std::mutex> lk(completedMtx_);
        done.swap(completed_);
    }
    for (Completed& c : done)
    {
        if (c.kind == RequestKind::Events)
            eventsInFlight_ = false;
        else
            pollInFlight_ = false;
        if (!c.res.transport_ok || c.res.status_code < 200 || c.res.status_code >= 300)
        {
            TC_LOG_DEBUG("server.worldserver", "[ai-soul-adapter] request failed status={} error={}", c.res.status_code, c.res.error);
            continue;
        }
        ApplyResponse(c.res.body);
    }

    if (!delayed_.empty())
    {
        std::vector<DelayedAction> due;
        auto split = std::stable_partition(delayed_.begin(), delayed_.end(),
            [nowMs](DelayedAction const& d) { return d.due_ms > nowMs; });
        due.assign(std::make_move_iterator(split), std::make_move_iterator(delayed_.end()));
        delayed_.erase(split, delayed_.end());
        for (DelayedAction const& d : due)
            Execute(d.json);
    }

    if (nowMs >= nextHelloMs_)
    {
        Hello();
        nextHelloMs_ = nowMs + (configured_ ? kHelloRefreshMs : kHelloRetryMs);
    }
    if (configured_ && nowMs >= nextSnapshotMs_)
    {
        Snapshot();
        nextSnapshotMs_ = nowMs + snapshotMs_;
    }
    {
        // Login sessions go out one tick late so PlayerbotV2 has registered the BotAI.
        std::vector<std::uint64_t> logins;
        {
            std::lock_guard<std::mutex> lk(identityMtx_);
            logins.swap(pendingLoginSessions_);
        }
        for (std::uint64_t guid : logins)
            if (Player* p = FindPlayer(guid))
                EmitSession(p, true);
    }
    if (configured_ && nowMs >= nextSessionMs_)
    {
        CohortSessions();
        nextSessionMs_ = nowMs + kSessionMs;
    }
    for (auto const& tick : ticks_)
        tick(EpochMs());
    if (protocol_.Active() > 0 && nowMs >= nextLeaseTickMs_)
    {
        protocol_.Tick(EpochMs());
        nextLeaseTickMs_ = nowMs + kLeaseTickMs;
    }
    if (!eventsInFlight_ && nowMs >= nextFlushMs_)
    {
        Flush();
        nextFlushMs_ = nowMs + kFlushMs;
    }
    if (configured_ && !pollInFlight_ && nowMs >= nextPollMs_)
    {
        Poll();
        nextPollMs_ = nowMs + pollMs_;
    }
}

void Adapter::ApplyResponse(std::string const& body)
{
    rapidjson::Document doc;
    if (doc.Parse(body.c_str()).HasParseError() || !doc.IsObject())
        return;
    auto it = doc.FindMember("actions");
    if (it == doc.MemberEnd() || !it->value.IsArray())
        return;

    std::uint64_t const now = static_cast<std::uint64_t>(GameTime::GetGameTimeMS());
    for (auto const& action : it->value.GetArray())
    {
        if (!action.IsObject())
            continue;
        rapidjson::StringBuffer buf;
        Writer w(buf);
        action.Accept(w);
        double const delay = NumberField(action, "delay_ms", 0.0);
        if (delay > 0.0 && delayed_.size() < kMaxDelayed)
            delayed_.push_back(DelayedAction{ now + static_cast<std::uint64_t>(delay), Finish(buf) });
        else
            Execute(Finish(buf));
    }
}

void Adapter::Report(std::string const& actionId, bool ok, char const* error, std::string const& dataJson)
{
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind");      w.String("action.result");
    Str(w, "action_id", actionId);
    w.Key("ok");        w.Bool(ok);
    if (!ok && error)
    {
        w.Key("error"); w.String(error);
    }
    if (!dataJson.empty())
    {
        w.Key("data");
        w.RawValue(dataJson.c_str(), dataJson.size(), rapidjson::kObjectType);
    }
    w.EndObject();
    Emit(Finish(buf));
}

// ---------- unit lookup ------------------------------------------------------

Player* Adapter::FindPlayer(std::uint64_t guidLow) const
{
    if (!guidLow)
        return nullptr;
    Player* p = ObjectAccessor::FindConnectedPlayer(ObjectGuid::Create<HighGuid::Player>(guidLow));
    return (p && p->IsInWorld()) ? p : nullptr;
}

Creature* Adapter::FindCreature(std::uint64_t spawnId) const
{
    CreatureLocation loc;
    {
        std::lock_guard<std::mutex> lk(creatureMtx_);
        auto it = creatureIndex_.find(spawnId);
        if (it == creatureIndex_.end())
            return nullptr;
        loc = it->second;
    }
    Map* map = sMapMgr->FindMap(loc.map_id, loc.instance_id);
    if (!map)
        return nullptr;
    Creature* c = map->GetCreatureBySpawnId(spawnId);
    return (c && c->IsInWorld()) ? c : nullptr;
}

void Adapter::IndexCreature(Creature const* creature)
{
    if (!creature || !creature->GetSpawnId())
        return;
    std::lock_guard<std::mutex> lk(creatureMtx_);
    if (creatureIndex_.size() > 8192)
        creatureIndex_.clear();
    creatureIndex_[creature->GetSpawnId()] = CreatureLocation{ creature->GetMapId(), creature->GetInstanceId() };
}

// ---------- executor ---------------------------------------------------------

void Adapter::Execute(std::string const& actionJson)
{
    rapidjson::Document a;
    if (a.Parse(actionJson.c_str()).HasParseError() || !a.IsObject())
        return;

    std::string const kind = StringField(a, "kind");
    std::string const id   = StringField(a, "id");
    bool const ack         = a.HasMember("ack") && a["ack"].IsBool() && a["ack"].GetBool();

    auto unitOf = [this](rapidjson::Value const& v, char const* key) -> Unit* {
        auto it = v.FindMember(key);
        if (it == v.MemberEnd() || !it->value.IsObject())
            return nullptr;
        std::string const type = StringField(it->value, "type");
        std::uint64_t const guid = GuidField(it->value, "guid");
        if (type == "player")
            return FindPlayer(guid);
        if (type == "creature")
            return FindCreature(guid);
        return nullptr;
    };

    char const* error = nullptr;
    std::string resultData;
    std::string v2Error;  // owns `error` for v2 actions
    if (Chat::Handles(kind))
    {
        Chat::ActionResult r = Chat::Execute(kind, actionJson);
        v2Error = std::move(r.error);
        resultData = std::move(r.data);
        if (!v2Error.empty())
            error = v2Error.c_str();
    }
    else if (kind == "adapter.config")
    {
        std::size_t soulCount = 0;
        {
            std::lock_guard<std::mutex> lk(soulMtx_);
            soulCreatures_.clear();
            if (auto it = a.FindMember("soul_creature_guids"); it != a.MemberEnd() && it->value.IsArray())
                for (auto const& g : it->value.GetArray())
                    if (g.IsUint64())
                        soulCreatures_.insert(g.GetUint64());
            soulCount = soulCreatures_.size();
        }
        {
            std::lock_guard<std::mutex> lk(identityMtx_);
            cohort_.clear();
            if (auto it = a.FindMember("cohort_guids"); it != a.MemberEnd() && it->value.IsArray())
                for (auto const& g : it->value.GetArray())
                    if (g.IsUint64())
                        cohort_.insert(g.GetUint64());
        }
        pollMs_     = static_cast<std::uint32_t>(std::clamp(NumberField(a, "poll_ms", 500.0), 100.0, 10000.0));
        snapshotMs_ = static_cast<std::uint32_t>(std::clamp(NumberField(a, "snapshot_ms", 5000.0), 1000.0, 60000.0));
        ConfigureSoulFamilies(actionJson);
        Gathering::Configure(actionJson);
        Duel::Configure(actionJson);
        if (!configured_)
            TC_LOG_INFO("server.worldserver", "[ai-soul-adapter] configured: {} soul creatures", soulCount);
        configured_ = true;
    }
    else if (kind == "unit.say")
    {
        Unit* unit = unitOf(a, "unit");
        std::string const text = SanitizeWoWChatLine(StringField(a, "text"));
        if (!unit || text.empty())
            error = "target_unavailable";
        else
            unit->Say(text, LANG_UNIVERSAL);
    }
    else if (kind == "unit.emote")
    {
        if (Unit* unit = unitOf(a, "unit"))
            unit->HandleEmoteCommand(static_cast<Emote>(static_cast<std::uint32_t>(NumberField(a, "emote_id", 0.0))));
        else
            error = "target_unavailable";
    }
    else if (kind == "unit.stand")
    {
        std::string const state = StringField(a, "state");
        if (Unit* unit = unitOf(a, "unit"))
            unit->SetStandState(state == "sit" ? UNIT_STAND_STATE_SIT
                              : state == "kneel" ? UNIT_STAND_STATE_KNEEL
                              : UNIT_STAND_STATE_STAND);
        else
            error = "target_unavailable";
    }
    else if (kind == "unit.move")
    {
        Unit* unit = unitOf(a, "unit");
        std::string const mode = StringField(a, "mode");
        if (!unit)
            error = "target_unavailable";
        else if (mode == "follow")
        {
            if (Unit* target = unitOf(a, "target"))
                unit->GetMotionMaster()->MoveFollow(target, static_cast<float>(NumberField(a, "dist", 3.0)),
                                                    ChaseAngle(static_cast<float>(NumberField(a, "angle", 0.0))));
            else
                error = "follow_target_unavailable";
        }
        else if (mode == "point")
            unit->GetMotionMaster()->MovePoint(0, static_cast<float>(NumberField(a, "x", 0.0)),
                                               static_cast<float>(NumberField(a, "y", 0.0)),
                                               static_cast<float>(NumberField(a, "z", 0.0)));
        else if (mode == "home")
            unit->GetMotionMaster()->MoveTargetedHome();
        else if (mode == "idle")
            unit->GetMotionMaster()->MoveIdle();
        else if (mode == "random")
            unit->GetMotionMaster()->MoveRandom(static_cast<float>(NumberField(a, "radius", 4.0)));
        else
            error = "unknown_move_mode";
    }
    else if (kind == "unit.wander")
    {
        Unit* unit = unitOf(a, "unit");
        Creature* creature = unit ? unit->ToCreature() : nullptr;
        if (!creature)
            error = "target_unavailable";
        else
        {
            float const radius = static_cast<float>(NumberField(a, "radius", 0.0));
            creature->SetWanderDistance(radius);
            creature->SetDefaultMovementType(radius > 0.0f ? RANDOM_MOTION_TYPE : IDLE_MOTION_TYPE);
        }
    }
    else if (kind == "player.message")
    {
        Player* player = FindPlayer(GuidField(a, "player"));
        std::string const text = SanitizeWoWChatLine(StringField(a, "text"));
        if (!player || text.empty())
            error = "target_unavailable";
        else
            ChatHandler(player->GetSession()).SendSysMessage(text);
    }
    else if (kind == "bot.party")
    {
        Player* bot = FindPlayer(GuidField(a, "bot"));
        Group* group = bot ? bot->GetGroup() : nullptr;
        std::string const text = SanitizeWoWChatLine(StringField(a, "text"));
        if (!group || text.empty())
            error = "target_unavailable";
        else
        {
            WorldPackets::Chat::Chat packet;
            packet.Initialize(CHAT_MSG_PARTY, LANG_UNIVERSAL, bot, nullptr, text);
            group->BroadcastPacket(packet.Write(), false);
        }
    }
    else if (kind == "bot.strategy")
    {
        Player* bot = FindPlayer(GuidField(a, "bot"));
        if (!bot)
            error = "target_unavailable";
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
        else if (StringField(a, "stance_order") == "passive" && Playerbot::Services::Initialized())
        {
            if (Playerbot::BotAI* ai = Playerbot::Services::Registry().ai(bot->GetGUID().GetCounter()))
                ai->close_owner_order_window();
        }
#endif
    }
    else if (kind == "player.money")
    {
        Player* player = FindPlayer(GuidField(a, "player"));
        auto it = a.FindMember("delta_copper");
        std::int64_t const delta = (it != a.MemberEnd() && it->value.IsInt64()) ? it->value.GetInt64() : 0;
        if (!player)
            error = "target_unavailable";
        else if (delta < 0 && player->GetMoney() < static_cast<std::uint64_t>(-delta))
        {
            error = "insufficient_funds";
            resultData = R"({"coinage":)" + std::to_string(player->GetMoney()) + "}";
        }
        else if (!player->ModifyMoney(delta, false))
            error = "money_limit";
    }
    else if (kind == "player.mail")
    {
        std::uint64_t const guid = GuidField(a, "player");
        std::uint64_t const copper = GuidField(a, "copper");
        if (!guid)
            error = "target_unavailable";
        else
        {
            CharacterDatabaseTransaction trans = CharacterDatabase.BeginTransaction();
            MailDraft(StringField(a, "subject"), StringField(a, "body"))
                .AddMoney(copper)
                .SendMailTo(trans, MailReceiver(FindPlayer(guid), static_cast<ObjectGuid::LowType>(guid)),
                            MailSender(MAIL_NORMAL, UI64LIT(0), MAIL_STATIONERY_DEFAULT));
            CharacterDatabase.CommitTransaction(trans);
        }
    }
    else if (kind == "player.teleport")
    {
        Player* player = FindPlayer(GuidField(a, "player"));
        if (!player)
            error = "target_unavailable";
        else if (!player->TeleportTo(static_cast<std::uint32_t>(NumberField(a, "map", 0.0)),
                                     static_cast<float>(NumberField(a, "x", 0.0)), static_cast<float>(NumberField(a, "y", 0.0)),
                                     static_cast<float>(NumberField(a, "z", 0.0)), static_cast<float>(NumberField(a, "o", 0.0))))
            error = "teleport_failed";
    }
    else if (kind == "world.spawn_object")
    {
        Player* player = FindPlayer(GuidField(a, "near_player"));
        Map* map = player ? player->GetMap() : nullptr;
        float const o = static_cast<float>(NumberField(a, "o", 0.0));
        Position const pos(static_cast<float>(NumberField(a, "x", 0.0)), static_cast<float>(NumberField(a, "y", 0.0)),
                           static_cast<float>(NumberField(a, "z", 0.0)), o);
        GameObject* go = (map && map->GetId() == static_cast<std::uint32_t>(NumberField(a, "map", -1.0)))
            ? GameObject::CreateGameObject(static_cast<std::uint32_t>(NumberField(a, "entry", 0.0)), map, pos,
                                           QuaternionData::fromEulerAnglesZYX(o, 0.0f, 0.0f), 255, GO_STATE_READY)
            : nullptr;
        if (!go || !map->AddToMap(go))
        {
            delete go;
            error = "spawn_failed";
        }
        else
        {
            std::uint64_t const handle = go->GetGUID().GetCounter();
            spawnedObjects_[handle] = SpawnedObject{ map->GetId(), map->GetInstanceId(), go->GetGUID() };
            resultData = R"({"guid":)" + std::to_string(handle) + "}";
        }
    }
    else if (kind == "world.despawn_object")
    {
        auto it = spawnedObjects_.find(GuidField(a, "guid"));
        Map* map = it != spawnedObjects_.end() ? sMapMgr->FindMap(it->second.map_id, it->second.instance_id) : nullptr;
        GameObject* go = map ? map->GetGameObject(it->second.guid) : nullptr;
        if (it != spawnedObjects_.end())
            spawnedObjects_.erase(it);
        if (!go)
            error = "target_unavailable";
        else
            go->Delete();
    }
    else if (kind == "soul.observe")
    {
        std::vector<std::string> kinds;
        if (auto it = a.FindMember("kinds"); it != a.MemberEnd() && it->value.IsArray())
            for (auto const& k : it->value.GetArray())
                if (k.IsString())
                    kinds.emplace_back(k.GetString());
        auto gen = a.FindMember("generation");
        ProtocolResult const r = protocol_.Observe(
            GuidField(a, "guid"),
            (gen != a.MemberEnd() && gen->value.IsUint()) ? gen->value.GetUint() : 0u,
            kinds, ObjectText(a, "params"), EpochMs());
        v2Error = r.error;
        resultData = r.data_json;
        if (!r.ok)
            error = v2Error.c_str();
    }
    else if (kind == "soul.lease.start")
    {
        LeaseStart start;
        start.lease_id = StringField(a, "lease_id");
        start.adapter = StringField(a, "adapter");
        start.params_json = ObjectText(a, "params");
        if (auto f = a.FindMember("fence"); f != a.MemberEnd() && f->value.IsObject())
        {
            rapidjson::Value const& fence = f->value;
            start.boot_id = StringField(fence, "boot_id");
            start.guid = GuidField(fence, "guid");
            auto gen = fence.FindMember("generation");
            start.generation = (gen != fence.MemberEnd() && gen->value.IsUint()) ? gen->value.GetUint() : 0u;
            if (auto n = fence.FindMember("native_generation"); n != fence.MemberEnd() && n->value.IsUint64())
                start.native_generation = n->value.GetUint64();
            if (auto snap = fence.FindMember("snapshot"); snap != fence.MemberEnd() && snap->value.IsString())
                start.snapshot = std::string(snap->value.GetString());
            start.expires_at_ms = GuidField(fence, "expires_at_ms");
        }
        ProtocolResult const r = protocol_.Start(start, EpochMs());
        v2Error = r.error;
        resultData = r.data_json;
        if (!r.ok)
            error = v2Error.c_str();
    }
    else if (kind == "soul.lease.step")
    {
        ProtocolResult const r = protocol_.Step(StringField(a, "lease_id"), StringField(a, "step"), ObjectText(a, "params"),
                                                GuidField(a, "expires_at_ms"), EpochMs());
        v2Error = r.error;
        resultData = r.data_json;
        if (!r.ok)
            error = v2Error.c_str();
    }
    else if (kind == "soul.lease.cancel")
    {
        ProtocolResult const r = protocol_.Cancel(StringField(a, "lease_id"), StringField(a, "reason"), EpochMs());
        v2Error = r.error;
        resultData = r.data_json;
        if (!r.ok)
            error = v2Error.c_str();
    }
    else if (auto handler = actions_.find(kind); handler != actions_.end())
    {
        ActionOutcome r;
        try
        {
            r = handler->second(actionJson);
        }
        catch (std::exception const& e)
        {
            TC_LOG_ERROR("server.worldserver", "[ai-soul-adapter] {} failed: {}", kind, e.what());
            r.error = "engine_error";
        }
        v2Error = r.error;
        resultData = r.data_json;
        if (!v2Error.empty())
            error = v2Error.c_str();
    }
    else
        error = "unsupported_action";

    if (ack && !id.empty())
        Report(id, error == nullptr, error, resultData);
    // A lease's action.result goes out before its first lease.update.
    protocol_.FlushDeferred(EpochMs());
}

// ---------- world snapshot (world thread) ------------------------------------

void Adapter::Snapshot()
{
    std::vector<Player*> humans;
    std::vector<Player*> bots;
    {
        std::shared_lock<std::shared_mutex> lock(*HashMapHolder<Player>::GetLock());
        for (auto const& [guid, p] : ObjectAccessor::GetPlayers())
        {
            (void)guid;
            if (!p || !p->IsInWorld() || !p->GetSession())
                continue;
            if (IsBot(p))
            {
                if (bots.size() < kMaxSnapshotBots)
                    bots.push_back(p);
            }
            else
                humans.push_back(p);
        }
    }
    if (humans.empty() && bots.empty())
        return;

    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind"); w.String("world.snapshot");

    w.Key("humans");
    w.StartArray();
    for (Player* p : humans)
    {
        w.StartObject();
        WritePlayerFields(w, p);
        w.Key("in_group"); w.Bool(p->GetGroup() != nullptr);
        // interrupts (soul_interrupts.lua low_hp / low_mana poll) and zone_assist (GetDistance).
        w.Key("hp_pct");       w.Double(Finite(p->GetHealthPct()));
        w.Key("mana_pct");     w.Double(Finite(p->GetPowerPct(POWER_MANA)));
        w.Key("combat_reach"); w.Double(Finite(p->GetCombatReach()));
        w.EndObject();
    }
    w.EndArray();

    w.Key("bots");
    w.StartArray();
    for (Player* p : bots)
    {
        Group const* grp = p->GetGroup();
        Map const* map = p->GetMap();
        w.StartObject();
        WritePlayerFields(w, p);
        w.Key("hp_pct");      w.Double(Finite(p->GetHealthPct()));
        w.Key("mana_pct");    w.Double(Finite(p->GetPowerPct(POWER_MANA)));
        w.Key("in_combat");   w.Bool(p->IsInCombat());
        w.Key("in_group");    w.Bool(grp != nullptr);
        w.Key("in_lfg");      w.Bool(grp && grp->isLFGGroup());
        w.Key("in_instance"); w.Bool(map && (map->IsDungeon() || map->IsRaid() || map->IsBattlegroundOrArena()));
        w.Key("moving");      w.Bool(p->isMoving());
        // v2 (soul progress / population): current xp, battleground and queue state.
        w.Key("xp");          w.Uint(p->GetXP());
        w.Key("in_battleground"); w.Bool(p->InBattleground());
        w.Key("in_bg_queue"); w.Bool(p->InBattlegroundQueue());
        w.Key("in_dungeon");  w.Bool(map && map->IsDungeon() && !map->IsBattlegroundOrArena());
        // Native activity facts (06_native_activity_audit.lua on 3.3.5).
        w.Key("alive");       w.Bool(p->IsAlive());
        w.Key("bg_queued");   w.Bool(p->InBattlegroundQueue());
        w.Key("bg_instance"); w.Uint(p->GetBattlegroundId());
        w.Key("bg_type");     w.Uint(static_cast<std::uint32_t>(p->GetBattlegroundTypeId()));
        // zone_assist: WorldObject::GetDistance subtracts both bodies' combat reach.
        w.Key("combat_reach"); w.Double(Finite(p->GetCombatReach()));
        w.EndObject();
    }
    w.EndArray();

    w.Key("creatures");
    w.StartArray();
    std::unordered_set<std::uint64_t> soulCreatures;
    {
        std::lock_guard<std::mutex> lk(soulMtx_);
        soulCreatures = soulCreatures_;
    }
    if (!soulCreatures.empty())
    {
        std::unordered_set<std::uint64_t> seen;
        for (Player* p : humans)
        {
            std::list<Creature*> nearby;
            Trinity::AllWorldObjectsInRange check(p, kSoulCreatureRange);
            Trinity::CreatureListSearcher<Trinity::AllWorldObjectsInRange> searcher(p, nearby, check);
            Cell::VisitGridObjects(p, searcher, kSoulCreatureRange);
            for (Creature* c : nearby)
            {
                std::uint64_t const spawn = c->GetSpawnId();
                if (!spawn || !soulCreatures.count(spawn) || !seen.insert(spawn).second)
                    continue;
                IndexCreature(c);
                Position const& home = c->GetHomePosition();
                w.StartObject();
                WriteCreatureFields(w, c);
                if (CreatureTemplate const* tmpl = c->GetCreatureTemplate())
                    Str(w, "subname", tmpl->SubName);
                w.Key("home_x"); w.Double(Finite(home.GetPositionX()));
                w.Key("home_y"); w.Double(Finite(home.GetPositionY()));
                w.Key("home_z"); w.Double(Finite(home.GetPositionZ()));
                w.EndObject();
            }
        }
    }
    w.EndArray();
    w.EndObject();
    Emit(Finish(buf));
}

// ---------- sessions + witnesses ----------------------------------------------

void Adapter::EmitSession(Player* player, bool online)
{
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind"); w.String("actor.session");
    WritePlayer(w, "player", player);
    w.Key("online"); w.Bool(online);
    w.Key("generation"); w.Uint(GenerationOf(player->GetGUID().GetCounter()));
    w.Key("native_generation"); w.Uint64(NativeGenerationOf(player));
    w.Key("observed_ms"); w.Uint64(EpochMs());
    w.EndObject();
    Emit(Finish(buf));
}

void Adapter::CohortSessions()
{
    std::vector<std::uint64_t> cohort;
    {
        std::lock_guard<std::mutex> lk(identityMtx_);
        cohort.assign(cohort_.begin(), cohort_.end());
    }
    for (std::uint64_t guid : cohort)
        if (Player* p = FindPlayer(guid))
            EmitSession(p, true);
}

// Witnesses are collected for humans and cohort bodies only; the rest of the bot
// population's kills would cost a grid search each for nobody's memory.
bool Adapter::Witnessed(Player const* player) const
{
    if (!player)
        return false;
    if (!IsBot(player))
        return true;
    std::lock_guard<std::mutex> lk(identityMtx_);
    return cohort_.count(player->GetGUID().GetCounter()) != 0;
}

// Bots within 40 yd in the same map instance and phase, and soul creatures (DB
// spawn ids), 20 of each, as lua/scripts/soul_observe.lua collects them on 3.3.5.
std::string Adapter::WitnessesJson(Player* player) const
{
    if (!Witnessed(player) || !player->IsInWorld())
        return {};
    std::list<Player*> players;
    Trinity::AllWorldObjectsInRange playerCheck(player, kWitnessRange);
    Trinity::PlayerListSearcher<Trinity::AllWorldObjectsInRange> playerSearcher(player, players, playerCheck);
    Cell::VisitWorldObjects(player, playerSearcher, kWitnessRange);
    std::list<Creature*> creatures;
    Trinity::AllWorldObjectsInRange creatureCheck(player, kWitnessRange);
    Trinity::CreatureListSearcher<Trinity::AllWorldObjectsInRange> creatureSearcher(player, creatures, creatureCheck);
    Cell::VisitGridObjects(player, creatureSearcher, kWitnessRange);

    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("captured_at_ms"); w.Uint64(EpochMs());
    w.Key("instance"); w.Uint(player->GetInstanceId());
    w.Key("phase"); w.Uint(PhaseOf(player));
    w.Key("character_guids");
    w.StartArray();
    std::size_t n = 0;
    for (Player* other : players)
    {
        if (n >= kWitnessMax)
            break;
        if (other == player || !other->IsInWorld() || !IsBot(other) || other->GetInstanceId() != player->GetInstanceId())
            continue;
        w.Uint64(other->GetGUID().GetCounter());
        ++n;
    }
    w.EndArray();
    w.Key("creature_guids");
    w.StartArray();
    n = 0;
    {
        std::lock_guard<std::mutex> lk(soulMtx_);
        for (Creature* c : creatures)
        {
            if (n >= kWitnessMax)
                break;
            std::uint64_t const spawn = c->GetSpawnId();
            if (!spawn || !c->IsInWorld() || !soulCreatures_.count(spawn))
                continue;
            w.Uint64(spawn);
            ++n;
        }
    }
    w.EndArray();
    w.EndObject();
    return Finish(buf);
}

// ---------- engine events (map threads) --------------------------------------

void Adapter::OnLogin(Player* player, bool firstLogin)
{
    if (!Enabled() || !player)
        return;
    {
        std::lock_guard<std::mutex> lk(identityMtx_);
        ++generations_[player->GetGUID().GetCounter()];
        pendingLoginSessions_.push_back(player->GetGUID().GetCounter());
    }
    for (char const* kind : { "player.login", firstLogin && !IsBot(player) ? "player.first_login" : nullptr })
    {
        if (!kind)
            continue;
        rapidjson::StringBuffer buf;
        Writer w(buf);
        w.StartObject();
        w.Key("kind"); w.String(kind);
        WritePlayer(w, "player", player);
        w.EndObject();
        Emit(Finish(buf));
    }
}

void Adapter::OnLogout(Player* player)
{
    if (!Enabled() || !player)
        return;
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind"); w.String("player.logout");
    WritePlayer(w, "player", player);
    w.EndObject();
    Emit(Finish(buf));
    EmitSession(player, false);
}

void Adapter::OnLevelChanged(Player* player, std::uint8_t oldLevel)
{
    if (!Enabled() || !player)
        return;
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind"); w.String("player.level");
    WritePlayer(w, "player", player);
    w.Key("old_level"); w.Uint(oldLevel);
    // interrupts: the body's live GetHealthPct / GetPowerPct(POWER_MANA) at the hook.
    w.Key("hp_pct");   w.Double(Finite(player->GetHealthPct()));
    w.Key("mana_pct"); w.Double(Finite(player->GetPowerPct(POWER_MANA)));
    RawObject(w, "witnesses", WitnessesJson(player));
    w.EndObject();
    Emit(Finish(buf));
}

void Adapter::OnCreatureKill(Player* killer, Creature* killed)
{
    if (!Enabled() || !killer || !killed)
        return;
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind"); w.String("player.kill_creature");
    WritePlayer(w, "player", killer);
    w.Key("creature");
    w.StartObject();
    WriteCreatureFields(w, killed);
    w.EndObject();
    w.Key("rank"); w.Uint(killed->isWorldBoss() ? 3 : killed->IsElite() ? 1 : 0);
    RawObject(w, "witnesses", WitnessesJson(killer));
    w.EndObject();
    Emit(Finish(buf));
}

void Adapter::OnPlayerKilledByCreature(Creature* killer, Player* killed)
{
    if (!Enabled() || !killed)
        return;
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind"); w.String("player.killed_by_creature");
    WritePlayer(w, "player", killed);
    if (killer)
    {
        w.Key("creature");
        w.StartObject();
        WriteCreatureFields(w, killer);
        w.EndObject();
    }
    // interrupts: the body's live GetHealthPct / GetPowerPct(POWER_MANA) at the hook.
    w.Key("hp_pct");   w.Double(Finite(killed->GetHealthPct()));
    w.Key("mana_pct"); w.Double(Finite(killed->GetPowerPct(POWER_MANA)));
    RawObject(w, "witnesses", WitnessesJson(killed));
    w.EndObject();
    Emit(Finish(buf));
}

void Adapter::OnPvpKill(Player* killer, Player* killed)
{
    if (!Enabled() || !killer || !killed)
        return;
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind"); w.String("player.killed_by_player");
    WritePlayer(w, "player", killed);
    WritePlayer(w, "killer", killer);
    RawObject(w, "witnesses", WitnessesJson(killed));
    w.EndObject();
    Emit(Finish(buf));
}

void Adapter::OnQuestStatusChange(Player* player, std::uint32_t questId)
{
    // Humans, and soul-mapped bots (their life events and leveling progress): the 3.3.5 realm hooks every quest reward.
    if (!Enabled() || !player || (IsBot(player) && !Bridge::Instance().IsSoulBot(player->GetGUID().GetCounter())))
        return;
    // player.quest_complete is the reward (3.3.5 PLAYER_EVENT_ON_COMPLETE_QUEST fires from Player::RewardQuest), not
    // the objectives turning complete.
    QuestStatus const status = player->GetQuestStatus(questId);
    char const* kind = status == QUEST_STATUS_REWARDED ? "player.quest_complete"
                     : status == QUEST_STATUS_INCOMPLETE ? "player.quest_accept"
                     : nullptr;
    if (!kind)
        return;
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind"); w.String(kind);
    WritePlayer(w, "player", player);
    w.Key("quest_id"); w.Uint(questId);
    w.Key("level"); w.Uint(player->GetLevel());
    w.Key("xp"); w.Uint(player->GetXP());
    // The owned quest lease that saw this reward (F6, 3.3.5 decorate_completion's native read).
    if (status == QUEST_STATUS_REWARDED)
        if (std::optional<OwnedQuestReward> owned = OwnedQuestRewarded(player, questId))
        {
            Str(w, "lease_id", owned->lease_id);
            w.Key("objective_complete_at_ms"); w.Uint64(owned->objective_complete_at_ms);
        }
    RawObject(w, "witnesses", WitnessesJson(player));
    w.EndObject();
    Emit(Finish(buf));
}

void Adapter::OnChat(Player* player, char const* channel, std::string const& text, Player* target)
{
    if (!Enabled() || !player || IsBot(player) || text.empty())
        return;
    std::string const trimmed = text.substr(0, 500);
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind"); w.String("player.chat");
    WritePlayer(w, "player", player);
    w.Key("channel"); w.String(channel);
    Str(w, "text", trimmed);
    WriteChatContext(w, player);
    Str(w, "scope", Chat::ScopeOf(player).Str());
    if (target)
    {
        WritePlayer(w, "target", target);
        if (IsBot(target))
        {
            GroupContextSnapshot const g = Bridge::SnapshotGroupContext(player, target);
            w.Key("group_context");
            w.StartObject();
            w.Key("grouped");            w.Bool(g.grouped);
            w.Key("bot_in_other_group"); w.Bool(g.bot_in_other_group);
            w.Key("sender_is_leader");   w.Bool(g.sender_is_leader);
            w.Key("allow_all_proven");   w.Bool(g.allow_all_proven);
            w.Key("in_lfg");             w.Bool(g.in_lfg);
            w.Key("in_dungeon");         w.Bool(g.in_dungeon);
            w.Key("member_count");       w.Uint(g.member_count);
            w.EndObject();
        }
    }
    w.EndObject();
    Emit(Finish(buf));
}

void Adapter::OnPartyChat(Player* player, std::string const& text, Group const* group, std::uint32_t chatType)
{
    // Bots reach here only through PlayerbotV2's own group chat (patch 0004),
    // as mod-playerbots bot lines reach 3.3.5's group-chat hook.
    char const* const channel = Coordination::GroupChannel(chatType);
    if (!Enabled() || !player || !channel || text.empty())
        return;
    std::string const trimmed = text.substr(0, 500);
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind"); w.String("player.chat");
    WritePlayer(w, "player", player);
    w.Key("channel"); w.String(channel);
    Str(w, "text", trimmed);
    WriteChatContext(w, player);
    w.Key("members");
    w.StartArray();
    if (group)
        for (GroupReference const& ref : group->GetMembers())
            if (Player const* member = ref.GetSource())
                w.Uint64(member->GetGUID().GetCounter());
    w.EndArray();
    Coordination::GroupChatFacts const facts = Coordination::ObserveGroupChat(player, group, chatType);
    w.Key("audience");
    w.StartArray();
    for (std::uint64_t guid : facts.audience)
        w.Uint64(guid);
    w.EndArray();
    if (!facts.scope.empty())
        Str(w, "scope", facts.scope);
    RawObject(w, "chat_observation", facts.observation_json);
    w.EndObject();
    Emit(Finish(buf));
}

void Adapter::OnShopCommand(Player* player, std::string const& text)
{
    if (!Enabled() || !player)
        return;
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind"); w.String("player.command");
    WritePlayer(w, "player", player);
    std::string const trimmed = text.substr(0, 500);
    Str(w, "text", trimmed);
    w.EndObject();
    Emit(Finish(buf));
}

void Adapter::OnGroupOutcome(std::uint64_t botGuidLow, Player const* bot, char const* outcome,
                             std::string const& completion, std::string const& command,
                             std::string const& correlationId, std::string const& decisionId,
                             std::uint32_t memberCount, bool inLfg, bool inDungeon)
{
    if (!Enabled() || correlationId.empty() || !botGuidLow)
        return;
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind"); w.String("group.outcome");
    w.Key("bot");
    w.StartObject();
    if (bot)
        WritePlayerFields(w, bot);
    else
    {
        w.Key("guid"); w.Uint64(botGuidLow);
        w.Key("name"); w.String("unknown");
        w.Key("is_bot"); w.Bool(true);
    }
    w.EndObject();
    Str(w, "correlation_id", correlationId);
    w.Key("outcome");      w.String(outcome);
    Str(w, "completion", completion);
    w.Key("command");
    if (command.empty())
        w.Null();
    else
        w.String(command.c_str(), static_cast<rapidjson::SizeType>(command.size()));
    w.Key("member_count"); w.Uint(memberCount);
    w.Key("in_lfg");       w.Bool(inLfg);
    w.Key("in_dungeon");   w.Bool(inDungeon);
    if (!decisionId.empty())
        Str(w, "decision_id", decisionId);
    w.EndObject();
    Emit(Finish(buf));
}

void Adapter::OnGeneralChat(Player* player, std::string const& text)
{
    OnPublicChannelChat(player, "general", text);
}

void Adapter::OnPublicChannelChat(Player* player, char const* channelName, std::string const& text)
{
    if (!Enabled() || !player || IsBot(player) || text.empty() || !channelName)
        return;
    std::string const trimmed = text.substr(0, 500);
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind"); w.String("player.chat");
    WritePlayer(w, "player", player);
    w.Key("channel"); w.String(channelName);
    Str(w, "text", trimmed);
    WriteChatContext(w, player);
    Str(w, "scope", Chat::ScopeOf(player).Str());
    w.Key("audience");
    w.StartArray();
    for (std::uint64_t guid : Chat::GeneralAudience(player))
        w.Uint64(guid);
    w.EndArray();
    w.EndObject();
    Emit(Finish(buf));
}

void Adapter::OnDuel(char const* phase, Player* challenger, Player* target, char const* endType)
{
    if (!Enabled() || !challenger || !target)
        return;
    // Every bot-vs-bot ambient duel would flood the outbox; the sidecar needs the duels a human, an
    // adapter cohort body or a chat cohort body takes part in.
    bool const relevant = !IsBot(challenger) || !IsBot(target) || Witnessed(challenger) || Witnessed(target) ||
                          Chat::InChatCohort(challenger->GetGUID().GetCounter()) ||
                          Chat::InChatCohort(target->GetGUID().GetCounter());
    if (!relevant)
        return;
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind"); w.String("duel.event");
    w.Key("phase"); w.String(phase);
    WritePlayer(w, "challenger", challenger);
    WritePlayer(w, "target", target);
    if (endType)
    {
        w.Key("end_type"); w.String(endType);
    }
    w.EndObject();
    Emit(Finish(buf));
}

} // namespace AiSoul
