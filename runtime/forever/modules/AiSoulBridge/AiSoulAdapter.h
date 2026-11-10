// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulAdapter - WoW Forever side of the unified soul adapter protocol v1
// (docs/UNIFIED_SOUL_ADAPTER.md). The 3.3.5 Lua adapter implements the same
// contract, so soul decisions live once, in the sidecar.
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
#include "Define.h"
#include "ObjectGuid.h"

#include <atomic>
#include <condition_variable>
#include <deque>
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
    // True when the adapter owns a feature, so the legacy Bridge path must step aside.
    bool Owns(char const* feature) const;

    // Engine events (map threads)
    void OnLogin(Player* player, bool firstLogin);
    void OnLogout(Player* player);
    void OnLevelChanged(Player* player, std::uint8_t oldLevel);
    void OnCreatureKill(Player* killer, Creature* killed);
    void OnPlayerKilledByCreature(Creature* killer, Player* killed);
    void OnPvpKill(Player* killer, Player* killed);
    void OnQuestStatusChange(Player* player, std::uint32_t questId);
    void OnChat(Player* player, char const* channel, std::string const& text, Player* target);
    void OnPartyChat(Player* player, std::string const& text, Group const* group);
    // ".shop ..." / ".econ ..." from the command script (world thread).
    void OnShopCommand(Player* player, std::string const& text);

    // Observed party-command outcome from Bridge::TickPendingGroupOutcomes (world thread).
    void OnGroupOutcome(std::uint64_t botGuidLow, Player const* bot, char const* outcome,
                        std::string const& completion, std::string const& command,
                        std::string const& correlationId, std::uint32_t memberCount,
                        bool inLfg, bool inDungeon);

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

    Player*   FindPlayer(std::uint64_t guidLow) const;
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

    // World-thread-only state
    std::unordered_set<std::uint64_t> soulCreatures_;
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
};

} // namespace AiSoul
