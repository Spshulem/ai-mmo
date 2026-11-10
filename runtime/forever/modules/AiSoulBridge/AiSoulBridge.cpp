// SPDX-License-Identifier: GPL-2.0-or-later

#include "AiSoulBridge.h"
#include "AiSoulAdapter.h"

#include "Channel.h"
#include "ChannelMgr.h"
#include "ChatPackets.h"
#include "Config.h"
#include "DB2Stores.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "GameTime.h"
#include "Group.h"
#include "GroupMgr.h"
#include "Log.h"
#include "Map.h"
#include "MotionMaster.h"
#include "MovementGenerator.h"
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

bool IsBotPlayer(Player const* p)
{
    return p && p->GetSession() && p->GetSession()->IsBot();
}

std::string EnvOrEmpty(char const* name)
{
    char const* v = std::getenv(name);
    return v ? std::string(v) : std::string{};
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

    TC_LOG_INFO("server.worldserver", "[ai-soul-bridge] initialized sidecar=http://{}:{} max_queue={}",
                cfg_.endpoint.host, cfg_.endpoint.port, cfg_.max_queue);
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
    std::lock_guard<std::mutex> lk(completedMtx_);
    completedQueue_.clear();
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

void Bridge::QueueLookupIfNeeded(std::uint64_t botGuidLow)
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

    HttpJob job;
    job.path         = "/playerbot/lookup";
    job.body         = "{\"character_guid\":" + std::to_string(botGuidLow) + "}";
    job.bot_guid_low = botGuidLow;
    if (!EnqueueJob(std::move(job)))
    {
        std::lock_guard<std::mutex> lk(lookupMtx_);
        lookupCache_.erase(botGuidLow);
    }
}

void Bridge::OnPlayerLogin(Player* player)
{
    if (!initialized_.load(std::memory_order_acquire) || !IsBotPlayer(player))
        return;
    QueueLookupIfNeeded(player->GetGUID().GetCounter());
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
    for (CompletedJob const& done : batch)
        HandleLookupCompleted(done);

    std::uint64_t const now = NowMs();
    Adapter::Instance().OnWorldUpdate(now);
    TickPendingGroupOutcomes(now);
}

void Bridge::HandleLookupCompleted(CompletedJob const& done)
{
    std::uint32_t soulId = 0;
    if (done.res.transport_ok && done.res.status_code == 200)
    {
        rapidjson::Document doc;
        doc.Parse(done.res.body.c_str(), done.res.body.size());
        if (!doc.HasParseError() && doc.IsObject())
            if (auto it = doc.FindMember("soul_id"); it != doc.MemberEnd() && it->value.IsUint())
                soulId = it->value.GetUint();
    }

    std::lock_guard<std::mutex> lk(lookupMtx_);
    LookupEntry& entry  = lookupCache_[done.job.bot_guid_low];
    entry.state         = soulId > 0 ? LookupState::Mapped : LookupState::Unmapped;
    entry.expires_at_ms = NowMs() + (soulId > 0 ? kMappedCacheTtlMs : kUnmappedCacheTtlMs);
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

    Adapter::Instance().OnGroupOutcome(botGuidLow, bot, outcome, completion, command, correlationId, members, inLfg, inDungeon);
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

} // namespace AiSoul
