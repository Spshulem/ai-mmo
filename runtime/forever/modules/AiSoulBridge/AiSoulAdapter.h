// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulAdapter - WoW Forever side of the unified soul adapter protocol v1
// (docs/UNIFIED_SOUL_ADAPTER.md) and v2 (docs/ADAPTER_PROTOCOL_V2.md). The 3.3.5
// Lua adapter implements the same contract, so soul decisions live once, in the
// sidecar. Families register v2 readers and lease adapters on Protocol()
// (see AiSoulLeases.h) during startup.
//
// Threading:
//   - Event hooks run on map threads. They serialize scalar snapshots to JSON
//     immediately and push the string into a mutex-guarded outbox.
//   - One dedicated HTTP worker thread posts event batches and polls for
//     actions, so a slow model call elsewhere never delays action delivery.
//   - OnWorldUpdate runs on the world thread while maps are quiescent: it
//     executes actions, schedules delayed ones, snapshots the world, and starts
//     the next flush/poll.

#pragma once

#include "AiSoulHttpClient.h"
#include "AiSoulLeases.h"
#include "Define.h"
#include "ObjectGuid.h"

#include <atomic>
#include <condition_variable>
#include <deque>
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <vector>

class Creature;
class Group;
class Player;
class Unit;

namespace AiSoul
{

class Adapter
{
public:
    static Adapter& Instance();

    // Lifecycle (world thread)
    void Init(SidecarEndpoint const& endpoint);
    void OnWorldUpdate(std::uint64_t nowMs);
    void Shutdown();

    bool Enabled() const { return enabled_.load(std::memory_order_acquire); }

    // Protocol v2 registries (world thread). Register readers/lease adapters here.
    SoulProtocol& Protocol() { return protocol_; }

    // Family extensions (world thread): v2 actions outside the v1 executor, and
    // periodic engine reflexes (pollers, samplers) run from OnWorldUpdate.
    struct ActionOutcome
    {
        std::string error;      // "" = ok
        std::string data_json;  // action.result data object ("" = none)
    };
    using ActionHandler = std::function<ActionOutcome(std::string const& actionJson)>;
    void RegisterAction(std::string kind, ActionHandler handler);
    void RegisterTick(std::function<void(std::uint64_t epochMs)> tick);
    // Queue one event JSON object (any thread).
    void EmitEvent(std::string eventJson) { Emit(std::move(eventJson)); }
    // In adapter.config.cohort_guids (any thread).
    bool InCohort(std::uint64_t guidLow) const;
    std::vector<std::uint64_t> CohortGuids() const;
    // A v2 PlayerRef object for `p` (map thread of `p`).
    static std::string PlayerRefJson(Player const* p);
    std::string const& BootId() const { return bootId_; }
    // Per-character login epoch in this boot (any thread).
    std::uint32_t GenerationOf(std::uint64_t guidLow);
    // PlayerbotV2 BotAI instance serial; 0 when no bot AI drives the body.
    static std::uint64_t NativeGenerationOf(Player const* player);
    static std::uint64_t EpochMs();
    Player* FindPlayer(std::uint64_t guidLow) const;

    // Engine events (map threads)
    void OnLogin(Player* player, bool firstLogin);
    void OnLogout(Player* player);
    void OnLevelChanged(Player* player, std::uint8_t oldLevel);
    void OnCreatureKill(Player* killer, Creature* killed);
    void OnPlayerKilledByCreature(Creature* killer, Player* killed);
    void OnPvpKill(Player* killer, Player* killed);
    void OnQuestStatusChange(Player* player, std::uint32_t questId);
    void OnChat(Player* player, char const* channel, std::string const& text, Player* target);
    // Party, raid, raid-warning and battleground (instance) chat; `chatType` is the ChatMsg.
    void OnPartyChat(Player* player, std::string const& text, Group const* group, std::uint32_t chatType);
    // A human's line in General (channel id 1), with scope and audience (map thread).
    void OnGeneralChat(Player* player, std::string const& text);
    // A human's line in Trade (2) or LookingForGroup (channelName = "trade" | "lfg").
    void OnPublicChannelChat(Player* player, char const* channelName, std::string const& text);
    // duel.event: requested | started | ended (map thread).
    void OnDuel(char const* phase, Player* challenger, Player* target, char const* endType);
    // ".shop ..." / ".econ ..." from the command script (world thread).
    void OnShopCommand(Player* player, std::string const& text);

    // Observed party-command outcome from Bridge::TickPendingGroupOutcomes (world thread).
    void OnGroupOutcome(std::uint64_t botGuidLow, Player const* bot, char const* outcome,
                        std::string const& completion, std::string const& command,
                        std::string const& correlationId, std::string const& decisionId,
                        std::uint32_t memberCount, bool inLfg, bool inDungeon);

private:
    Adapter() = default;
    ~Adapter();
    Adapter(Adapter const&) = delete;
    Adapter& operator=(Adapter const&) = delete;

    enum class RequestKind : std::uint8_t
    {
        Events,
        Poll,
    };

    struct Request
    {
        RequestKind kind = RequestKind::Events;
        std::string body;
    };

    struct Completed
    {
        RequestKind kind = RequestKind::Events;
        HttpResult  res;
    };

    struct DelayedAction
    {
        std::uint64_t due_ms = 0;
        std::string   json;
    };

    struct CreatureLocation
    {
        std::uint32_t map_id      = 0;
        std::uint32_t instance_id = 0;
    };

    struct SpawnedObject
    {
        std::uint32_t map_id      = 0;
        std::uint32_t instance_id = 0;
        ObjectGuid    guid;
    };

    void Emit(std::string eventJson);
    void WorkerLoop();
    void Submit(Request&& request);
    void Hello();
    void Flush();
    void Poll();
    void Snapshot();
    void ApplyResponse(std::string const& body);
    void Execute(std::string const& actionJson);
    void Report(std::string const& actionId, bool ok, char const* error, std::string const& dataJson = {});
    void RegisterBuiltins();
    void EmitSession(Player* player, bool online);
    void CohortSessions();
    bool Witnessed(Player const* player) const;
    // Witness object JSON for humans and cohort bodies, "" otherwise (map thread of `player`).
    std::string WitnessesJson(Player* player) const;

    Creature* FindCreature(std::uint64_t spawnId) const;
    void      IndexCreature(Creature const* creature);

    SidecarEndpoint   endpoint_{};
    std::atomic<bool> enabled_{false};
    std::atomic<bool> stopping_{false};

    // Outbox (map threads + world thread)
    mutable std::mutex      outboxMtx_;
    std::deque<std::string> outbox_;

    // Worker
    std::mutex              requestMtx_;
    std::condition_variable requestCv_;
    std::deque<Request>     requests_;
    std::mutex              completedMtx_;
    std::deque<Completed>   completed_;
    HttpClient              client_;
    std::thread             worker_;

    // Creature registry (map threads write via IndexCreature, world thread reads)
    mutable std::mutex                                     creatureMtx_;
    std::unordered_map<std::uint64_t, CreatureLocation>    creatureIndex_;

    // Identity (map threads + world thread)
    std::string                                     bootId_;
    mutable std::mutex                              identityMtx_;
    std::unordered_map<std::uint64_t, std::uint32_t> generations_;
    std::unordered_set<std::uint64_t>               cohort_;
    std::vector<std::uint64_t>                      pendingLoginSessions_;

    // Soul creature registry: world thread writes on adapter.config, map threads read for witnesses.
    mutable std::mutex                soulMtx_;
    std::unordered_set<std::uint64_t> soulCreatures_;

    // World-thread-only state
    SoulProtocol                      protocol_;
    std::map<std::string, ActionHandler> actions_;
    std::vector<std::function<void(std::uint64_t)>> ticks_;
    std::vector<DelayedAction>        delayed_;
    std::unordered_map<std::uint64_t, SpawnedObject> spawnedObjects_;
    bool          configured_      = false;
    bool          eventsInFlight_  = false;
    bool          pollInFlight_    = false;
    std::uint32_t pollMs_          = 500;
    std::uint32_t snapshotMs_      = 5000;
    std::uint64_t nextFlushMs_     = 0;
    std::uint64_t nextPollMs_      = 0;
    std::uint64_t nextSnapshotMs_  = 0;
    std::uint64_t nextHelloMs_     = 0;
    std::uint64_t nextSessionMs_   = 0;
    std::uint64_t nextLeaseTickMs_ = 0;
};

} // namespace AiSoul
