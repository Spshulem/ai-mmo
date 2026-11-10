// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulBridge - WoW Forever engine glue for the AI MMO sidecar. Soul decisions
// arrive through the unified soul adapter (AiSoulAdapter); this class keeps the
// engine reflexes the adapter relies on:
//   - which bots are soul-mapped, so PlayerbotV2's canned chat stays quiet for
//     them (a synchronous check on the chat path);
//   - whisper and channel delivery that does not re-enter chat hooks;
//   - party commands: PlayerbotV2 dispatch plus completion polling, reported back
//     as adapter group.outcome events.
//
// Threading: lookups run on one background HTTP worker; results and all game
// effects are applied on the world thread in OnWorldUpdate.

#pragma once

#include "AiSoulChatCore.h"
#include "AiSoulHttpClient.h"
#include "Define.h"

#include <atomic>
#include <condition_variable>
#include <deque>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <vector>

class Channel;
class Creature;
class Group;
class Player;

namespace AiSoul
{

struct BridgeConfig
{
    bool            enabled   = true;
    SidecarEndpoint endpoint{};
    std::uint32_t   max_queue = 64;
};

struct GroupContextSnapshot
{
    bool          grouped            = false;
    bool          bot_in_other_group = false;
    bool          sender_is_leader   = false;
    bool          allow_all_proven   = false;
    bool          in_lfg             = false;
    bool          in_dungeon         = false;
    std::uint32_t member_count       = 0;
};

// bot.group (docs/ADAPTER_PROTOCOL_V2.md "Chat families", playerbot_group.lua dispatch).
struct GroupActionRequest
{
    Player*       bot    = nullptr;
    Player*       sender = nullptr;
    std::string   command;         // "" = report only (guidance)
    std::string   completion;
    std::string   correlation_id;
    std::string   decision_id;     // soul_decision_id ("" = none)
    std::optional<std::string> snapshot;  // chat_authority(peer = sender) fence
    std::uint32_t timeout_ms = 5000;
};

struct GroupActionStatus
{
    std::string status;  // dispatched | guidance | busy | rejected | failed
    std::string reason;
};

class Bridge
{
public:
    static Bridge& Instance();

    // Lifecycle (world thread)
    void Init();
    void OnWorldUpdate(std::uint32_t diffMs);
    void Shutdown();

    // Thread-safe query used by PlayerbotV2 chat suppression hook (map/world thread)
    bool IsSoulBot(std::uint64_t botGuidLow) const;

    // Bot login starts the soul lookup (map thread).
    void OnPlayerLogin(Player* player);

    // Engine effectors shared with the unified adapter (world thread).
    static GroupContextSnapshot SnapshotGroupContext(Player const* sender, Player const* bot);
    // Whisper packet to `target` only, no chat hooks; false when `target` is offline, does not accept
    // whispers or ignores `bot` (mod-ale-whisper-eligibility).
    static bool DeliverWhisperNonReentrant(Player* bot, Player* target, std::string const& text);
    static bool DeliverPublicChannelLine(Player* bot, std::string const& channelName, std::string const& text);
    GroupActionStatus DispatchGroupAction(GroupActionRequest const& request);

private:
    Bridge() = default;
    ~Bridge();
    Bridge(Bridge const&) = delete;
    Bridge& operator=(Bridge const&) = delete;

    struct HttpJob
    {
        std::string   method       = "POST";
        std::string   path;
        std::string   body;
        std::uint64_t bot_guid_low = 0;
    };

    struct CompletedJob
    {
        HttpJob    job;
        HttpResult res;
    };

    enum class LookupState : std::uint8_t
    {
        Pending,
        Mapped,
        Unmapped,
    };

    struct LookupEntry
    {
        LookupState   state         = LookupState::Pending;
        std::uint64_t expires_at_ms = 0;
    };

    void LoadConfig();
    void WorkerLoop();
    bool EnqueueJob(HttpJob&& job);
    void QueueLookupIfNeeded(std::uint64_t botGuidLow);
    void HandleLookupCompleted(CompletedJob const& done);
    void PostGroupEvent(std::uint64_t botGuidLow, Player const* bot, char const* outcome, std::string const& completion,
                        std::string const& command, std::string const& correlationId, std::string const& decisionId,
                        GroupContextSnapshot const& observed);
    // The PlayerbotV2 command behind a bot.group chat_command (world thread).
    static bool RunGroupCommand(Player* bot, Player* sender, std::string const& command);
    // follow_after_group's follow: 3.3.5 send_command(sender, bot, "follow"), which carries no permit.
    bool IssueFollowWithoutPermit(Player* bot, Player* sender);
    void TickPendingGroupOutcomes();

    BridgeConfig      cfg_{};
    std::atomic<bool> initialized_{false};
    std::atomic<bool> stopping_{false};

    // Worker thread & queues
    mutable std::mutex      queueMtx_;
    std::condition_variable queueCv_;
    std::deque<HttpJob>     workerQueue_;
    HttpClient              workerClient_;
    std::thread             workerThread_;

    mutable std::mutex       completedMtx_;
    std::deque<CompletedJob> completedQueue_;

    // Soul-bot lookups (map + world threads)
    mutable std::mutex                             lookupMtx_;
    std::unordered_map<std::uint64_t, LookupEntry> lookupCache_;

    // World-thread-only runtime state
    std::vector<ChatCore::PendingGroup> pendingGroupOutcomes_;
};

} // namespace AiSoul
