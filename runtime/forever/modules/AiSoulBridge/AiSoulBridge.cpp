// SPDX-License-Identifier: GPL-2.0-or-later

#include "AiSoulBridge.h"
#include "AiSoulAdapter.h"
#include "AiSoulChat.h"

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
#include "ObjectAccessor.h"
#include "Player.h"
#include "SocialMgr.h"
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
    Chat::Init(Adapter::Instance().Protocol());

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
    Chat::Shutdown();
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

    // playerbot_group.lua snapshot: the shared group when grouped, else the bot's, else the sender's.
    Group const* botGroup    = bot->GetGroup();
    Group const* senderGroup = sender->GetGroup();
    ctx.grouped            = botGroup && botGroup->IsMember(sender->GetGUID());
    ctx.bot_in_other_group = botGroup && !ctx.grouped;
    Group const* active    = botGroup ? botGroup : senderGroup;
    ctx.sender_is_leader   = ctx.grouped && botGroup->IsLeader(sender->GetGUID());
    if (active)
        for (GroupReference const& ref : active->GetMembers())  // the members online (ALE Group:GetMembers)
            if (ref.GetSource())
                ++ctx.member_count;
    ctx.in_lfg             = active ? active->isLFGGroup() : false;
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
    TickPendingGroupOutcomes();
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

bool Bridge::DeliverWhisperNonReentrant(Player* bot, Player* target, std::string const& text)
{
    if (!bot || !target || text.empty())
        return false;
    if (!target->IsInWorld() || !target->GetSession() || !target->isAcceptWhispers())
        return false;
    PlayerSocial* social = target->GetSocial();
    if (social && social->HasIgnore(bot->GetGUID(), bot->GetSession() ? bot->GetSession()->GetAccountGUID() : ObjectGuid::Empty))
        return false;

    // Send WorldPackets::Chat::Chat directly (mirroring Player::Whisper in
    // Player.cpp:23449) without firing sScriptMgr->OnPlayerChat, preventing
    // chat-hook reentrancy.
    WorldPackets::Chat::Chat packet;
    packet.Initialize(CHAT_MSG_WHISPER, LANG_UNIVERSAL, bot, bot, text);
    packet.SenderName = bot->GetName();
    packet.TargetName = bot->GetName();
    target->SendDirectMessage(packet.Write());
    return true;
}

namespace
{

bool KnownGroupCommand(std::string const& command)
{
    return command == "invite" || command == "accept" || command == "lfg_fill" || command == "follow" ||
           command == "leave" || command == "setrole tank" || command == "setrole healer" || command == "setrole dps" ||
           command == "setrole clear";
}

std::optional<double> SenderDistance(Player const* sender, Player const* bot)
{
    if (!sender || !bot || !sender->IsInMap(bot))
        return std::nullopt;
    return static_cast<double>(sender->GetDistance(bot));
}

} // namespace

bool Bridge::RunGroupCommand(Player* bot, Player* sender, std::string const& command)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    Playerbot::API api(bot);
    if (command == "invite")
        return api.invite_to_group(sender->GetGUID()) == Playerbot::Result::Ok;
    if (command == "accept")
    {
        if (bot->GetGroupInvite())
            return api.accept_group_invite() == Playerbot::Result::Ok;
        if (Group* senderGrp = sender->GetGroup())
        {
            if (!senderGrp->IsLeader(sender->GetGUID()) || senderGrp->IsFull() || bot->GetGroup())
                return false;
            bool const added = senderGrp->AddMember(bot);
            if (added)
                senderGrp->BroadcastGroupUpdate();
            return added;
        }
        if (bot->GetGroup())
            return false;
        Group* newGroup = new Group();
        if (!newGroup->Create(sender))
        {
            delete newGroup;
            return false;
        }
        sGroupMgr->AddGroup(newGroup);
        bool const added = newGroup->AddMember(bot);
        if (added)
            newGroup->BroadcastGroupUpdate();
        return added;
    }
    if (command == "lfg_fill")
    {
        std::string report;
        return Playerbot::V2::LfgFillNow(sender, Playerbot::Role::Unknown, report);
    }
    if (command == "follow")
    {
        if (api.follow(sender->GetGUID(), 3.0f, 0.0f) != Playerbot::Result::Ok)
            return false;
        if (Playerbot::Services::Initialized())
            if (Playerbot::BotAI* ai = Playerbot::Services::Registry().ai(bot->GetGUID().GetCounter()))
                ai->set_owner_follow_order(true);
        return true;
    }
    if (command == "leave")
        return api.leave_group() == Playerbot::Result::Ok;
    if (command.rfind("setrole ", 0) == 0)
    {
        std::string const roleStr = command.substr(8);
        Playerbot::Role role = Playerbot::Role::Unknown;
        if (roleStr == "tank")        role = Playerbot::Role::Tank;
        else if (roleStr == "healer") role = Playerbot::Role::Healer;
        else if (roleStr == "dps")    role = Playerbot::Role::Dps;
        if (!Playerbot::Services::Initialized())
            return false;
        Playerbot::BotAI* ai = Playerbot::Services::Registry().ai(bot->GetGUID().GetCounter());
        if (!ai)
            return false;
        ai->set_role_override(role);
        std::uint32_t spec = 0;
        if (role == Playerbot::Role::Tank)
            spec = Playerbot::TankSpecForClass(bot->GetClass());
        else if (role == Playerbot::Role::Healer)
            spec = Playerbot::HealerSpecForClass(bot->GetClass());
        else if (role == Playerbot::Role::Dps)
            spec = Playerbot::DpsSpecForClass(bot->GetClass());
        Playerbot::Classic::SetSpecOverride(bot, spec);
        return true;
    }
    return false;
#else
    (void)bot;
    (void)sender;
    (void)command;
    return false;
#endif
}

bool Bridge::IssueFollowWithoutPermit(Player* bot, Player* sender)
{
    // send_command(sender, bot, "follow") carries no soul decision id: an enrolled bot refuses it
    // (soul_native_permit_rejected), any other mapped soul bot follows.
    if (Chat::Enrolled(bot->GetGUID().GetCounter()) || !IsSoulBot(bot->GetGUID().GetCounter()))
        return false;
    return RunGroupCommand(bot, sender, "follow");
}

GroupActionStatus Bridge::DispatchGroupAction(GroupActionRequest const& req)
{
    Player* bot    = req.bot;
    Player* sender = req.sender;
    if (!bot || !sender || !bot->IsInWorld() || !sender->IsInWorld())
        return { "rejected", "target_unavailable" };

    std::uint64_t const botGuid    = bot->GetGUID().GetCounter();
    std::uint64_t const senderGuid = sender->GetGUID().GetCounter();
    auto record = [&](char const* outcome) {
        PostGroupEvent(botGuid, bot, outcome, req.completion, req.command, req.correlation_id, req.decision_id,
                       SnapshotGroupContext(sender, bot));
    };

    // Only a real player may direct a verified mapped soul bot.
    if (IsBotPlayer(sender) || !IsSoulBot(botGuid))
    {
        if (!IsSoulBot(botGuid))
            QueueLookupIfNeeded(botGuid);
        record("rejected");
        return { "rejected", "unverified_bot" };
    }
    if (!req.command.empty() && !KnownGroupCommand(req.command))
    {
        record("rejected");
        return { "rejected", "command_not_allowed" };
    }
    if (req.command.empty())
    {
        GroupContextSnapshot const ctx = SnapshotGroupContext(sender, bot);
        PostGroupEvent(botGuid, bot, ChatCore::GuidanceOutcome(req.completion, ctx.grouped), req.completion, req.command,
                       req.correlation_id, req.decision_id, ctx);
        return { "guidance", {} };
    }
    for (ChatCore::PendingGroup const& p : pendingGroupOutcomes_)
        if (p.sender == senderGuid && p.bot == botGuid)
        {
            record("rejected");
            return { "busy", "pending" };
        }

    bool ran = false;
    char const* refusal = "native_command_refused";
    if (Chat::Enrolled(botGuid))
    {
        // IssueSoulGroupCommand: a fresh decision, another live, alive, same-team player, neither in
        // combat, the approved chat_authority snapshot unchanged; HandleSoulChatCommand's security
        // (follow needs ALLOW_ALL, invite/accept/leave are unsecured).
        GroupContextSnapshot const ctx = SnapshotGroupContext(sender, bot);
        bool const nativeOk = sender != bot && sender->IsAlive() && bot->IsAlive() &&
                              sender->GetTeamId() == bot->GetTeamId() && !sender->IsInCombat() && !bot->IsInCombat() &&
                              (!req.snapshot || *req.snapshot == Chat::AuthoritySnapshot(sender, bot));
        bool const securityOk = req.command != "follow" || ctx.allow_all_proven;
        bool commandRan = false;
        std::shared_ptr<ChatCore::Ledger> const ledger = Chat::LedgerOf(bot);
        bool const permitted = ledger && ChatCore::RunPermitted(*ledger, req.decision_id, static_cast<std::uint32_t>(senderGuid),
            req.command, Chat::LedgerGeneration(sender), nativeOk, securityOk,
            [&] { commandRan = true; return RunGroupCommand(bot, sender, req.command); });
        ran = permitted;
        if (!commandRan)
            refusal = "soul_native_permit_rejected";
        TC_LOG_INFO("server.worldserver", "[ai-soul-bridge] soul group command bot={} sender={} command='{}' decision={} -> {}",
                    botGuid, senderGuid, req.command, req.decision_id, permitted ? "dispatched" : refusal);
    }
    else
        ran = RunGroupCommand(bot, sender, req.command);

    if (!ran)
    {
        record("rejected");
        DeliverWhisperNonReentrant(bot, sender, ChatCore::RejectedLine());
        return { "failed", refusal };
    }
    if (req.command.rfind("setrole ", 0) == 0)
    {
        // A role override takes effect at once; there is no group state to wait for.
        record("completed");
        return { "dispatched", {} };
    }

    ChatCore::PendingGroup pending = ChatCore::BeginPoll(senderGuid, botGuid, req.command, req.completion, req.timeout_ms,
                                                         SenderDistance(sender, bot), ChatCore::SteadyNowMs());
    pending.correlation_id = req.correlation_id;
    pending.decision_id    = req.decision_id;
    pendingGroupOutcomes_.push_back(std::move(pending));
    return { "dispatched", {} };
}

void Bridge::PostGroupEvent(std::uint64_t botGuidLow, Player const* bot, char const* outcome, std::string const& completion,
                            std::string const& command, std::string const& correlationId, std::string const& decisionId,
                            GroupContextSnapshot const& observed)
{
    if (correlationId.empty())
        return;
    Adapter::Instance().OnGroupOutcome(botGuidLow, bot, outcome, completion, command, correlationId, decisionId,
                                       observed.member_count, observed.in_lfg, observed.in_dungeon);
}

// begin_poll: every 250 ms until the observed completion or the last poll (clamp(timeout, 500, 5000)).
void Bridge::TickPendingGroupOutcomes()
{
    if (pendingGroupOutcomes_.empty())
        return;

    std::uint64_t const now = ChatCore::SteadyNowMs();
    for (auto it = pendingGroupOutcomes_.begin(); it != pendingGroupOutcomes_.end();)
    {
        if (now < it->next_poll_ms)
        {
            ++it;
            continue;
        }
        Player* bot    = ObjectAccessor::FindConnectedPlayer(ObjectGuid::Create<HighGuid::Player>(it->bot));
        Player* sender = ObjectAccessor::FindConnectedPlayer(ObjectGuid::Create<HighGuid::Player>(it->sender));
        if (!bot || !sender || !bot->IsInWorld() || !sender->IsInWorld())
        {
            // The poll lives with both bodies (3.3.5: the bot's timer, re-resolving the sender); no outcome.
            it = pendingGroupOutcomes_.erase(it);
            continue;
        }

        GroupContextSnapshot ctx = SnapshotGroupContext(sender, bot);
        ChatCore::GroupFacts facts{ ctx.grouped, ctx.bot_in_other_group, ctx.sender_is_leader, ctx.allow_all_proven,
                                    ctx.in_lfg, ctx.in_dungeon, ctx.member_count };
        ChatCore::CompletionTick const tick = ChatCore::ObserveCompletion(*it, facts, SenderDistance(sender, bot));
        if (tick.issue_follow)
        {
            bool const ok = IssueFollowWithoutPermit(bot, sender);
            ChatCore::FollowIssued(*it, ok, SenderDistance(sender, bot));
        }

        if (tick.complete)
        {
            PostGroupEvent(it->bot, bot, "completed", it->completion, it->command, it->correlation_id, it->decision_id, ctx);
            DeliverWhisperNonReentrant(bot, sender, ChatCore::CompleteLine(ctx.member_count, ctx.in_lfg, ctx.in_dungeon));
            TC_LOG_INFO("server.worldserver", "[ai-soul-bridge] group command bot={} command='{}' status=complete", it->bot, it->command);
            it = pendingGroupOutcomes_.erase(it);
        }
        else if (it->polls_left <= 1)
        {
            PostGroupEvent(it->bot, bot, "timeout", it->completion, it->command, it->correlation_id, it->decision_id, ctx);
            DeliverWhisperNonReentrant(bot, sender, ChatCore::TimeoutLine(ctx.member_count, ctx.in_lfg, ctx.in_dungeon));
            TC_LOG_INFO("server.worldserver", "[ai-soul-bridge] group command bot={} command='{}' status=timeout", it->bot, it->command);
            it = pendingGroupOutcomes_.erase(it);
        }
        else
        {
            --it->polls_left;
            it->next_poll_ms += ChatCore::kPollMs;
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
