// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulChatCore - engine-free core of the chat families F1-F3
// (docs/ADAPTER_PROTOCOL_V2.md "Chat families"), ported from the 3.3.5 realm:
//   - runtime/native/AiMmoSoulAuthority.h: ValidId, the command allowlist, the
//     AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS parser and the per-body-login permit Ledger;
//   - runtime/native/AiMmoContinuousDuel.h: FixedCohortSize and the chat cohort parser;
//   - runtime/native/AiMmoChatDeliveryLua.h: the directed-chat context snapshot,
//     the context/witness JSON and SendSoulDirectedChat's fence checks;
//   - lua/scripts/02_soul_authority.lua A.snapshot and lua/scripts/01_chat_runtime.lua
//     scope/near/shares;
//   - lua/scripts/playerbot_group.lua dispatch/begin_poll/observed_completion and the
//     follow-up whisper lines.
//
// No TrinityCore includes: AiSoulChat.cpp gathers the engine facts and calls in
// here, and tests/soul-chat.test.cpp exercises it standalone.

#pragma once

#include "AiSoulLeases.h"  // JsonQuote (engine-free)

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <memory>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace AiSoul::ChatCore
{

/** Steady clock ms; ledger deadlines (AiMmoSoulAuthority::Now). */
inline std::uint64_t SteadyNowMs()
{
    return static_cast<std::uint64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count());
}

/** Lower-case canonical UUID text (AiMmoSoulAuthority::ValidId). */
inline bool ValidId(std::string const& id)
{
    if (id.size() != 36)
        return false;
    for (std::size_t i = 0; i < id.size(); ++i)
    {
        if (i == 8 || i == 13 || i == 18 || i == 23)
        {
            if (id[i] != '-')
                return false;
        }
        else if (!((id[i] >= '0' && id[i] <= '9') || (id[i] >= 'a' && id[i] <= 'f')))
            return false;
    }
    return true;
}

/**
 * The soul-permitted party commands (AiMmoSoulAuthority::Command). 3.3.5's
 * mod-playerbots join command "lfg 5" is PlayerbotV2's "accept" on Forever (the
 * sidecar's Forever group plan); setrole and lfg_fill were never soul commands.
 */
inline bool Command(std::string const& command)
{
    return command == "invite" || command == "accept" || command == "follow" || command == "leave";
}

/**
 * AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS (AiMmoSoulAuthority::Selected): comma separated
 * positive uint32 ids; any other character, an empty item, a zero, an overflow or more
 * than 32768 characters yields the empty set.
 */
inline std::unordered_set<std::uint32_t> ParseAuthorityGuids(std::string const& text)
{
    std::unordered_set<std::uint32_t> result;
    if (text.size() > 32768)
        return result;
    std::uint64_t number = 0;
    bool digit = false;
    for (char c : text + ",")
    {
        if (c >= '0' && c <= '9')
        {
            number = number * 10 + static_cast<std::uint64_t>(c - '0');
            digit = true;
            if (number > 0xffffffffULL)
                return {};
        }
        else if (c == ',' && digit && number > 0)
        {
            result.insert(static_cast<std::uint32_t>(number));
            number = 0;
            digit = false;
        }
        else
            return {};
    }
    return result;
}

/** AI_MMO_FIXED_COHORT_SIZE (AiMmoContinuousDuel::FixedCohortSize): 1..100, default 100, invalid 0. */
inline std::size_t FixedCohortSize(char const* raw)
{
    std::string text = raw ? raw : "";
    if (text.empty())
        return 100;
    if (text.size() > 3)
        return 0;
    std::size_t value = 0;
    for (char c : text)
    {
        if (c < '0' || c > '9')
            return 0;
        value = value * 10 + static_cast<std::size_t>(c - '0');
    }
    return value >= 1 && value <= 100 ? value : 0;
}

/**
 * AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS (AiMmoContinuousDuel::Cohort): distinct positive
 * uint32 ids, at most 1100 characters, and exactly `size` of them; else empty.
 */
inline std::set<std::uint32_t> ParseCohort(char const* value, std::size_t size)
{
    std::set<std::uint32_t> result;
    std::string text = value ? value : "";
    if (text.empty() || text.size() > 1100)
        return result;
    std::uint64_t number = 0;
    bool digit = false;
    for (char c : text + ",")
    {
        if (c >= '0' && c <= '9')
        {
            number = number * 10 + static_cast<std::uint64_t>(c - '0');
            digit = true;
            if (number > 0xffffffffULL)
                return {};
        }
        else if (c == ',' && digit && number && result.insert(static_cast<std::uint32_t>(number)).second)
        {
            number = 0;
            digit = false;
        }
        else
            return {};
    }
    return result.size() == size ? result : std::set<std::uint32_t>{};
}

// ---------- permit ledger (AiMmoSoulAuthority::Ledger) -------------------------

/**
 * One body login's soul permits. A new login gets a new Ledger (and a new process-wide
 * generation), so a new session never inherits an old one's approval. Begin offers one
 * permit (5 s), Enqueue binds it to the native command the body received, End closes the
 * offer and tells whether the command was queued, Consume spends the queued command once.
 * Every id is retained for the ledger's lifetime (replay protection); 1024 retained ids
 * saturate it.
 */
class Ledger
{
    struct Permit
    {
        std::string   id, command;
        std::uint32_t peer = 0;
        std::uint64_t deadline = 0, peerGeneration = 0;
    };
    inline static std::atomic<std::uint64_t> nextGeneration{0};
    std::uint64_t const generation = ++nextGeneration;
    mutable std::mutex mutex;
    std::optional<Permit> offered, queued;
    std::unordered_set<std::string> used;
    std::uint64_t denied = 0, consumed = 0;

public:
    static constexpr std::uint64_t kPermitMs = 5000;
    static constexpr std::size_t   kRetained = 1024;

    std::uint64_t Generation() const { return generation; }

    bool Begin(std::string const& id, std::uint32_t peer, std::string const& command, std::uint64_t now,
               std::uint64_t peerGeneration = 1)
    {
        std::lock_guard<std::mutex> lock(mutex);
        // An interrupted adapter may never call End. Release expired slots, but retain
        // their ids so recovery cannot replay an uncertain command.
        if (offered && now >= offered->deadline)
            offered.reset();
        if (queued && now >= queued->deadline)
            queued.reset();
        if (offered || queued || !peer || !ValidId(id) || !Command(command) || used.count(id) || used.size() >= kRetained)
            return false;
        used.insert(id);
        offered = Permit{ id, command, peer, now + kPermitMs, peerGeneration };
        return true;
    }

    std::string Enqueue(std::uint32_t peer, std::string const& command, std::uint64_t now, std::uint64_t peerGeneration = 1)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!offered || queued || offered->peer != peer || offered->command != command || now >= offered->deadline ||
            offered->peerGeneration != peerGeneration)
        {
            ++denied;
            return {};
        }
        queued = offered;
        return queued->id;
    }

    bool End(std::string const& id)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!offered || offered->id != id)
            return false;
        bool const accepted = queued && queued->id == id;
        offered.reset();
        return accepted;
    }

    bool Consume(std::string const& id, std::uint32_t peer, std::string const& command, std::uint64_t now,
                 std::uint64_t peerGeneration = 1)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!queued || id.empty() || queued->id != id || queued->peer != peer || queued->command != command)
        {
            ++denied;
            return false;
        }
        bool const current = now < queued->deadline && queued->peerGeneration == peerGeneration;
        queued.reset();
        if (current)
            ++consumed;
        else
            ++denied;
        return current;
    }

    std::string Status() const
    {
        std::lock_guard<std::mutex> lock(mutex);
        return "chat_only=1 denied=" + std::to_string(denied) + " consumed=" + std::to_string(consumed) +
               " queued=" + std::to_string(queued.has_value() ? 1 : 0) + " retained=" + std::to_string(used.size());
    }
};

/**
 * Ledgers keyed per body login (3.3.5: the per-Player soulChatAuthority member). Login
 * replaces a guid's ledger, Logout drops it, Get mints one for a body that was already in
 * world when the adapter started. Any thread.
 */
class LedgerBook
{
    mutable std::mutex mutex_;
    std::unordered_map<std::uint64_t, std::shared_ptr<Ledger>> ledgers_;

public:
    std::shared_ptr<Ledger> Login(std::uint64_t guid)
    {
        auto ledger = std::make_shared<Ledger>();
        std::lock_guard<std::mutex> lock(mutex_);
        ledgers_[guid] = ledger;
        return ledger;
    }
    void Logout(std::uint64_t guid)
    {
        std::lock_guard<std::mutex> lock(mutex_);
        ledgers_.erase(guid);
    }
    std::shared_ptr<Ledger> Get(std::uint64_t guid)
    {
        std::lock_guard<std::mutex> lock(mutex_);
        std::shared_ptr<Ledger>& ledger = ledgers_[guid];
        if (!ledger)
            ledger = std::make_shared<Ledger>();
        return ledger;
    }
    std::size_t Size() const
    {
        std::lock_guard<std::mutex> lock(mutex_);
        return ledgers_.size();
    }
};

/**
 * IssueSoulGroupCommand + HandleSoulChatCommand + HandleCommands, collapsed into one
 * synchronous call because PlayerbotV2 runs the command through Playerbot::API instead
 * of a whisper the bot reads on its next tick. `nativeOk` are IssueSoulGroupCommand's
 * engine checks, `securityOk` HandleSoulChatCommand's security tier; `run` performs the
 * PlayerbotV2 command only after the permit was offered, queued, closed and consumed.
 */
template <class Run>
bool RunPermitted(Ledger& ledger, std::string const& id, std::uint32_t peer, std::string const& command,
                  std::uint64_t peerGeneration, bool nativeOk, bool securityOk, Run&& run, std::uint64_t now = SteadyNowMs())
{
    if (!nativeOk || !ledger.Begin(id, peer, command, now, peerGeneration))
        return false;
    std::string const queued = securityOk ? ledger.Enqueue(peer, command, now, peerGeneration) : std::string{};
    if (!ledger.End(id))
        return false;
    if (!ledger.Consume(queued, peer, command, now, peerGeneration))
        return false;
    return run();
}

// ---------- scope, near, shares (01_chat_runtime.lua) ---------------------------

struct Scope
{
    std::uint32_t team = 0, map = 0, instance = 0, phase = 0, zone = 0;
    bool operator==(Scope const& o) const
    {
        return team == o.team && map == o.map && instance == o.instance && phase == o.phase && zone == o.zone;
    }
    bool operator!=(Scope const& o) const { return !(*this == o); }
    /** `team:map:instance:phase:zone`. */
    std::string Str() const
    {
        return std::to_string(team) + ':' + std::to_string(map) + ':' + std::to_string(instance) + ':' +
               std::to_string(phase) + ':' + std::to_string(zone);
    }
};

/** near(a, b, r): same scope and distance <= r. */
inline bool Near(Scope const& a, Scope const& b, std::optional<double> distance, double range)
{
    return a == b && distance && *distance <= range;
}

struct ShareFacts
{
    bool  in_world = false;        // both bodies in world
    Scope a, b;
    bool  a_ignores_b = false, b_ignores_a = false;
    bool  channel_can_say = false;  // a joined General where both may speak (Channel::CanSay)
};

/** shares(a, b) on General (mod-ale-chat-audience SharesChatChannel + 01_chat_runtime scope). */
inline bool Shares(ShareFacts const& f)
{
    return f.in_world && f.a == f.b && !f.a_ignores_b && !f.b_ignores_a && f.channel_can_say;
}

// ---------- chat_authority (02_soul_authority.lua A.snapshot) ------------------

struct GroupFacts
{
    bool          grouped            = false;
    bool          bot_in_other_group = false;
    bool          sender_is_leader   = false;
    bool          allow_all_proven   = false;
    bool          in_lfg             = false;
    bool          in_dungeon         = false;
    std::uint32_t member_count       = 0;
};

inline char const* Bool(bool v) { return v ? "true" : "false"; }

struct AuthorityFacts
{
    Scope         peer_scope, body_scope;
    std::uint64_t peer = 0, body = 0;
    bool          peer_alive = false, body_alive = false, peer_in_combat = false, body_in_combat = false;
    GroupFacts    group;                  // playerbot_group.snapshot(peer, body)
    std::uint64_t leader = 0;             // body's group leader low guid (0)
    std::uint64_t selected = 0;           // peer's selected player low guid (0)
    std::vector<std::uint64_t> members;   // body's group member low guids
    bool          near15 = false, near25 = false;
};

/** A.snapshot(p, b): p = peer, b = body. Members ascending, comma separated. */
inline std::string AuthoritySnapshot(AuthorityFacts const& f)
{
    std::vector<std::uint64_t> members = f.members;
    std::sort(members.begin(), members.end());
    std::string list;
    for (std::size_t i = 0; i < members.size(); ++i)
    {
        if (i)
            list += ',';
        list += std::to_string(members[i]);
    }
    std::string s;
    auto field = [&s](std::string const& v) { if (!s.empty()) s += '|'; s += v; };
    field(f.peer_scope.Str());
    field(f.body_scope.Str());
    field(std::to_string(f.peer));
    field(std::to_string(f.body));
    field(Bool(f.peer_alive));
    field(Bool(f.body_alive));
    field(Bool(f.peer_in_combat));
    field(Bool(f.body_in_combat));
    field(Bool(f.group.grouped));
    field(Bool(f.group.bot_in_other_group));
    field(Bool(f.group.sender_is_leader));
    field(Bool(f.group.allow_all_proven));
    field(std::to_string(f.leader));
    field(std::to_string(f.selected));
    s += '|';
    s += list;
    field(Bool(f.near15));
    field(Bool(f.near25));
    return s;
}

inline std::string GroupJson(GroupFacts const& g)
{
    return std::string("{\"grouped\":") + Bool(g.grouped) + ",\"bot_in_other_group\":" + Bool(g.bot_in_other_group) +
           ",\"sender_is_leader\":" + Bool(g.sender_is_leader) + ",\"allow_all_proven\":" + Bool(g.allow_all_proven) +
           ",\"in_lfg\":" + Bool(g.in_lfg) + ",\"in_dungeon\":" + Bool(g.in_dungeon) +
           ",\"member_count\":" + std::to_string(g.member_count) + "}";
}

/** chat_authority reader data. `ledger` = Ledger::Status() for an enrolled body, nullopt otherwise. */
inline std::string AuthorityJson(AuthorityFacts const& f, std::uint64_t observedMs, bool enrolled,
                                 std::optional<std::string> const& ledger, bool peerIsBot, std::string const& snapshot)
{
    return "{\"observed_at_ms\":" + std::to_string(observedMs) + ",\"enrolled\":" + Bool(enrolled) +
           ",\"ledger\":" + (ledger ? JsonQuote(*ledger) : std::string("null")) + ",\"snapshot\":" + JsonQuote(snapshot) +
           ",\"peer_is_bot\":" + Bool(peerIsBot) + ",\"peer_alive\":" + Bool(f.peer_alive) +
           ",\"bot_alive\":" + Bool(f.body_alive) + ",\"peer_in_combat\":" + Bool(f.peer_in_combat) +
           ",\"bot_in_combat\":" + Bool(f.body_in_combat) + ",\"near15\":" + Bool(f.near15) +
           ",\"near25\":" + Bool(f.near25) + ",\"peer_selected_guid\":" + std::to_string(f.selected) +
           ",\"group\":" + GroupJson(f.group) + "}";
}

// ---------- chat_context / directed chat (AiMmoChatDeliveryLua.h) ---------------

struct ReadyFacts
{
    bool distinct = false;            // sender != recipient
    bool sender_is_bot = false;       // bot session driven by PlayerbotV2 (not a real player)
    bool sender_in_cohort = false;    // AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS
    bool in_world = false;            // both
    bool recipient_session = false;
    bool sender_can_speak = false;
    bool boot = false;                // boot id known
    // whisper
    bool accepts_whispers = false;
    bool recipient_ignores_sender = false;
    // say
    bool same_team = false, same_map = false, same_instance = false, shared_phase = false;
    bool within25 = false, recipient_sees_sender = false;
};

/** AiMmoChatDelivery::Ready. */
inline bool Ready(ReadyFacts const& f, std::string const& channel)
{
    if (!f.distinct || !f.sender_is_bot || !f.sender_in_cohort || !f.in_world || !f.recipient_session ||
        !f.sender_can_speak || !f.boot)
        return false;
    if (channel == "whisper")
        return f.accepts_whispers && !f.recipient_ignores_sender;
    return channel == "say" && f.same_team && f.same_map && f.same_instance && f.shared_phase && f.within25 &&
           f.recipient_sees_sender;
}

struct ContextFacts
{
    std::string   boot, channel;
    std::uint64_t sender = 0, sender_generation = 0, recipient = 0, recipient_generation = 0;
    std::uint32_t map = 0, instance = 0, phase = 0, recipient_map = 0, recipient_instance = 0, recipient_phase = 0;
};

/** AiMmoChatDelivery::Snapshot: boot:channel:sender:gen:recipient:gen:map:instance:phase:rmap:rinstance:rphase. */
inline std::string ContextSnapshot(ContextFacts const& f)
{
    return f.boot + ':' + f.channel + ':' + std::to_string(f.sender) + ':' + std::to_string(f.sender_generation) + ':' +
           std::to_string(f.recipient) + ':' + std::to_string(f.recipient_generation) + ':' + std::to_string(f.map) + ':' +
           std::to_string(f.instance) + ':' + std::to_string(f.phase) + ':' + std::to_string(f.recipient_map) + ':' +
           std::to_string(f.recipient_instance) + ':' + std::to_string(f.recipient_phase);
}

/**
 * AiMmoChatDelivery::Push as JSON: the chat_context reader (`decision` empty,
 * native-directed-chat-context-v1, with ready: true) or the bot.directed_chat witness
 * (native-directed-chat-delivery-v1 + decision_id, evidence_source, client_read_verified).
 */
inline std::string ContextJson(ContextFacts const& f, std::uint64_t observedMs, std::string const& decision = {})
{
    std::string s = "{";
    if (decision.empty())
        s += "\"ready\":true,";
    s += "\"format\":" + JsonQuote(decision.empty() ? "native-directed-chat-context-v1" : "native-directed-chat-delivery-v1");
    s += ",\"boot_id\":" + JsonQuote(f.boot) + ",\"channel\":" + JsonQuote(f.channel) +
         ",\"snapshot\":" + JsonQuote(ContextSnapshot(f)) + ",\"character_guid\":" + std::to_string(f.sender) +
         ",\"native_generation\":" + std::to_string(f.sender_generation) + ",\"recipient_guid\":" + std::to_string(f.recipient) +
         ",\"recipient_native_generation\":" + std::to_string(f.recipient_generation) + ",\"map_id\":" + std::to_string(f.map) +
         ",\"instance_id\":" + std::to_string(f.instance) + ",\"phase_mask\":" + std::to_string(f.phase) +
         ",\"recipient_map_id\":" + std::to_string(f.recipient_map) +
         ",\"recipient_instance_id\":" + std::to_string(f.recipient_instance) +
         ",\"recipient_phase_mask\":" + std::to_string(f.recipient_phase) + ",\"observed_at_ms\":" + std::to_string(observedMs);
    if (!decision.empty())
        s += ",\"decision_id\":" + JsonQuote(decision) + ",\"evidence_source\":" +
             JsonQuote(f.channel == "whisper" ? "native_target_whisper_packet" : "native_public_say_dispatch") +
             ",\"client_read_verified\":false";
    s += '}';
    return s;
}

/** chat_context when Ready fails. */
inline std::string NotReadyJson(std::uint64_t observedMs)
{
    return "{\"ready\":false,\"observed_at_ms\":" + std::to_string(observedMs) + "}";
}

constexpr std::size_t   kDirectedTextMax   = 500;
constexpr std::uint64_t kObservationMaxAge = 60000;

/** SendSoulDirectedChat's observed_at_ms: finite, positive, integral, <= 2^53 - 1; else 0. */
inline std::uint64_t ObservedMs(std::optional<double> raw)
{
    if (!raw || !std::isfinite(*raw) || *raw <= 0 || *raw > 9007199254740991.0 || std::floor(*raw) != *raw)
        return 0;
    return static_cast<std::uint64_t>(*raw);
}

struct DirectedChatFacts
{
    std::string   decision_id;
    std::size_t   text_size = 0;
    std::uint64_t observed_ms = 0;  // ObservedMs(fence.observed_at_ms)
    std::uint64_t now_ms = 0;
    bool          ready = false;
    std::string   fence_snapshot, current_snapshot;
    bool          say = false;
    bool          selected_near = false;  // say: `to` has the bot selected within 25 yd, same scope
    std::optional<std::string> authority_fence;
    std::string   current_authority;      // chat_authority(peer = to) snapshot
};

/** bot.directed_chat fence, in order; nullptr = deliver. */
inline char const* DirectedChatError(DirectedChatFacts const& f)
{
    if (!ValidId(f.decision_id))
        return "invalid_decision";
    if (f.text_size == 0 || f.text_size > kDirectedTextMax)
        return "invalid_text";
    if (!f.observed_ms || f.now_ms < f.observed_ms || f.now_ms - f.observed_ms >= kObservationMaxAge)
        return "stale_observation";
    if (!f.ready)
        return "not_ready";
    if (f.fence_snapshot != f.current_snapshot)
        return "snapshot_mismatch";
    if (f.say && !f.selected_near)
        return "not_selected";
    if (f.authority_fence && *f.authority_fence != f.current_authority)
        return "authority_changed";
    return nullptr;
}

// ---------- bot.select_peer (AiMmoAuctionVisitLua.h SelectSoulChatPeer) ---------

struct PeerFacts
{
    bool distinct = false, both_bots = false, in_world = false, both_alive = false, neither_in_combat = false;
    bool same_team = false, same_map = false, same_instance = false, shared_phase = false, within25 = false;
};

inline bool PeerEligible(PeerFacts const& f)
{
    return f.distinct && f.both_bots && f.in_world && f.both_alive && f.neither_in_combat && f.same_team && f.same_map &&
           f.same_instance && f.shared_phase && f.within25;
}

// ---------- bot.group (playerbot_group.lua) ------------------------------------

constexpr std::uint32_t kCommandTimeoutMs = 5000;
constexpr std::uint32_t kPollMs           = 250;

/** clamp(timeout_ms, 500, 5000) (begin_poll). */
inline std::uint32_t ClampTimeout(std::uint32_t timeoutMs)
{
    return std::max<std::uint32_t>(500, std::min<std::uint32_t>(kCommandTimeoutMs, timeoutMs));
}

/** begin_poll's repeats: max(1, ceil(timeout / 250)). */
inline std::uint32_t PollRepeats(std::uint32_t timeoutMs)
{
    std::uint32_t const t = ClampTimeout(timeoutMs);
    return std::max<std::uint32_t>(1, (t + kPollMs - 1) / kPollMs);
}

/** A command-less plan's outcome (dispatch's guidance branch). */
inline char const* GuidanceOutcome(std::string const& completion, bool grouped)
{
    if (completion == "grouped" && !grouped)
        return "rejected";
    if (completion == "ungrouped" && grouped)
        return "rejected";
    return "completed";
}

/** One pending command per (sender, bot) pair. */
struct PendingGroup
{
    std::uint64_t sender = 0, bot = 0;
    std::string   command, completion, correlation_id, decision_id;
    std::optional<double> initial_distance;
    bool          follow_issued = false;
    std::uint32_t polls_left = 1;
    std::uint64_t next_poll_ms = 0;
};

inline PendingGroup BeginPoll(std::uint64_t sender, std::uint64_t bot, std::string command, std::string completion,
                              std::uint32_t timeoutMs, std::optional<double> initialDistance, std::uint64_t now)
{
    PendingGroup p;
    p.sender = sender;
    p.bot = bot;
    p.command = std::move(command);
    p.completion = std::move(completion);
    p.initial_distance = initialDistance;
    p.follow_issued = p.completion == "following";
    p.polls_left = PollRepeats(timeoutMs);
    p.next_poll_ms = now + kPollMs;
    return p;
}

struct CompletionTick
{
    bool complete = false;
    bool issue_follow = false;  // follow_after_group: grouped under a proven leader; issue follow now
};

/** observed_completion for one poll. `distance` is sender-to-bot (nullopt when not comparable). */
inline CompletionTick ObserveCompletion(PendingGroup const& p, GroupFacts const& s, std::optional<double> distance)
{
    CompletionTick t;
    if (p.completion == "grouped")
        t.complete = s.grouped;
    else if (p.completion == "ungrouped")
        t.complete = !s.grouped;
    else if (p.completion == "party_filled")
        t.complete = s.member_count >= 5;
    else if (p.completion == "follow_after_group")
        t.issue_follow = s.grouped && s.sender_is_leader && s.allow_all_proven && !p.follow_issued;
    else if (p.completion == "following")
    {
        if (!s.grouped || !s.sender_is_leader)
            return t;
        bool const movedCloser = distance && p.initial_distance && *distance <= *p.initial_distance - 2.0;
        t.complete = distance && (*distance <= 8.0 || movedCloser);
    }
    return t;
}

/** After issuing follow for follow_after_group: wait for `following` from here. */
inline void FollowIssued(PendingGroup& p, bool ok, std::optional<double> distance)
{
    p.follow_issued = ok;
    p.completion = "following";
    p.initial_distance = distance;
}

/** The whisper the sender gets after a command ends ("[Party] " prefix included). */
inline std::string CompleteLine(std::uint32_t members, bool inLfg, bool inDungeon)
{
    return "[Party] complete \xE2\x80\x94 " + std::to_string(members) + "/5 members; Group Finder=" + (inLfg ? "yes" : "no") +
           "; dungeon=" + (inDungeon ? "yes" : "no") + ".";
}

inline std::string TimeoutLine(std::uint32_t members, bool inLfg, bool inDungeon)
{
    return "[Party] timed out with observed state " + std::to_string(members) + "/5 members; Group Finder=" +
           (inLfg ? "yes" : "no") + "; dungeon=" + (inDungeon ? "yes" : "no") + ".";
}

inline std::string RejectedLine()
{
    return "[Party] the bounded Playerbots command was rejected before dispatch.";
}

/** bot.group status reply data. */
inline std::string GroupStatusJson(std::string const& status, std::string const& reason)
{
    std::string s = "{\"status\":" + JsonQuote(status);
    if (!reason.empty())
        s += ",\"reason\":" + JsonQuote(reason);
    return s + "}";
}

} // namespace AiSoul::ChatCore
