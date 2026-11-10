// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulBridge - Asynchronous HTTP bridge connecting WoW Forever (PlayerbotV2)
// to the AI MMO Sidecar (Soul memory, persona dialogue, natural-language group
// actions, SoulBehaviorProgram personality compilation, and living population).
//
// Threading invariants:
//   1. PlayerScript chat/combat hooks run on MAP THREADS (ScriptMgr.h:789).
//      Map-thread entry points capture pure scalar snapshots only and enqueue
//      jobs onto the mutex-guarded HTTP worker thread; they never block on I/O
//      or mutate cross-map world state.
//   2. One background HTTP worker thread executes Boost.Beast HTTP requests
//      with a hard per-call timeout and pushes CompletedJob structs back.
//   3. WorldScript::OnBeforeMapsUpdate runs on the WORLD THREAD while maps are
//      quiescent, draining CompletedJob items, re-resolving live Player* via
//      ObjectAccessor::FindConnectedPlayer, delivering non-reentrant whispers /
//      channel lines, applying PlayerbotV2 group/stance actions, and ticking
//      bounded population telemetry.

#pragma once

#include "AiSoulHttpClient.h"
#include "Define.h"

#include <atomic>
#include <condition_variable>
#include <deque>
#include <mutex>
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
    bool          enabled               = true;
    SidecarEndpoint endpoint{};
    std::uint32_t max_queue             = 64;
    float         say_listen_range      = 25.0f;
    std::uint32_t observe_cooldown_sec  = 10;
    std::uint32_t admission_tick_sec    = 10;
    std::uint32_t admission_batch_size  = 4;
    std::uint32_t reconcile_interval_sec= 60;
    bool          public_chat_enable    = false;
    std::uint32_t public_chat_tick_sec  = 45;
    bool          overnight_simulation  = false;
    bool          announce_dings        = false;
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

struct DirectedChatSnapshot
{
    std::uint64_t player_guid_low = 0;
    std::string   player_name;
    std::uint64_t bot_guid_low    = 0;
    std::string   bot_name;
    std::uint8_t  bot_race        = 1;
    std::uint8_t  bot_class       = 1;
    std::uint8_t  bot_level       = 1;
    std::uint32_t zone_id         = 0;
    std::string   channel;        // "whisper" or "say"
    std::string   message;
    GroupContextSnapshot group_ctx{};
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

    // Engine effectors shared with the unified adapter (world thread).
    static GroupContextSnapshot SnapshotGroupContext(Player const* sender, Player const* bot);
    static void DeliverWhisperNonReentrant(Player* bot, Player* target, std::string const& text);
    static bool DeliverPublicChannelLine(Player* bot, std::string const& channelName, std::string const& text);
    void DispatchGroupAction(Player* bot,
                             Player* sender,
                             std::string const& command,
                             std::string const& completion,
                             std::string const& correlationId,
                             std::uint32_t timeoutMs,
                             bool followAfterGroup);

    // PlayerScript hooks (map threads or world thread depending on hook)
    void OnPlayerLogin(Player* player);
    void OnPlayerLogout(Player* player);
    void OnWhisperSent(Player* sender, Player* receiver, std::string const& msg);
    void OnSaySent(Player* sender, std::string const& msg);
    void OnCreatureKill(Player* killer, Creature* killed);
    void OnPlayerKilledByCreature(Creature* killer, Player* killed);
    void OnLevelChanged(Player* player, std::uint8_t oldLevel);

private:
    Bridge() = default;
    ~Bridge();
    Bridge(Bridge const&) = delete;
    Bridge& operator=(Bridge const&) = delete;

    enum class JobKind : std::uint8_t
    {
        Lookup,
        DirectedChat,
        PublicChat,
        PublicChatConfirm,
        ProgramCurrent,
        ProgramCompile,
        StrategyStateVerify,
        GroupEvent,
        PopulationAdmission,
        PopulationReconcile,
        SoulObserve,
        WorldPlayerCount,
    };

    struct HttpJob
    {
        JobKind       kind            = JobKind::Lookup;
        std::string   method          = "POST";
        std::string   path;
        std::string   body;
        std::uint64_t bot_guid_low    = 0;
        std::uint64_t player_guid_low = 0;
        std::uint32_t soul_id         = 0;
        std::uint32_t zone_id         = 0;
        std::uint8_t  bot_level       = 1;
        std::string   bot_zone_name;
        std::string   channel;
        std::string   correlation_id;
        std::string   expected_nc;
        std::string   expected_co;
        std::string   admission_fingerprint;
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
        LookupState   state          = LookupState::Pending;
        std::uint32_t soul_id        = 0;
        std::string   canonical_name;
        std::uint64_t expires_at_ms  = 0;
        bool          program_synced = false;
    };

    struct PendingGroupOutcome
    {
        std::uint64_t bot_guid_low       = 0;
        std::uint64_t player_guid_low    = 0;
        std::string   command;
        std::string   completion;
        std::string   correlation_id;
        bool          follow_after_group = false;
        bool          follow_issued      = false;
        std::uint64_t started_at_ms      = 0;
        std::uint64_t deadline_at_ms     = 0;
    };

    void LoadConfig();
    void WorkerLoop();
    bool EnqueueJob(HttpJob&& job);

    // Map/world-safe helpers
    static bool IsCommandLikeMessage(std::string const& msg);
    void QueueLookupIfNeeded(std::uint64_t botGuidLow, std::uint8_t botLevel, std::uint32_t zoneId);
    void EnqueueDirectedChatJob(DirectedChatSnapshot const& snap, std::uint32_t soulId);
    void ReleaseDirectedPair(std::uint64_t playerGuidLow, std::uint64_t botGuidLow);
    void RecordObservation(Player* player, char const* eventKind, std::string const& observation);

    // World-thread completion handlers
    void HandleCompleted(CompletedJob&& done);
    void HandleLookupCompleted(CompletedJob const& done);
    void HandleDirectedChatCompleted(CompletedJob const& done);
    void HandlePublicChatCompleted(CompletedJob const& done);
    void HandleProgramCompleted(CompletedJob const& done, bool wasCurrentCheck);
    void HandleStrategyVerifyCompleted(CompletedJob const& done);
    void HandleAdmissionCompleted(CompletedJob const& done);

    // World-thread game effectors
    void RequestProgramCurrent(std::uint64_t botGuidLow, std::uint32_t soulId, std::uint8_t level);
    void RequestProgramCompile(std::uint64_t botGuidLow, std::uint32_t soulId, std::uint8_t level, char const* trigger);
    void PostGroupEvent(std::uint64_t botGuidLow,
                        char const* outcome,
                        std::string const& completion,
                        std::string const& command,
                        Player const* bot,
                        std::string const& correlationId);

    // World-thread periodic ticks
    void TickPendingGroupOutcomes(std::uint64_t nowMs);
    void TickPopulationAdmissions(std::uint64_t nowMs);
    void TickPopulationReconcile(std::uint64_t nowMs);
    void TickPublicChat(std::uint64_t nowMs);

    BridgeConfig      cfg_{};
    std::atomic<bool> initialized_{false};
    std::atomic<bool> stopping_{false};

    // Worker thread & queues
    mutable std::mutex              queueMtx_;
    std::condition_variable         queueCv_;
    std::deque<HttpJob>             workerQueue_;
    HttpClient                      workerClient_;
    std::thread                     workerThread_;

    mutable std::mutex              completedMtx_;
    std::deque<CompletedJob>        completedQueue_;

    // Shared lookup + per-pair serialization state (map + world threads)
    mutable std::mutex                                         lookupMtx_;
    std::unordered_map<std::uint64_t, LookupEntry>             lookupCache_;
    std::unordered_map<std::uint64_t, DirectedChatSnapshot>    deferredFirstChat_;

    mutable std::mutex                                         pairMtx_;
    std::unordered_set<std::uint64_t>                          inFlightDirectedPairs_;

    mutable std::mutex                                         observeMtx_;
    std::unordered_map<std::uint64_t, std::uint64_t>           lastObserveMsByPlayer_;

    // World-thread-only runtime state
    std::vector<PendingGroupOutcome>                           pendingGroupOutcomes_;
    std::unordered_map<std::uint64_t, std::string>             acknowledgedAdmissionFp_;
    std::unordered_map<std::uint64_t, std::uint8_t>            botDeathCounts_;
    std::size_t                                                admissionCursor_      = 0;
    std::size_t                                                publicChatCursor_     = 0;
    std::uint64_t                                              nextAdmissionTickMs_  = 0;
    std::uint64_t                                              nextReconcileTickMs_  = 0;
    std::uint64_t                                              nextPublicChatTickMs_ = 0;
    std::uint32_t                                              humansOnline_         = 0;
};

} // namespace AiSoul
