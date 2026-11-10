// SPDX-License-Identifier: GPL-2.0-or-later

#include "AiSoulBridge.h"
#include "AiSoulAdapter.h"

#include "CellImpl.h"
#include "Channel.h"
#include "ChannelMgr.h"
#include "ChatPackets.h"
#include "Config.h"
#include "Creature.h"
#include "DB2Stores.h"
#include "DatabaseEnv.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "GameTime.h"
#include "GridNotifiersImpl.h"
#include "Group.h"
#include "GroupMgr.h"
#include "Log.h"
#include "Map.h"
#include "MotionMaster.h"
#include "ObjectAccessor.h"
#include "Player.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Api/ClassicSpec.h"
#include "Api/PlayerbotAPI.h"
#include "Bot/BotAI.h"
#include "Bot/BotChatReactor.h"
#include "Bot/BotRegistry.h"
#include "Bot/ChannelChat.h"
#include "Bot/ClassTables.h"
#include "Fleet/OwnerRegistry.h"
#include "LfgBotFill.h"
#include "Services.h"
#endif

#include <rapidjson/document.h>
#include <rapidjson/stringbuffer.h>
#include <rapidjson/writer.h>

#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <string_view>

namespace AiSoul
{

namespace
{

constexpr std::uint64_t kMappedCacheTtlMs   = 15ULL * 60ULL * 1000ULL;
constexpr std::uint64_t kUnmappedCacheTtlMs = 2ULL * 60ULL * 1000ULL;

std::uint64_t NowMs()
{
    return static_cast<std::uint64_t>(GameTime::GetGameTimeMS());
}

std::uint64_t PairKey(std::uint64_t playerGuidLow, std::uint64_t botGuidLow)
{
    return (playerGuidLow * 0x9E3779B97F4A7C15ULL) ^ (botGuidLow + 0x517CC1B727220A95ULL);
}

bool IsBotPlayer(Player const* p)
{
    return p && p->GetSession() && p->GetSession()->IsBot();
}

bool IsHumanPlayer(Player const* p)
{
    return p && p->GetSession() && !p->GetSession()->IsBot();
}

std::string EnvOrEmpty(char const* name)
{
    char const* v = std::getenv(name);
    return v ? std::string(v) : std::string{};
}

bool EnvBool(char const* name, bool fallback)
{
    std::string const raw = EnvOrEmpty(name);
    if (raw.empty())
        return fallback;
    if (raw == "1" || raw == "true" || raw == "TRUE" || raw == "yes")
        return true;
    if (raw == "0" || raw == "false" || raw == "FALSE" || raw == "no")
        return false;
    return fallback;
}

std::string LowerAscii(std::string s)
{
    for (char& ch : s)
        ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
    return s;
}

bool ContainsWholeWord(std::string const& textLower, std::string const& wordLower)
{
    if (wordLower.size() < 3)
        return false;
    std::size_t pos = 0;
    while ((pos = textLower.find(wordLower, pos)) != std::string::npos)
    {
        bool const leftOk  = (pos == 0) || !std::isalnum(static_cast<unsigned char>(textLower[pos - 1]));
        std::size_t const end = pos + wordLower.size();
        bool const rightOk = (end == textLower.size()) || !std::isalnum(static_cast<unsigned char>(textLower[end]));
        if (leftOk && rightOk)
            return true;
        pos = end;
    }
    return false;
}

#ifdef PLAYERBOT_V2_SOUL_HOOKS
bool SuppressCannedChatForSoulBot(std::uint64_t botGuidLow)
{
    return Bridge::Instance().IsSoulBot(botGuidLow);
}
#endif

} // namespace

Bridge& Bridge::Instance()
{
    static Bridge instance;
    return instance;
}

Bridge::~Bridge()
{
    Shutdown();
}

void Bridge::LoadConfig()
{
    cfg_.enabled = sConfigMgr->GetBoolDefault("AiSoulBridge.Enable", true, true);
    cfg_.endpoint.host = sConfigMgr->GetStringDefault("AiSoulBridge.SidecarHost", "127.0.0.1", true);
    cfg_.endpoint.port = static_cast<std::uint16_t>(
        std::clamp<int>(sConfigMgr->GetIntDefault("AiSoulBridge.SidecarPort", 8788, true), 1, 65535));
    cfg_.endpoint.token = sConfigMgr->GetStringDefault("AiSoulBridge.SidecarToken", "", true);
    cfg_.endpoint.timeout_ms = static_cast<std::uint32_t>(
        std::clamp<int>(sConfigMgr->GetIntDefault("AiSoulBridge.TimeoutMs", 12000, true), 1000, 60000));
    cfg_.max_queue = static_cast<std::uint32_t>(
        std::clamp<int>(sConfigMgr->GetIntDefault("AiSoulBridge.MaxQueue", 64, true), 8, 512));
    cfg_.say_listen_range = std::clamp<float>(
        sConfigMgr->GetFloatDefault("AiSoulBridge.SayListenRange", 25.0f, true), 5.0f, 60.0f);
    cfg_.observe_cooldown_sec = static_cast<std::uint32_t>(
        std::clamp<int>(sConfigMgr->GetIntDefault("AiSoulBridge.ObserveCooldownSec", 10, true), 2, 300));
    cfg_.admission_tick_sec = static_cast<std::uint32_t>(
        std::clamp<int>(sConfigMgr->GetIntDefault("AiSoulBridge.AdmissionTickSec", 10, true), 5, 300));
    cfg_.admission_batch_size = static_cast<std::uint32_t>(
        std::clamp<int>(sConfigMgr->GetIntDefault("AiSoulBridge.AdmissionBatchSize", 4, true), 1, 20));
    cfg_.reconcile_interval_sec = static_cast<std::uint32_t>(
        std::clamp<int>(sConfigMgr->GetIntDefault("AiSoulBridge.ReconcileIntervalSec", 60, true), 15, 600));
    cfg_.public_chat_enable = sConfigMgr->GetBoolDefault("AiSoulBridge.PublicChatEnable", false, true);
    cfg_.public_chat_tick_sec = static_cast<std::uint32_t>(
        std::clamp<int>(sConfigMgr->GetIntDefault("AiSoulBridge.PublicChatTickSec", 45, true), 15, 600));
    cfg_.overnight_simulation = sConfigMgr->GetBoolDefault("AiSoulBridge.OvernightSimulation", false, true);
    cfg_.announce_dings = sConfigMgr->GetBoolDefault("AiSoulBridge.AnnounceDings", false, true);

    std::string const envUrl = EnvOrEmpty("AI_MMO_SIDECAR_URL");
    if (!envUrl.empty())
    {
        std::string parsedHost;
        std::uint16_t parsedPort = cfg_.endpoint.port;
        if (ParseSidecarUrl(envUrl, parsedHost, parsedPort))
        {
            cfg_.endpoint.host = parsedHost;
            cfg_.endpoint.port = parsedPort;
        }
    }

    std::string const envToken = EnvOrEmpty("AI_MMO_SIDECAR_TOKEN");
    if (!envToken.empty())
        cfg_.endpoint.token = envToken;

    cfg_.public_chat_enable   = EnvBool("AI_MMO_PLAYERBOT_PUBLIC_CHAT", cfg_.public_chat_enable);
    cfg_.overnight_simulation = EnvBool("AI_MMO_PLAYERBOT_OVERNIGHT_CHAT", cfg_.overnight_simulation);
    cfg_.announce_dings       = EnvBool("AI_MMO_PLAYERBOT_DINGS", cfg_.announce_dings);
}

void Bridge::Init()
{
    if (initialized_.load(std::memory_order_acquire))
        return;

    LoadConfig();
    if (!cfg_.enabled)
    {
        TC_LOG_INFO("server.worldserver", "[ai-soul-bridge] disabled by configuration");
        return;
    }

    stopping_.store(false, std::memory_order_release);
    workerThread_ = std::thread(&Bridge::WorkerLoop, this);
    initialized_.store(true, std::memory_order_release);
    Adapter::Instance().Init(cfg_.endpoint);

#ifdef PLAYERBOT_V2_SOUL_HOOKS
    Playerbot::BotChatReactor::SetExternalChatSuppressFn(&SuppressCannedChatForSoulBot);
#endif

    std::uint64_t const now = NowMs();
    nextAdmissionTickMs_  = now + cfg_.admission_tick_sec * 1000ULL;
    nextReconcileTickMs_  = now + 15000ULL;
    nextPublicChatTickMs_ = now + cfg_.public_chat_tick_sec * 1000ULL;

    TC_LOG_INFO("server.worldserver",
                "[ai-soul-bridge] initialized sidecar=http://{}:{} max_queue={} public_chat={}",
                cfg_.endpoint.host, cfg_.endpoint.port, cfg_.max_queue, cfg_.public_chat_enable ? 1 : 0);
}

void Bridge::Shutdown()
{
    if (!initialized_.exchange(false, std::memory_order_acq_rel))
        return;
    Adapter::Instance().Shutdown();

#ifdef PLAYERBOT_V2_SOUL_HOOKS
    Playerbot::BotChatReactor::SetExternalChatSuppressFn(nullptr);
#endif

    stopping_.store(true, std::memory_order_release);
    workerClient_.Cancel();
    queueCv_.notify_all();
    if (workerThread_.joinable())
        workerThread_.join();

    {
        std::lock_guard<std::mutex> lk(queueMtx_);
        workerQueue_.clear();
    }
    {
        std::lock_guard<std::mutex> lk(completedMtx_);
        completedQueue_.clear();
    }
    {
        std::lock_guard<std::mutex> lk(pairMtx_);
        inFlightDirectedPairs_.clear();
    }
}

void Bridge::WorkerLoop()
{
    for (;;)
    {
        HttpJob job;
        {
            std::unique_lock<std::mutex> lk(queueMtx_);
            queueCv_.wait(lk, [&]()
            {
                return stopping_.load(std::memory_order_acquire) || !workerQueue_.empty();
            });
            if (stopping_.load(std::memory_order_acquire))
                break;
            job = std::move(workerQueue_.front());
            workerQueue_.pop_front();
        }

        HttpResult res = workerClient_.Request(cfg_.endpoint, job.method, job.path, job.body);
        if (stopping_.load(std::memory_order_acquire))
            break;

        {
            std::lock_guard<std::mutex> lk(completedMtx_);
            completedQueue_.push_back(CompletedJob{std::move(job), std::move(res)});
        }
    }
}

bool Bridge::EnqueueJob(HttpJob&& job)
{
    if (!initialized_.load(std::memory_order_acquire) || stopping_.load(std::memory_order_acquire))
        return false;

    {
        std::lock_guard<std::mutex> lk(queueMtx_);
        if (workerQueue_.size() >= cfg_.max_queue)
            return false;
        workerQueue_.push_back(std::move(job));
    }
    queueCv_.notify_one();
    return true;
}

bool Bridge::IsSoulBot(std::uint64_t botGuidLow) const
{
    std::lock_guard<std::mutex> lk(lookupMtx_);
    auto const it = lookupCache_.find(botGuidLow);
    return it != lookupCache_.end() && it->second.state == LookupState::Mapped;
}

bool Bridge::IsCommandLikeMessage(std::string const& msg)
{
    if (msg.empty())
        return true;
    char const first = msg.front();
    return first == '.' || first == ';' || first == '/' || first == '!';
}

GroupContextSnapshot Bridge::SnapshotGroupContext(Player const* sender, Player const* bot)
{
    GroupContextSnapshot ctx;
    if (!sender || !bot)
        return ctx;

    Group const* botGroup = bot->GetGroup();
    ctx.grouped            = botGroup && botGroup->IsMember(sender->GetGUID());
    ctx.bot_in_other_group = botGroup && !ctx.grouped;
    ctx.sender_is_leader   = ctx.grouped && botGroup->IsLeader(sender->GetGUID());
    ctx.member_count       = botGroup ? botGroup->GetMembersCount() : 0;
    ctx.in_lfg             = botGroup ? botGroup->isLFGGroup() : false;
    if (Map const* m = bot->GetMap())
        ctx.in_dungeon = m->IsDungeon() || m->IsRaid();

    // Command authority mirrors BotCommandParser::IsAuthorized:
    // Owned companions obey only their owner; unowned grouped world bots obey
    // the party leader.
    bool authorized = ctx.sender_is_leader;
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (Playerbot::Services::Initialized())
    {
        Playerbot::BotId const botId = bot->GetGUID().GetCounter();
        Playerbot::OwnerBinding const owner = Playerbot::Services::Owners().GetOwner(botId);
        if (owner.account_id != 0)
        {
            std::uint32_t const senderAcct = sender->GetSession() ? sender->GetSession()->GetAccountId() : 0;
            authorized = Playerbot::Services::Owners().IsOwner(botId, senderAcct, sender->GetGUID().GetCounter());
        }
    }
#endif
    ctx.allow_all_proven = authorized;
    return ctx;
}

void Bridge::QueueLookupIfNeeded(std::uint64_t botGuidLow, std::uint8_t botLevel, std::uint32_t zoneId)
{
    std::uint64_t const now = NowMs();
    {
        std::lock_guard<std::mutex> lk(lookupMtx_);
        auto it = lookupCache_.find(botGuidLow);
        if (it != lookupCache_.end())
        {
            if (it->second.state == LookupState::Pending || now < it->second.expires_at_ms)
                return;
        }
        LookupEntry& entry  = lookupCache_[botGuidLow];
        entry.state         = LookupState::Pending;
        entry.expires_at_ms = now + 30000ULL;
    }

    rapidjson::StringBuffer buf;
    rapidjson::Writer<rapidjson::StringBuffer> w(buf);
    w.StartObject();
    w.Key("character_guid"); w.Uint64(botGuidLow);
    w.EndObject();

    HttpJob job;
    job.kind         = JobKind::Lookup;
    job.path         = "/playerbot/lookup";
    job.body         = std::string(buf.GetString(), buf.GetSize());
    job.bot_guid_low = botGuidLow;
    job.bot_level    = botLevel;
    job.zone_id      = zoneId;
    if (!EnqueueJob(std::move(job)))
    {
        std::lock_guard<std::mutex> lk(lookupMtx_);
        lookupCache_.erase(botGuidLow);
    }
}

void Bridge::ReleaseDirectedPair(std::uint64_t playerGuidLow, std::uint64_t botGuidLow)
{
    std::lock_guard<std::mutex> lk(pairMtx_);
    inFlightDirectedPairs_.erase(PairKey(playerGuidLow, botGuidLow));
}

void Bridge::EnqueueDirectedChatJob(DirectedChatSnapshot const& snap, std::uint32_t soulId)
{
    std::uint64_t const key = PairKey(snap.player_guid_low, snap.bot_guid_low);
    {
        std::lock_guard<std::mutex> lk(pairMtx_);
        if (!inFlightDirectedPairs_.insert(key).second)
            return; // Per-(player, soul) turn serialization.
    }

    rapidjson::StringBuffer buf;
    rapidjson::Writer<rapidjson::StringBuffer> w(buf);
    w.StartObject();
    if (soulId > 0)
    {
        w.Key("soul_id"); w.Uint(soulId);
    }
    w.Key("character_guid"); w.Uint64(snap.bot_guid_low);
    w.Key("char_name");      w.String(snap.bot_name.c_str(), static_cast<rapidjson::SizeType>(snap.bot_name.size()));
    w.Key("char_race");      w.Uint(snap.bot_race);
    w.Key("char_class");     w.Uint(snap.bot_class);
    w.Key("char_level");     w.Uint(std::clamp<std::uint8_t>(snap.bot_level, 1, 80));
    w.Key("player_guid");    w.Uint64(snap.player_guid_low);
    w.Key("player_name");    w.String(snap.player_name.c_str(), static_cast<rapidjson::SizeType>(snap.player_name.size()));
    w.Key("original_msg");   w.String(snap.message.c_str(), static_cast<rapidjson::SizeType>(snap.message.size()));
    w.Key("channel");        w.String(snap.channel.c_str(), static_cast<rapidjson::SizeType>(snap.channel.size()));
    w.Key("zone_id");        w.Uint(snap.zone_id);
    if (snap.channel == "whisper")
    {
        w.Key("group_context");
        w.StartObject();
        w.Key("grouped");            w.Bool(snap.group_ctx.grouped);
        w.Key("bot_in_other_group"); w.Bool(snap.group_ctx.bot_in_other_group);
        w.Key("sender_is_leader");   w.Bool(snap.group_ctx.sender_is_leader);
        w.Key("allow_all_proven");   w.Bool(snap.group_ctx.allow_all_proven);
        w.Key("in_lfg");             w.Bool(snap.group_ctx.in_lfg);
        w.Key("in_dungeon");         w.Bool(snap.group_ctx.in_dungeon);
        w.Key("member_count");       w.Uint(std::min<std::uint32_t>(snap.group_ctx.member_count, 40));
        w.EndObject();
    }
    w.EndObject();

    HttpJob job;
    job.kind            = JobKind::DirectedChat;
    job.path            = "/playerbot/chat";
    job.body            = std::string(buf.GetString(), buf.GetSize());
    job.bot_guid_low    = snap.bot_guid_low;
    job.player_guid_low = snap.player_guid_low;
    job.soul_id         = soulId;
    job.channel         = snap.channel;
    if (!EnqueueJob(std::move(job)))
        ReleaseDirectedPair(snap.player_guid_low, snap.bot_guid_low);
}

void Bridge::OnPlayerLogin(Player* player)
{
    if (!initialized_.load(std::memory_order_acquire) || !player)
        return;

    if (IsHumanPlayer(player))
    {
        ++humansOnline_;
        if (Adapter::Instance().Owns("presence"))
            return;
        HttpJob job;
        job.kind = JobKind::WorldPlayerCount;
        job.path = "/world/players/login";
        job.body = "{}";
        EnqueueJob(std::move(job));
        return;
    }

    if (IsBotPlayer(player))
        QueueLookupIfNeeded(player->GetGUID().GetCounter(), player->GetLevel(), player->GetZoneId());
}

void Bridge::OnPlayerLogout(Player* player)
{
    if (!initialized_.load(std::memory_order_acquire) || !player)
        return;

    if (IsHumanPlayer(player))
    {
        if (humansOnline_ > 0)
            --humansOnline_;
        if (Adapter::Instance().Owns("presence"))
            return;
        HttpJob job;
        job.kind = JobKind::WorldPlayerCount;
        job.path = "/world/players/logout";
        job.body = "{}";
        EnqueueJob(std::move(job));
        return;
    }

    if (!IsBotPlayer(player))
        return;

    std::uint64_t const botGuidLow = player->GetGUID().GetCounter();
    acknowledgedAdmissionFp_.erase(botGuidLow);
    if (Adapter::Instance().Owns("population"))
        return;

    std::uint32_t soulId = 0;
    {
        std::lock_guard<std::mutex> lk(lookupMtx_);
        auto const it = lookupCache_.find(botGuidLow);
        if (it != lookupCache_.end() && it->second.state == LookupState::Mapped)
            soulId = it->second.soul_id;
    }
    if (soulId == 0)
        return;

    rapidjson::StringBuffer buf;
    rapidjson::Writer<rapidjson::StringBuffer> w(buf);
    w.StartObject();
    w.Key("soul_id"); w.Uint(soulId);
    w.Key("signals");
    w.StartObject();
    w.Key("nearHuman");  w.Bool(false);
    w.Key("inCombat");   w.Bool(false);
    w.Key("inGroup");    w.Bool(false);
    w.Key("inLfg");      w.Bool(false);
    w.Key("inInstance"); w.Bool(false);
    w.EndObject();
    w.EndObject();

    HttpJob job;
    job.kind         = JobKind::PopulationAdmission;
    job.path         = "/population/admission";
    job.body         = std::string(buf.GetString(), buf.GetSize());
    job.bot_guid_low = botGuidLow;
    job.soul_id      = soulId;
    EnqueueJob(std::move(job));
}

void Bridge::OnWhisperSent(Player* sender, Player* receiver, std::string const& msg)
{
    if (!initialized_.load(std::memory_order_acquire) || Adapter::Instance().Owns("bot_chat"))
        return;
    if (!IsHumanPlayer(sender) || !IsBotPlayer(receiver) || IsCommandLikeMessage(msg))
        return;
    if (!receiver->IsAlive())
        return;

    DirectedChatSnapshot snap;
    snap.player_guid_low = sender->GetGUID().GetCounter();
    snap.player_name     = sender->GetName();
    snap.bot_guid_low    = receiver->GetGUID().GetCounter();
    snap.bot_name        = receiver->GetName();
    snap.bot_race        = receiver->GetRace();
    snap.bot_class       = receiver->GetClass();
    snap.bot_level       = receiver->GetLevel();
    snap.zone_id         = receiver->GetZoneId();
    snap.channel         = "whisper";
    snap.message         = msg.substr(0, 500);
    snap.group_ctx       = SnapshotGroupContext(sender, receiver);

    std::uint32_t mappedSoulId = 0;
    bool shouldQueueNow        = false;
    bool needsLookup           = false;
    std::uint64_t const now    = NowMs();
    {
        std::lock_guard<std::mutex> lk(lookupMtx_);
        auto it = lookupCache_.find(snap.bot_guid_low);
        if (it != lookupCache_.end() && now < it->second.expires_at_ms)
        {
            if (it->second.state == LookupState::Mapped)
            {
                mappedSoulId   = it->second.soul_id;
                shouldQueueNow = true;
            }
            // Unmapped bots fall back to PlayerbotV2's built-in canned reactor.
        }
        else
        {
            deferredFirstChat_[snap.bot_guid_low] = snap;
            needsLookup = true;
        }
    }

    if (needsLookup)
        QueueLookupIfNeeded(snap.bot_guid_low, snap.bot_level, snap.zone_id);
    else if (shouldQueueNow)
        EnqueueDirectedChatJob(snap, mappedSoulId);
}

void Bridge::OnSaySent(Player* sender, std::string const& msg)
{
    if (!initialized_.load(std::memory_order_acquire) || Adapter::Instance().Owns("bot_chat"))
        return;
    if (!IsHumanPlayer(sender) || IsCommandLikeMessage(msg))
        return;

    std::list<Player*> nearby;
    Position const pos = sender->GetPosition();
    Trinity::AnyPlayerInPositionRangeCheck check(&pos, cfg_.say_listen_range, /*reqAlive=*/true);
    Trinity::PlayerListSearcher<Trinity::AnyPlayerInPositionRangeCheck> searcher(sender, nearby, check);
    Cell::VisitWorldObjects(sender, searcher, cfg_.say_listen_range);

    std::string const lowerMsg = LowerAscii(msg);
    ObjectGuid const selected  = sender->GetTarget();

    Player* chosenBot          = nullptr;
    std::uint32_t chosenSoulId = 0;
    float bestDist             = cfg_.say_listen_range + 1.0f;

    for (Player* candidate : nearby)
    {
        if (!IsBotPlayer(candidate) || candidate == sender)
            continue;
        std::uint64_t const guidLow = candidate->GetGUID().GetCounter();
        std::uint32_t soulId = 0;
        {
            std::lock_guard<std::mutex> lk(lookupMtx_);
            auto const it = lookupCache_.find(guidLow);
            if (it == lookupCache_.end() || it->second.state != LookupState::Mapped)
                continue;
            soulId = it->second.soul_id;
        }

        std::string const botLower = LowerAscii(candidate->GetName());
        bool const named    = ContainsWholeWord(lowerMsg, botLower);
        bool const targeted = (selected == candidate->GetGUID());
        if (named || targeted)
        {
            chosenBot    = candidate;
            chosenSoulId = soulId;
            break;
        }

        float const d = sender->GetDistance(candidate);
        if (d < bestDist && d <= 12.0f)
        {
            bestDist     = d;
            chosenBot    = candidate;
            chosenSoulId = soulId;
        }
    }

    if (!chosenBot || chosenSoulId == 0)
        return;

    DirectedChatSnapshot snap;
    snap.player_guid_low = sender->GetGUID().GetCounter();
    snap.player_name     = sender->GetName();
    snap.bot_guid_low    = chosenBot->GetGUID().GetCounter();
    snap.bot_name        = chosenBot->GetName();
    snap.bot_race        = chosenBot->GetRace();
    snap.bot_class       = chosenBot->GetClass();
    snap.bot_level       = chosenBot->GetLevel();
    snap.zone_id         = chosenBot->GetZoneId();
    snap.channel         = "say";
    snap.message         = msg.substr(0, 500);
    EnqueueDirectedChatJob(snap, chosenSoulId);
}

void Bridge::RecordObservation(Player* player, char const* eventKind, std::string const& observation)
{
    if (!initialized_.load(std::memory_order_acquire) || !IsHumanPlayer(player) || observation.empty())
        return;
    if (Adapter::Instance().Owns("observe"))
        return;

    std::uint64_t const playerGuidLow = player->GetGUID().GetCounter();
    std::uint64_t const now           = NowMs();
    {
        std::lock_guard<std::mutex> lk(observeMtx_);
        auto const it = lastObserveMsByPlayer_.find(playerGuidLow);
        if (it != lastObserveMsByPlayer_.end() &&
            now - it->second < static_cast<std::uint64_t>(cfg_.observe_cooldown_sec) * 1000ULL)
        {
            return;
        }
        if (lastObserveMsByPlayer_.size() > 2048)
            lastObserveMsByPlayer_.clear();
        lastObserveMsByPlayer_[playerGuidLow] = now;
    }

    std::string const playerName = player->GetName();
    std::string const obsTrimmed = observation.substr(0, 200);

    rapidjson::StringBuffer buf;
    rapidjson::Writer<rapidjson::StringBuffer> w(buf);
    w.StartObject();
    w.Key("player_guid"); w.Uint64(playerGuidLow);
    w.Key("player_name"); w.String(playerName.c_str(), static_cast<rapidjson::SizeType>(playerName.size()));
    w.Key("map");         w.Int(static_cast<int>(player->GetMapId()));
    w.Key("x");           w.Double(player->GetPositionX());
    w.Key("y");           w.Double(player->GetPositionY());
    w.Key("event_kind");  w.String(eventKind);
    w.Key("observation"); w.String(obsTrimmed.c_str(), static_cast<rapidjson::SizeType>(obsTrimmed.size()));
    w.EndObject();

    HttpJob job;
    job.kind            = JobKind::SoulObserve;
    job.path            = "/soul/observe";
    job.body            = std::string(buf.GetString(), buf.GetSize());
    job.player_guid_low = playerGuidLow;
    EnqueueJob(std::move(job));
}

void Bridge::OnCreatureKill(Player* killer, Creature* killed)
{
    if (!killed || !IsHumanPlayer(killer))
        return;
    RecordObservation(killer, "combat", "slain " + killed->GetName());
}

void Bridge::OnPlayerKilledByCreature(Creature* killer, Player* killed)
{
    if (!killed)
        return;
    if (IsHumanPlayer(killed))
    {
        std::string const killerName = killer ? killer->GetName() : std::string("a creature");
        RecordObservation(killed, "death", "fell in battle against " + killerName);
        return;
    }
    if (IsBotPlayer(killed))
    {
        std::uint64_t const botGuidLow = killed->GetGUID().GetCounter();
        std::uint32_t soulId = 0;
        {
            std::lock_guard<std::mutex> lk(lookupMtx_);
            auto const it = lookupCache_.find(botGuidLow);
            if (it != lookupCache_.end() && it->second.state == LookupState::Mapped)
                soulId = it->second.soul_id;
        }
        if (soulId > 0)
        {
            if (Adapter::Instance().Owns("program"))
                return;
            std::uint8_t& deaths = botDeathCounts_[botGuidLow];
            if (++deaths >= 3)
            {
                deaths = 0;
                RequestProgramCompile(botGuidLow, soulId, killed->GetLevel(), "died_3x");
            }
        }
    }
}

void Bridge::OnLevelChanged(Player* player, std::uint8_t oldLevel)
{
    if (!player || player->GetLevel() <= oldLevel)
        return;

    if (IsHumanPlayer(player))
    {
        RecordObservation(player, "level", "reached level " + std::to_string(player->GetLevel()));
        return;
    }

    if (!IsBotPlayer(player))
        return;

    std::uint64_t const botGuidLow = player->GetGUID().GetCounter();
    std::uint32_t soulId = 0;
    {
        std::lock_guard<std::mutex> lk(lookupMtx_);
        auto const it = lookupCache_.find(botGuidLow);
        if (it != lookupCache_.end() && it->second.state == LookupState::Mapped)
            soulId = it->second.soul_id;
    }
    if (soulId == 0)
        return;

    if (player->GetLevel() % 5 == 0 && !Adapter::Instance().Owns("program"))
        RequestProgramCompile(botGuidLow, soulId, player->GetLevel(), "leveled_5");

    if (cfg_.announce_dings && cfg_.public_chat_enable && !Adapter::Instance().Owns("public_chat"))
    {
        rapidjson::StringBuffer buf;
        rapidjson::Writer<rapidjson::StringBuffer> w(buf);
        w.StartObject();
        w.Key("soul_id");              w.Uint(soulId);
        w.Key("character_guid");       w.Uint64(botGuidLow);
        w.Key("char_name");            w.String(player->GetName().c_str(), static_cast<rapidjson::SizeType>(player->GetName().size()));
        w.Key("char_race");            w.Uint(player->GetRace());
        w.Key("char_class");           w.Uint(player->GetClass());
        w.Key("char_level");           w.Uint(player->GetLevel());
        w.Key("channel");              w.String("general");
        w.Key("zone_id");              w.Uint(player->GetZoneId());
        w.Key("humans_online");        w.Uint(humansOnline_);
        w.Key("overnight_simulation"); w.Bool(cfg_.overnight_simulation);
        std::string const hint = "Just reached level " + std::to_string(player->GetLevel()) + ".";
        w.Key("hint");                 w.String(hint.c_str(), static_cast<rapidjson::SizeType>(hint.size()));
        w.EndObject();

        HttpJob job;
        job.kind         = JobKind::PublicChat;
        job.path         = "/playerbot/chat";
        job.body         = std::string(buf.GetString(), buf.GetSize());
        job.bot_guid_low = botGuidLow;
        job.soul_id      = soulId;
        job.channel      = "general";
        EnqueueJob(std::move(job));
    }
}

void Bridge::OnWorldUpdate(std::uint32_t /*diffMs*/)
{
    if (!initialized_.load(std::memory_order_acquire))
        return;

    std::deque<CompletedJob> batch;
    {
        std::lock_guard<std::mutex> lk(completedMtx_);
        batch.swap(completedQueue_);
    }

    for (CompletedJob& done : batch)
        HandleCompleted(std::move(done));

    std::uint64_t const now = NowMs();
    Adapter::Instance().OnWorldUpdate(now);
    TickPendingGroupOutcomes(now);
    TickPopulationAdmissions(now);
    TickPopulationReconcile(now);
    TickPublicChat(now);
}

void Bridge::HandleCompleted(CompletedJob&& done)
{
    switch (done.job.kind)
    {
        case JobKind::Lookup:
            HandleLookupCompleted(done);
            break;
        case JobKind::DirectedChat:
            HandleDirectedChatCompleted(done);
            break;
        case JobKind::PublicChat:
            HandlePublicChatCompleted(done);
            break;
        case JobKind::ProgramCurrent:
            HandleProgramCompleted(done, /*wasCurrentCheck=*/true);
            break;
        case JobKind::ProgramCompile:
            HandleProgramCompleted(done, /*wasCurrentCheck=*/false);
            break;
        case JobKind::StrategyStateVerify:
            HandleStrategyVerifyCompleted(done);
            break;
        case JobKind::PopulationAdmission:
            HandleAdmissionCompleted(done);
            break;
        default:
            break;
    }
}

void Bridge::HandleLookupCompleted(CompletedJob const& done)
{
    std::uint64_t const botGuidLow = done.job.bot_guid_low;
    std::uint32_t soulId = 0;
    std::string canonicalName;

    if (done.res.transport_ok && done.res.status_code == 200)
    {
        rapidjson::Document doc;
        doc.Parse(done.res.body.c_str(), done.res.body.size());
        if (!doc.HasParseError() && doc.IsObject())
        {
            if (auto it = doc.FindMember("soul_id"); it != doc.MemberEnd() && it->value.IsUint())
                soulId = it->value.GetUint();
            if (auto it = doc.FindMember("canonical_name"); it != doc.MemberEnd() && it->value.IsString())
                canonicalName = it->value.GetString();
        }
    }

    bool shouldSyncProgram = false;
    DirectedChatSnapshot deferredChat;
    bool hasDeferredChat = false;
    std::uint64_t const now = NowMs();
    {
        std::lock_guard<std::mutex> lk(lookupMtx_);
        LookupEntry& entry   = lookupCache_[botGuidLow];
        entry.soul_id        = soulId;
        entry.canonical_name = canonicalName;
        if (soulId > 0)
        {
            entry.state         = LookupState::Mapped;
            entry.expires_at_ms = now + kMappedCacheTtlMs;
            if (!entry.program_synced)
            {
                entry.program_synced = true;
                shouldSyncProgram    = true;
            }
        }
        else
        {
            entry.state         = LookupState::Unmapped;
            entry.expires_at_ms = now + kUnmappedCacheTtlMs;
        }

        auto const defIt = deferredFirstChat_.find(botGuidLow);
        if (defIt != deferredFirstChat_.end())
        {
            deferredChat    = std::move(defIt->second);
            hasDeferredChat = true;
            deferredFirstChat_.erase(defIt);
        }
    }

    if (soulId > 0)
    {
        if (shouldSyncProgram)
            if (!Adapter::Instance().Owns("program"))
                RequestProgramCurrent(botGuidLow, soulId, done.job.bot_level);
        if (hasDeferredChat)
            EnqueueDirectedChatJob(deferredChat, soulId);
    }
}

void Bridge::RequestProgramCurrent(std::uint64_t botGuidLow, std::uint32_t soulId, std::uint8_t level)
{
    rapidjson::StringBuffer buf;
    rapidjson::Writer<rapidjson::StringBuffer> w(buf);
    w.StartObject();
    w.Key("soul_id");        w.Uint(soulId);
    w.Key("character_guid"); w.Uint64(botGuidLow);
    w.Key("level");          w.Uint(std::clamp<std::uint8_t>(level, 1, 80));
    w.EndObject();

    HttpJob job;
    job.kind         = JobKind::ProgramCurrent;
    job.path         = "/soul/program/current";
    job.body         = std::string(buf.GetString(), buf.GetSize());
    job.bot_guid_low = botGuidLow;
    job.soul_id      = soulId;
    job.bot_level    = level;
    EnqueueJob(std::move(job));
}

void Bridge::RequestProgramCompile(std::uint64_t botGuidLow, std::uint32_t soulId, std::uint8_t level, char const* trigger)
{
    rapidjson::StringBuffer buf;
    rapidjson::Writer<rapidjson::StringBuffer> w(buf);
    w.StartObject();
    w.Key("soul_id");        w.Uint(soulId);
    w.Key("character_guid"); w.Uint64(botGuidLow);
    w.Key("level");          w.Uint(std::clamp<std::uint8_t>(level, 1, 80));
    if (trigger && *trigger)
    {
        w.Key("trigger");
        w.String(trigger);
    }
    w.EndObject();

    HttpJob job;
    job.kind         = JobKind::ProgramCompile;
    job.path         = "/soul/program";
    job.body         = std::string(buf.GetString(), buf.GetSize());
    job.bot_guid_low = botGuidLow;
    job.soul_id      = soulId;
    job.bot_level    = level;
    EnqueueJob(std::move(job));
}

void Bridge::HandleProgramCompleted(CompletedJob const& done, bool wasCurrentCheck)
{
    if (!done.res.transport_ok || done.res.status_code != 200)
        return;

    rapidjson::Document doc;
    doc.Parse(done.res.body.c_str(), done.res.body.size());
    if (doc.HasParseError() || !doc.IsObject())
        return;

    if (wasCurrentCheck)
    {
        auto statusIt = doc.FindMember("status");
        if (statusIt != doc.MemberEnd() && statusIt->value.IsString() &&
            std::string_view(statusIt->value.GetString()) == "missing")
        {
            RequestProgramCompile(done.job.bot_guid_low, done.job.soul_id, done.job.bot_level, "daily");
            return;
        }
    }

    auto v2It = doc.FindMember("v2_plan");
    if (v2It == doc.MemberEnd() || !v2It->value.IsObject())
        return;

    auto const& v2Obj = v2It->value;
    auto persIt = v2Obj.FindMember("personality");
    if (persIt == v2Obj.MemberEnd() || !persIt->value.IsObject())
        return;

    auto const& p = persIt->value;
    auto getUint = [&](char const* key, unsigned defVal) -> unsigned
    {
        auto it = p.FindMember(key);
        return (it != p.MemberEnd() && it->value.IsUint()) ? it->value.GetUint() : defVal;
    };

    unsigned const skillTier     = std::min(getUint("skill_tier", 1), 3u);
    unsigned const verbosity     = std::min(getUint("verbosity", 0), 4u);
    unsigned const aggression    = std::min(getUint("aggression", 2), 3u);
    unsigned const riskTolerance = std::min(getUint("risk_tolerance", 2), 3u);
    unsigned const politeness    = std::min(getUint("politeness", 1), 2u);
    unsigned const loyalty       = std::min(getUint("loyalty", 1), 2u);
    unsigned const activityPref  = getUint("activity_pref", 27u) & 0x3Fu;
    unsigned const respDelay     = std::min(getUint("response_delay_ms", 300u), 5000u);
    unsigned const respJitter    = std::min(getUint("response_jitter_ms", 100u), 2000u);
    unsigned const mistakeRate   = std::min(getUint("mistake_rate", 2u), 100u);

    CharacterDatabase.PExecute(
        "INSERT INTO playerbot_v2_personality "
        "(character_guid_low, skill_tier, verbosity, aggression, risk_tolerance, "
        " politeness, loyalty, activity_pref, response_delay_ms, response_jitter_ms, mistake_rate) "
        "VALUES ({}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}) "
        "ON DUPLICATE KEY UPDATE "
        "skill_tier=VALUES(skill_tier), verbosity=VALUES(verbosity), aggression=VALUES(aggression), "
        "risk_tolerance=VALUES(risk_tolerance), politeness=VALUES(politeness), loyalty=VALUES(loyalty), "
        "activity_pref=VALUES(activity_pref), response_delay_ms=VALUES(response_delay_ms), "
        "response_jitter_ms=VALUES(response_jitter_ms), mistake_rate=VALUES(mistake_rate)",
        done.job.bot_guid_low, skillTier, verbosity, aggression, riskTolerance,
        politeness, loyalty, activityPref, respDelay, respJitter, mistakeRate);

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (auto stanceIt = v2Obj.FindMember("stance_order"); stanceIt != v2Obj.MemberEnd() && stanceIt->value.IsString())
    {
        std::string_view const stance = stanceIt->value.GetString();
        if (Playerbot::Services::Initialized())
        {
            if (Playerbot::BotAI* ai = Playerbot::Services::Registry().ai(done.job.bot_guid_low))
            {
                if (stance == "passive")
                    ai->close_owner_order_window();
            }
        }
    }
#endif

    std::string expectedNc;
    std::string expectedCo;
    if (auto ncIt = v2Obj.FindMember("expected_non_combat_state"); ncIt != v2Obj.MemberEnd() && ncIt->value.IsString())
        expectedNc = ncIt->value.GetString();
    if (auto coIt = v2Obj.FindMember("expected_combat_state"); coIt != v2Obj.MemberEnd() && coIt->value.IsString())
        expectedCo = coIt->value.GetString();

    if (!expectedNc.empty() && !expectedCo.empty())
    {
        rapidjson::StringBuffer buf;
        rapidjson::Writer<rapidjson::StringBuffer> w(buf);
        w.StartObject();
        w.Key("character_guid"); w.Uint64(done.job.bot_guid_low);
        w.EndObject();

        HttpJob verifyJob;
        verifyJob.kind         = JobKind::StrategyStateVerify;
        verifyJob.path         = "/playerbot/strategy-state";
        verifyJob.body         = std::string(buf.GetString(), buf.GetSize());
        verifyJob.bot_guid_low = done.job.bot_guid_low;
        verifyJob.expected_nc  = expectedNc;
        verifyJob.expected_co  = expectedCo;
        EnqueueJob(std::move(verifyJob));
    }
}

void Bridge::HandleStrategyVerifyCompleted(CompletedJob const& done)
{
    if (!done.res.transport_ok || done.res.status_code != 200)
        return;

    rapidjson::Document doc;
    doc.Parse(done.res.body.c_str(), done.res.body.size());
    if (doc.HasParseError() || !doc.IsObject())
        return;

    std::string actualNc;
    std::string actualCo;
    if (auto it = doc.FindMember("non_combat_state"); it != doc.MemberEnd() && it->value.IsString())
        actualNc = it->value.GetString();
    if (auto it = doc.FindMember("combat_state"); it != doc.MemberEnd() && it->value.IsString())
        actualCo = it->value.GetString();

    if (actualNc == done.job.expected_nc && actualCo == done.job.expected_co)
    {
        TC_LOG_DEBUG("server.worldserver",
                     "[ai-soul-bridge] verified V2 personality state for bot guid={} ({} / {})",
                     done.job.bot_guid_low, actualNc, actualCo);
    }
}

void Bridge::DeliverWhisperNonReentrant(Player* bot, Player* target, std::string const& text)
{
    if (!bot || !target || text.empty())
        return;
    if (!target->IsInWorld() || !target->GetSession() || !target->isAcceptWhispers())
        return;

    // Send WorldPackets::Chat::Chat directly (mirroring Player::Whisper in
    // Player.cpp:23449) without firing sScriptMgr->OnPlayerChat, preventing
    // chat-hook reentrancy.
    WorldPackets::Chat::Chat packet;
    packet.Initialize(CHAT_MSG_WHISPER, LANG_UNIVERSAL, bot, bot, text);
    packet.SenderName = bot->GetName();
    packet.TargetName = bot->GetName();
    target->SendDirectMessage(packet.Write());
}

void Bridge::HandleDirectedChatCompleted(CompletedJob const& done)
{
    ReleaseDirectedPair(done.job.player_guid_low, done.job.bot_guid_low);

    if (!done.res.transport_ok || done.res.status_code != 200)
        return;

    Player* bot = ObjectAccessor::FindConnectedPlayer(ObjectGuid::Create<HighGuid::Player>(done.job.bot_guid_low));
    Player* player = ObjectAccessor::FindConnectedPlayer(ObjectGuid::Create<HighGuid::Player>(done.job.player_guid_low));
    if (!bot || !bot->IsInWorld() || !bot->IsAlive())
        return;

    rapidjson::Document doc;
    doc.Parse(done.res.body.c_str(), done.res.body.size());
    if (doc.HasParseError() || !doc.IsObject())
        return;

    std::string say;
    if (auto it = doc.FindMember("say"); it != doc.MemberEnd() && it->value.IsString())
        say = SanitizeWoWChatLine(it->value.GetString());

    if (!say.empty())
    {
        if (done.job.channel == "whisper")
        {
            if (!player || !player->IsInWorld())
                return;
            DeliverWhisperNonReentrant(bot, player, say);
        }
        else if (done.job.channel == "say")
        {
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
            Playerbot::API(bot).say(say);
#else
            bot->Say(say, LANG_UNIVERSAL);
#endif
        }
    }

    if (player && player->IsInWorld())
    {
        std::string correlationId;
        if (auto cidIt = doc.FindMember("correlation_id"); cidIt != doc.MemberEnd() && cidIt->value.IsString())
            correlationId = cidIt->value.GetString();

        if (auto gaIt = doc.FindMember("group_action"); gaIt != doc.MemberEnd() && gaIt->value.IsObject())
        {
            auto const& ga = gaIt->value;
            std::string cmd;
            if (auto cIt = ga.FindMember("chat_command"); cIt != ga.MemberEnd() && cIt->value.IsString())
                cmd = cIt->value.GetString();
            std::string completion = "guidance";
            if (auto compIt = ga.FindMember("completion"); compIt != ga.MemberEnd() && compIt->value.IsString())
                completion = compIt->value.GetString();
            std::uint32_t timeoutMs = 4000;
            if (auto tIt = ga.FindMember("timeout_ms"); tIt != ga.MemberEnd() && tIt->value.IsUint())
                timeoutMs = tIt->value.GetUint();
            bool followAfterGroup = false;
            if (auto fIt = ga.FindMember("follow_after_group"); fIt != ga.MemberEnd() && fIt->value.IsBool())
                followAfterGroup = fIt->value.GetBool();

            if (!correlationId.empty())
                DispatchGroupAction(bot, player, cmd, completion, correlationId, timeoutMs, followAfterGroup);
        }
    }
}

void Bridge::DispatchGroupAction(Player* bot,
                                 Player* sender,
                                 std::string const& command,
                                 std::string const& completion,
                                 std::string const& correlationId,
                                 std::uint32_t timeoutMs,
                                 bool followAfterGroup)
{
    if (!bot || !sender)
        return;

    if (command.empty())
    {
        char const* outcome = (completion == "status") ? "completed" : "rejected";
        PostGroupEvent(bot->GetGUID().GetCounter(), outcome, completion, "", bot, correlationId);
        return;
    }

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    Playerbot::API api(bot);
    bool acceptedForExecution = false;

    if (command == "invite")
    {
        acceptedForExecution = (api.invite_to_group(sender->GetGUID()) == Playerbot::Result::Ok);
    }
    else if (command == "accept")
    {
        if (bot->GetGroupInvite())
        {
            acceptedForExecution = (api.accept_group_invite() == Playerbot::Result::Ok);
        }
        else if (Group* senderGrp = sender->GetGroup())
        {
            if (senderGrp->IsLeader(sender->GetGUID()) && !senderGrp->IsFull() && !bot->GetGroup())
            {
                acceptedForExecution = senderGrp->AddMember(bot);
                if (acceptedForExecution)
                    senderGrp->BroadcastGroupUpdate();
            }
        }
        else if (!bot->GetGroup())
        {
            Group* newGroup = new Group();
            if (newGroup->Create(sender))
            {
                sGroupMgr->AddGroup(newGroup);
                acceptedForExecution = newGroup->AddMember(bot);
                if (acceptedForExecution)
                    newGroup->BroadcastGroupUpdate();
            }
            else
            {
                delete newGroup;
            }
        }
    }
    else if (command == "lfg_fill")
    {
        std::string report;
        acceptedForExecution = Playerbot::V2::LfgFillNow(sender, Playerbot::Role::Unknown, report);
    }
    else if (command == "follow")
    {
        acceptedForExecution = (api.follow(sender->GetGUID(), 3.0f, 0.0f) == Playerbot::Result::Ok);
        if (acceptedForExecution && Playerbot::Services::Initialized())
        {
            if (Playerbot::BotAI* ai = Playerbot::Services::Registry().ai(bot->GetGUID().GetCounter()))
                ai->set_owner_follow_order(true);
        }
    }
    else if (command == "leave")
    {
        acceptedForExecution = (api.leave_group() == Playerbot::Result::Ok);
    }
    else if (command.rfind("setrole ", 0) == 0)
    {
        std::string const roleStr = command.substr(8);
        Playerbot::Role role = Playerbot::Role::Unknown;
        if (roleStr == "tank")        role = Playerbot::Role::Tank;
        else if (roleStr == "healer") role = Playerbot::Role::Healer;
        else if (roleStr == "dps")    role = Playerbot::Role::Dps;

        if (Playerbot::Services::Initialized())
        {
            if (Playerbot::BotAI* ai = Playerbot::Services::Registry().ai(bot->GetGUID().GetCounter()))
            {
                ai->set_role_override(role);
                std::uint32_t spec = 0;
                if (role == Playerbot::Role::Tank)
                    spec = Playerbot::TankSpecForClass(bot->GetClass());
                else if (role == Playerbot::Role::Healer)
                    spec = Playerbot::HealerSpecForClass(bot->GetClass());
                else if (role == Playerbot::Role::Dps)
                    spec = Playerbot::DpsSpecForClass(bot->GetClass());
                Playerbot::Classic::SetSpecOverride(bot, spec);
                acceptedForExecution = true;
            }
        }
        PostGroupEvent(bot->GetGUID().GetCounter(),
                       acceptedForExecution ? "completed" : "rejected",
                       completion, command, bot, correlationId);
        return;
    }

    if (!acceptedForExecution)
    {
        PostGroupEvent(bot->GetGUID().GetCounter(), "rejected", completion, command, bot, correlationId);
        return;
    }

    std::uint64_t const now = NowMs();
    PendingGroupOutcome pending;
    pending.bot_guid_low       = bot->GetGUID().GetCounter();
    pending.player_guid_low    = sender->GetGUID().GetCounter();
    pending.command            = command;
    pending.completion         = completion;
    pending.correlation_id     = correlationId;
    pending.follow_after_group = followAfterGroup;
    pending.started_at_ms      = now;
    pending.deadline_at_ms     = now + std::clamp<std::uint32_t>(timeoutMs, 500u, 5000u);
    pendingGroupOutcomes_.push_back(std::move(pending));
#else
    (void)timeoutMs;
    (void)followAfterGroup;
    PostGroupEvent(bot->GetGUID().GetCounter(), "rejected", completion, command, bot, correlationId);
#endif
}

void Bridge::PostGroupEvent(std::uint64_t botGuidLow,
                            char const* outcome,
                            std::string const& completion,
                            std::string const& command,
                            Player const* bot,
                            std::string const& correlationId)
{
    if (correlationId.empty())
        return;

    Group const* grp      = bot ? bot->GetGroup() : nullptr;
    std::uint32_t members = grp ? grp->GetMembersCount() : 0;
    bool const inLfg      = grp ? grp->isLFGGroup() : false;
    bool inDungeon        = false;
    if (bot)
        if (Map const* m = bot->GetMap())
            inDungeon = m->IsDungeon() || m->IsRaid();

    if (Adapter::Instance().Owns("group"))
    {
        Adapter::Instance().OnGroupOutcome(botGuidLow, bot, outcome, completion, command, correlationId, members, inLfg, inDungeon);
        return;
    }

    rapidjson::StringBuffer buf;
    rapidjson::Writer<rapidjson::StringBuffer> w(buf);
    w.StartObject();
    w.Key("character_guid"); w.Uint64(botGuidLow);
    w.Key("outcome");        w.String(outcome);
    w.Key("completion");     w.String(completion.c_str(), static_cast<rapidjson::SizeType>(completion.size()));
    w.Key("command");
    if (command.empty())
        w.Null();
    else
        w.String(command.c_str(), static_cast<rapidjson::SizeType>(command.size()));
    w.Key("member_count");   w.Uint(std::min<std::uint32_t>(members, 40));
    w.Key("in_lfg");         w.Bool(inLfg);
    w.Key("in_dungeon");     w.Bool(inDungeon);
    w.Key("correlation_id"); w.String(correlationId.c_str(), static_cast<rapidjson::SizeType>(correlationId.size()));
    w.EndObject();

    HttpJob job;
    job.kind         = JobKind::GroupEvent;
    job.path         = "/playerbot/group-event";
    job.body         = std::string(buf.GetString(), buf.GetSize());
    job.bot_guid_low = botGuidLow;
    EnqueueJob(std::move(job));
}

void Bridge::TickPendingGroupOutcomes(std::uint64_t nowMs)
{
    if (pendingGroupOutcomes_.empty())
        return;

    for (auto it = pendingGroupOutcomes_.begin(); it != pendingGroupOutcomes_.end();)
    {
        Player* bot    = ObjectAccessor::FindConnectedPlayer(ObjectGuid::Create<HighGuid::Player>(it->bot_guid_low));
        Player* sender = ObjectAccessor::FindConnectedPlayer(ObjectGuid::Create<HighGuid::Player>(it->player_guid_low));

        bool satisfied = false;
        if (bot && sender)
        {
            Group const* grp   = bot->GetGroup();
            bool const grouped = grp && grp->IsMember(sender->GetGUID());

            if (it->completion == "grouped")
            {
                satisfied = grouped;
            }
            else if (it->completion == "ungrouped")
            {
                satisfied = (grp == nullptr);
            }
            else if (it->completion == "party_filled")
            {
                Group const* sGrp = sender->GetGroup();
                satisfied = sGrp && sGrp->GetMembersCount() >= 2;
            }
            else if (it->completion == "following")
            {
                MovementGenerator const* mg = bot->GetMotionMaster()->GetCurrentMovementGenerator();
                satisfied = grouped && mg && mg->GetMovementGeneratorType() == FOLLOW_MOTION_TYPE;
            }
            else if (it->completion == "follow_after_group")
            {
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
                if (grouped && !it->follow_issued && grp->IsLeader(sender->GetGUID()))
                {
                    if (Playerbot::API(bot).follow(sender->GetGUID(), 3.0f, 0.0f) == Playerbot::Result::Ok)
                    {
                        if (Playerbot::Services::Initialized())
                            if (Playerbot::BotAI* ai = Playerbot::Services::Registry().ai(it->bot_guid_low))
                                ai->set_owner_follow_order(true);
                        it->follow_issued = true;
                    }
                }
#endif
                MovementGenerator const* mg = bot->GetMotionMaster()->GetCurrentMovementGenerator();
                satisfied = grouped && it->follow_issued && mg && mg->GetMovementGeneratorType() == FOLLOW_MOTION_TYPE;
            }
        }

        if (satisfied)
        {
            PostGroupEvent(it->bot_guid_low, "completed", it->completion, it->command, bot, it->correlation_id);
            it = pendingGroupOutcomes_.erase(it);
        }
        else if (nowMs >= it->deadline_at_ms)
        {
            PostGroupEvent(it->bot_guid_low, "timeout", it->completion, it->command, bot, it->correlation_id);
            it = pendingGroupOutcomes_.erase(it);
        }
        else
        {
            ++it;
        }
    }
}

bool Bridge::DeliverPublicChannelLine(Player* bot, std::string const& channelName, std::string const& text)
{
    if (!bot || !bot->IsInWorld() || !bot->IsAlive() || text.empty())
        return false;

    std::uint32_t channelId = 1; // General
    if (channelName == "trade")
        channelId = 2;
    else if (channelName == "lfg")
    {
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
        std::uint32_t const lfgId = Playerbot::V2::ChannelChat::LfgChannelId();
        if (lfgId != 0)
            channelId = lfgId;
        else
            return false;
#else
        channelId = 26;
#endif
    }

    auto findJoined = [bot](std::uint32_t id) -> Channel*
    {
        for (Channel* c : bot->GetJoinedChannels())
            if (c && c->GetChannelId() == id)
                return c;
        return nullptr;
    };

    Channel* ch = findJoined(channelId);
    if (!ch)
    {
        bot->UpdateLocalChannels(bot->GetZoneId());
        ch = findJoined(channelId);
    }
    if (!ch && channelName == "lfg")
    {
        if (ChatChannelsEntry const* entry = sChatChannelsStore.LookupEntry(channelId))
        {
            if (ChannelMgr* mgr = ChannelMgr::ForTeam(bot->GetTeam()))
            {
                AreaTableEntry const* zone = sAreaTableStore.LookupEntry(bot->GetZoneId());
                Channel* lfg = entry->GetFlags().HasFlag(ChatChannelFlags::ZoneBased)
                    ? (zone ? mgr->GetSystemChannel(channelId, zone) : nullptr)
                    : mgr->GetSystemChannel(channelId);
                if (lfg)
                {
                    lfg->JoinChannel(bot);
                    ch = findJoined(channelId);
                }
            }
        }
    }

    if (!ch)
        return false;

    ch->Say(bot->GetGUID(), text, LANG_UNIVERSAL);
    return true;
}

void Bridge::HandlePublicChatCompleted(CompletedJob const& done)
{
    if (!done.res.transport_ok || done.res.status_code != 200)
        return;

    Player* bot = ObjectAccessor::FindConnectedPlayer(ObjectGuid::Create<HighGuid::Player>(done.job.bot_guid_low));
    if (!bot || !bot->IsInWorld() || !bot->IsAlive())
        return;

    rapidjson::Document doc;
    doc.Parse(done.res.body.c_str(), done.res.body.size());
    if (doc.HasParseError() || !doc.IsObject())
        return;

    std::string say;
    if (auto it = doc.FindMember("say"); it != doc.MemberEnd() && it->value.IsString())
        say = SanitizeWoWChatLine(it->value.GetString());
    std::string deliveryId;
    if (auto it = doc.FindMember("delivery_id"); it != doc.MemberEnd() && it->value.IsString())
        deliveryId = it->value.GetString();

    if (say.empty())
        return;

    if (!DeliverPublicChannelLine(bot, done.job.channel, say))
        return;

    // Only confirm public chat delivery AFTER Channel::Say succeeded in-world.
    if (!deliveryId.empty())
    {
        rapidjson::StringBuffer buf;
        rapidjson::Writer<rapidjson::StringBuffer> w(buf);
        w.StartObject();
        w.Key("delivery_id");
        w.String(deliveryId.c_str(), static_cast<rapidjson::SizeType>(deliveryId.size()));
        w.EndObject();

        HttpJob confirm;
        confirm.kind         = JobKind::PublicChatConfirm;
        confirm.path         = "/playerbot/chat-delivery";
        confirm.body         = std::string(buf.GetString(), buf.GetSize());
        confirm.bot_guid_low = done.job.bot_guid_low;
        EnqueueJob(std::move(confirm));
    }
}

void Bridge::HandleAdmissionCompleted(CompletedJob const& done)
{
    if (done.res.transport_ok && done.res.status_code == 200 && !done.job.admission_fingerprint.empty())
        acknowledgedAdmissionFp_[done.job.bot_guid_low] = done.job.admission_fingerprint;
}

void Bridge::TickPopulationAdmissions(std::uint64_t nowMs)
{
    if (Adapter::Instance().Owns("population") || nowMs < nextAdmissionTickMs_)
        return;
    nextAdmissionTickMs_ = nowMs + static_cast<std::uint64_t>(cfg_.admission_tick_sec) * 1000ULL;

    std::vector<std::pair<std::uint64_t, std::uint32_t>> mappedOnline;
    {
        std::lock_guard<std::mutex> lk(lookupMtx_);
        mappedOnline.reserve(lookupCache_.size());
        for (auto const& [guidLow, entry] : lookupCache_)
        {
            if (entry.state == LookupState::Mapped && entry.soul_id > 0)
                mappedOnline.emplace_back(guidLow, entry.soul_id);
        }
    }
    if (mappedOnline.empty())
        return;

    std::sort(mappedOnline.begin(), mappedOnline.end());

    // Collect online human positions once per tick for cheap 80-yard proximity checks.
    struct HumanPos { std::uint32_t mapId; float x; float y; };
    std::vector<HumanPos> humans;
    {
        std::shared_lock<std::shared_mutex> lock(*HashMapHolder<Player>::GetLock());
        for (auto const& [guid, p] : ObjectAccessor::GetPlayers())
        {
            (void)guid;
            if (IsHumanPlayer(p) && p->IsInWorld())
                humans.push_back({p->GetMapId(), p->GetPositionX(), p->GetPositionY()});
        }
    }
    humansOnline_ = static_cast<std::uint32_t>(humans.size());

    std::size_t const total = mappedOnline.size();
    std::size_t const batch = std::min<std::size_t>(cfg_.admission_batch_size, total);
    for (std::size_t i = 0; i < batch; ++i)
    {
        auto const [botGuidLow, soulId] = mappedOnline[(admissionCursor_ + i) % total];
        Player* bot = ObjectAccessor::FindConnectedPlayer(ObjectGuid::Create<HighGuid::Player>(botGuidLow));
        if (!bot || !bot->IsInWorld())
            continue;

        bool nearHuman = false;
        for (HumanPos const& hp : humans)
        {
            if (hp.mapId != bot->GetMapId())
                continue;
            float const dx = hp.x - bot->GetPositionX();
            float const dy = hp.y - bot->GetPositionY();
            if ((dx * dx + dy * dy) <= (80.0f * 80.0f))
            {
                nearHuman = true;
                break;
            }
        }

        Group const* grp      = bot->GetGroup();
        bool const inCombat   = bot->IsInCombat();
        bool const inGroup    = (grp != nullptr);
        bool const inLfg      = grp ? grp->isLFGGroup() : false;
        bool inInstance       = false;
        if (Map const* m = bot->GetMap())
            inInstance = m->IsDungeon() || m->IsRaid() || m->IsBattlegroundOrArena();

        std::string const fp = std::string(nearHuman ? "1" : "0")
                             + (inCombat ? "1" : "0")
                             + (inGroup ? "1" : "0")
                             + (inLfg ? "1" : "0")
                             + (inInstance ? "1" : "0");

        if (auto const ackIt = acknowledgedAdmissionFp_.find(botGuidLow);
            ackIt != acknowledgedAdmissionFp_.end() && ackIt->second == fp)
        {
            continue;
        }

        rapidjson::StringBuffer buf;
        rapidjson::Writer<rapidjson::StringBuffer> w(buf);
        w.StartObject();
        w.Key("soul_id"); w.Uint(soulId);
        w.Key("signals");
        w.StartObject();
        w.Key("nearHuman");  w.Bool(nearHuman);
        w.Key("inCombat");   w.Bool(inCombat);
        w.Key("inGroup");    w.Bool(inGroup);
        w.Key("inLfg");      w.Bool(inLfg);
        w.Key("inInstance"); w.Bool(inInstance);
        w.EndObject();
        w.EndObject();

        HttpJob job;
        job.kind                  = JobKind::PopulationAdmission;
        job.path                  = "/population/admission";
        job.body                  = std::string(buf.GetString(), buf.GetSize());
        job.bot_guid_low          = botGuidLow;
        job.soul_id               = soulId;
        job.admission_fingerprint = fp;
        EnqueueJob(std::move(job));
    }
    admissionCursor_ = (admissionCursor_ + batch) % total;
}

void Bridge::TickPopulationReconcile(std::uint64_t nowMs)
{
    if (Adapter::Instance().Owns("population") || nowMs < nextReconcileTickMs_)
        return;
    nextReconcileTickMs_ = nowMs + static_cast<std::uint64_t>(cfg_.reconcile_interval_sec) * 1000ULL;

    HttpJob job;
    job.kind = JobKind::PopulationReconcile;
    job.path = "/population/reconcile";
    job.body = "{}";
    EnqueueJob(std::move(job));
}

void Bridge::TickPublicChat(std::uint64_t nowMs)
{
    if (Adapter::Instance().Owns("public_chat") || !cfg_.public_chat_enable || nowMs < nextPublicChatTickMs_)
        return;
    nextPublicChatTickMs_ = nowMs + static_cast<std::uint64_t>(cfg_.public_chat_tick_sec) * 1000ULL;

    if (humansOnline_ == 0 && !cfg_.overnight_simulation)
        return;

    std::vector<std::pair<std::uint64_t, std::uint32_t>> mappedOnline;
    {
        std::lock_guard<std::mutex> lk(lookupMtx_);
        for (auto const& [guidLow, entry] : lookupCache_)
            if (entry.state == LookupState::Mapped && entry.soul_id > 0)
                mappedOnline.emplace_back(guidLow, entry.soul_id);
    }
    if (mappedOnline.empty())
        return;

    std::sort(mappedOnline.begin(), mappedOnline.end());
    auto const [botGuidLow, soulId] = mappedOnline[publicChatCursor_ % mappedOnline.size()];
    publicChatCursor_ = (publicChatCursor_ + 1) % mappedOnline.size();

    Player* bot = ObjectAccessor::FindConnectedPlayer(ObjectGuid::Create<HighGuid::Player>(botGuidLow));
    if (!bot || !bot->IsInWorld() || !bot->IsAlive() || bot->IsInCombat())
        return;

    char const* channel = ((publicChatCursor_ % 3) == 0) ? "lfg" : "general";

    rapidjson::StringBuffer buf;
    rapidjson::Writer<rapidjson::StringBuffer> w(buf);
    w.StartObject();
    w.Key("soul_id");              w.Uint(soulId);
    w.Key("character_guid");       w.Uint64(botGuidLow);
    w.Key("char_name");            w.String(bot->GetName().c_str(), static_cast<rapidjson::SizeType>(bot->GetName().size()));
    w.Key("char_race");            w.Uint(bot->GetRace());
    w.Key("char_class");           w.Uint(bot->GetClass());
    w.Key("char_level");           w.Uint(bot->GetLevel());
    w.Key("channel");              w.String(channel);
    w.Key("zone_id");              w.Uint(bot->GetZoneId());
    w.Key("humans_online");        w.Uint(humansOnline_);
    w.Key("overnight_simulation"); w.Bool(cfg_.overnight_simulation);
    w.EndObject();

    HttpJob job;
    job.kind         = JobKind::PublicChat;
    job.path         = "/playerbot/chat";
    job.body         = std::string(buf.GetString(), buf.GetSize());
    job.bot_guid_low = botGuidLow;
    job.soul_id      = soulId;
    job.channel      = channel;
    EnqueueJob(std::move(job));
}

} // namespace AiSoul
