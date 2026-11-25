// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulDungeonCore - engine-free core of the F7 dungeon preparation and F8 dungeon
// formation/cohesion families on WoW Forever (docs/ADAPTER_PROTOCOL_V2.md, "F7/F8 dungeon").
// Ported from the 3.3.5 realm's native headers; the namespaces keep their 3.3.5 names so
// the encounter (F9) and loot (F10) families build on the same types:
//
//   runtime/native/AiMmoDungeonAuthority.h   Member, Request, SameRun, Valid, Observer, Ledger
//   runtime/native/AiMmoDungeonGate.h        Gate (exact all-five freshness, the proposal gate)
//   runtime/native/AiMmoDungeonMailbox.h     Mailbox, ParseRoster
//   runtime/native/AiMmoDungeonReplay.h      ReplayDirectory (durable one-shot run/dispatch/lease markers)
//   runtime/native/AiMmoDungeonProgress.h    Encounter, Catalog, Validate
//   runtime/native/AiMmoDungeonFormation.h   TankAnchor (engine-free helper; PlayerbotV2's autopilot does the moving)
//   runtime/native/AiMmoLfgArrival.h         LeaderReady, ArrivedTogether, SafeToRequest, Lease
//
// Not ported: AiMmoLfgRoleReadiness.h (the Death Knight tank seed). PlayerbotV2 already gives every
// unowned world bot a stable role at setup (ClassicRoleRollFor: a fixed fifth of the Classic tank
// classes, Warrior / Paladin / Druid, take their tank spec), which is the Classic counterpart.
//
// Forever reaches the instance through PlayerbotV2's `.bot dungeon` finder instead of the
// Dungeon Finder, so "queued" is a place in the soul finder queue (FinderQueue) instead of
// an LFG join packet, and the proposal gate decides when the finder forms the group.
//
// Content ids are Forever's: LFGDungeons.db2 Deadmines is id 5 on map 36 (3.3.5: id 6 on
// map 36). No TrinityCore includes: built by tests/dungeon-core.test.cpp with plain g++.

#pragma once

#include <algorithm>
#include <array>
#include <cerrno>
#include <cstdint>
#include <map>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <vector>

#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

// ---------------------------------------------------------------------------------------------------------------------
// The exact content (3.3.5: LFGDungeons id 6 on map 36, Difficulty 0)
// ---------------------------------------------------------------------------------------------------------------------
namespace AiMmoDungeonContent
{
/** Forever LFGDungeons.db2 "Deadmines" (hotfixes.lfg_dungeons ID 5, MapID 36, DifficultyID 1). */
inline constexpr std::uint32_t kDungeonId = 5;
inline constexpr std::uint32_t kDungeonMap = 36;
/** Forever's normal 5-player difficulty (DIFFICULTY_NORMAL); 3.3.5 used Difficulty 0. */
inline constexpr std::uint32_t kDifficulty = 1;
/** Native LFG role bits, as PlayerbotV2 and TrinityCore name them (lfg::PLAYER_ROLE_*). */
inline constexpr std::uint32_t kRoleTank = 2, kRoleHealer = 4, kRoleDamage = 8;
}

namespace AiMmoSoulAuthority
{
/** Lower-case canonical UUID text (runtime/native/AiMmoSoulAuthority.h ValidId). */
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
}

// ---------------------------------------------------------------------------------------------------------------------
// AiMmoDungeonAuthority.h
// ---------------------------------------------------------------------------------------------------------------------
// Per-body, owner-thread-only preparation authority. This state alone never queues
// content, approves a proposal or certifies instance/boss/loot progress.
namespace AiMmoDungeonAuthority
{
using AiMmoDungeonContent::kDungeonId;
using AiMmoDungeonContent::kDungeonMap;

struct Member
{
    std::uint32_t body = 0, role = 0;
    std::uint64_t generation = 0;
    std::string lease;
    bool operator==(Member const& other) const
    { return body == other.body && role == other.role && generation == other.generation && lease == other.lease; }
};
struct Request
{
    std::string run, dispatch, boot;
    std::uint32_t body = 0, dungeon = 0, map = 0, team = 0;
    std::uint64_t expires = 0;
    std::array<Member, 5> roster{}; // canonical ascending native body order
    bool operator==(Request const& other) const
    {
        return run == other.run && dispatch == other.dispatch && boot == other.boot && body == other.body &&
            dungeon == other.dungeon && map == other.map && team == other.team && expires == other.expires && roster == other.roster;
    }
};
inline bool SameRun(Request const& a, Request const& b)
{
    // Each member has a different owning body; every shared field must match.
    return a.run == b.run && a.dispatch == b.dispatch && a.boot == b.boot && a.dungeon == b.dungeon &&
        a.map == b.map && a.team == b.team && a.expires == b.expires && a.roster == b.roster;
}
inline Member const* OwnerOf(Request const& r)
{
    for (auto const& member : r.roster)
        if (member.body == r.body)
            return &member;
    return nullptr;
}
template<class Selected>
bool Valid(Request const& r, std::uint64_t now, Selected selected)
{
    if (!AiMmoSoulAuthority::ValidId(r.run) || !AiMmoSoulAuthority::ValidId(r.dispatch) ||
        !AiMmoSoulAuthority::ValidId(r.boot) || r.dungeon != kDungeonId || r.map != kDungeonMap || r.team > 1 ||
        !r.body || r.expires <= now || r.expires - now > 300000) return false;
    std::set<std::string> leases;
    unsigned tanks = 0, healers = 0, damage = 0, owners = 0;
    std::uint32_t previous = 0;
    for (auto const& member : r.roster)
    {
        if (member.body <= previous || !selected(member.body) || !member.generation ||
            !AiMmoSoulAuthority::ValidId(member.lease) || !leases.insert(member.lease).second) return false;
        previous = member.body;
        owners += member.body == r.body;
        // Native LFG role constants: leader is not a combat role, combined
        // role masks cannot stand in for one exact independently approved role.
        if (member.role == 2) ++tanks;
        else if (member.role == 4) ++healers;
        else if (member.role == 8) ++damage;
        else return false;
    }
    return owners == 1 && tanks == 1 && healers == 1 && damage == 3;
}
class Observer
{
public:
    virtual ~Observer() = default;
    virtual bool Publish(Request const&, std::uint64_t, bool packetQueued) = 0;
    virtual void Withdraw(Request const&) noexcept = 0;
};
class Ledger
{
    Observer* observer = nullptr;
    std::set<std::string> usedLeases, usedRuns, usedDispatches;
    Request request;
    std::uint64_t admittedAt = 0;
    enum class State { Idle, Admitted, Consumed, Revoked } state = State::Idle;
    Member const* Owner() const { return OwnerOf(request); }
public:
    Ledger() = default;
    Ledger(Ledger const&) = delete;
    Ledger& operator=(Ledger const&) = delete;
    ~Ledger() { if (observer) observer->Withdraw(request); }
    bool ObserveWith(Observer& gate)
    {
        if (observer == &gate) return true;
        if (observer || state != State::Idle || !usedRuns.empty()) return false;
        observer = &gate; return true;
    }
    template<class Selected>
    bool Admit(Request const& r, std::uint64_t now, std::uint32_t body, std::uint64_t generation, std::string const& boot,
        bool nativeReady, Selected selected)
    {
        // A finite expired or replaced native session cannot occupy the slot
        // forever, but none of its consumed identities are released for replay.
        if ((state == State::Admitted || state == State::Consumed) && !Current(now, generation, boot))
        { if (observer) observer->Withdraw(request); state = State::Revoked; }
        if (state == State::Admitted || state == State::Consumed || !nativeReady || boot != r.boot ||
            body != r.body || !Valid(r, now, selected) || usedRuns.size() >= 128 || usedRuns.count(r.run) ||
            usedDispatches.count(r.dispatch)) return false;
        Member const* owner = OwnerOf(r);
        if (!owner || owner->generation != generation || usedLeases.count(owner->lease)) return false;
        if (observer && !observer->Publish(r, now, false)) return false;
        usedRuns.insert(r.run); usedDispatches.insert(r.dispatch); usedLeases.insert(owner->lease);
        request = r; admittedAt = now; state = State::Admitted;
        return true;
    }
    bool Current(std::uint64_t now, std::uint64_t generation, std::string const& boot) const
    {
        auto const* owner = Owner();
        return (state == State::Admitted || state == State::Consumed) && owner &&
            now >= admittedAt && now < request.expires && generation == owner->generation && boot == request.boot;
    }
    // Callback must durably reserve this exact run/dispatch/owner lease before
    // returning true. Failure, including uncertain partial persistence, burns
    // local authority. A new process must still reject its durable marker.
    template<class ReserveOnce>
    bool Consume(Request const& exact, std::uint64_t now, std::uint32_t body, std::uint64_t generation, std::string const& boot,
        bool nativeReady, ReserveOnce reserveOnce)
    {
        if (state != State::Admitted || !(request == exact)) return false;
        if (body != request.body || !nativeReady || !Current(now, generation, boot))
        { if (observer) observer->Withdraw(request); state = State::Revoked; return false; }
        state = State::Revoked;
        try {
            if (!reserveOnce(request, *Owner())) { if (observer) observer->Withdraw(request); return false; }
        } catch (...) { if (observer) observer->Withdraw(request); throw; }
        state = State::Consumed;
        return true;
    }
    bool Revoke(std::string const& lease, std::uint64_t generation)
    {
        auto const* owner = Owner();
        if (!owner || owner->lease != lease || owner->generation != generation ||
            (state != State::Admitted && state != State::Consumed)) return false;
        if (observer) observer->Withdraw(request);
        state = State::Revoked; return true;
    }
    bool RefreshNative(std::uint64_t now, std::uint64_t generation, std::string const& boot, bool ready, bool packetQueued = false)
    {
        if (!ready || !Current(now, generation, boot) ||
            (packetQueued && state != State::Consumed) || (observer && !observer->Publish(request, now, packetQueued)))
        { if (observer) observer->Withdraw(request); state = State::Revoked; return false; }
        return true;
    }
    Request const& Binding() const { return request; }
};

// ---------------------------------------------------------------------------------------------------------------------
// AiMmoDungeonGate.h
// ---------------------------------------------------------------------------------------------------------------------
// Immutable owner-published values only; no Player references cross threads.
class Gate final : public Observer
{
    struct Record { Request request; std::uint64_t observed; bool queued; };
    std::mutex mutex;
    std::string boot;
    std::map<std::uint32_t, Record> records;
    std::set<std::string> retired;
    bool saturated = false;
    bool (*selected)(std::uint32_t);
    void Retire(std::string const& run) noexcept
    {
        if (retired.count(run)) return;
        if (retired.size() >= 12800) { saturated = true; return; }
        try { retired.insert(run); } catch (...) { saturated = true; }
    }
    bool AllowsLocked(Request const& r, std::uint64_t now, bool requireQueued)
    {
        if (!selected || saturated || r.boot != boot || retired.count(r.run) || !Valid(r, now, selected)) return false;
        for (auto const& member : r.roster)
        {
            auto found = records.find(member.body);
            if (found == records.end()) return false;
            auto const& record = found->second;
            if (!SameRun(r, record.request) || record.request.body != member.body ||
                now < record.observed || now - record.observed > 5000 || (requireQueued && !record.queued)) return false;
        }
        return true;
    }
public:
    explicit Gate(bool (*cohort)(std::uint32_t)) : selected(cohort) {}
    bool BindBoot(std::string const& current)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!AiMmoSoulAuthority::ValidId(current)) return false;
        if (current != boot) { boot = current; records.clear(); retired.clear(); saturated = false; }
        return true;
    }
    bool Publish(Request const& r, std::uint64_t now, bool queued) override
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!selected || saturated || r.boot != boot || retired.count(r.run) || !Valid(r, now, selected)) return false;
        auto found = records.find(r.body);
        if (found != records.end())
        {
            auto const& previous = found->second;
            if (!(previous.request == r) || now < previous.observed)
            { Retire(previous.request.run); records.erase(found); return false; }
            found->second = Record{r, now, queued || previous.queued}; return true;
        }
        if (records.size() >= 100) return false;
        records.emplace(r.body, Record{r, now, queued}); return true;
    }
    void Withdraw(Request const& r) noexcept override
    {
        std::lock_guard<std::mutex> lock(mutex);
        auto found = records.find(r.body);
        // Delayed old Player teardown cannot cancel its replacement.
        if (found == records.end() || !(found->second.request == r)) return;
        Retire(r.run); records.erase(found);
    }
    bool Allows(Request const& r, std::uint64_t now)
    { std::lock_guard<std::mutex> lock(mutex); return AllowsLocked(r, now, false); }
    bool AllowsProposal(std::array<std::uint32_t, 5> bodies, std::uint32_t dungeon, std::uint64_t now, std::string const& currentBoot)
    {
        std::lock_guard<std::mutex> lock(mutex);
        std::sort(bodies.begin(), bodies.end());
        if (dungeon != kDungeonId || currentBoot != boot || bodies[0] == 0) return false;
        auto first = records.find(bodies[0]);
        if (first == records.end()) return false;
        auto const& r = first->second.request;
        for (unsigned i = 0; i < 5; ++i) if (bodies[i] != r.roster[i].body) return false;
        return AllowsLocked(r, now, true);
    }
    /** The run a body currently publishes (Forever: the finder's matchmaker reads the exact roster from here). */
    std::optional<Request> RecordOf(std::uint32_t body)
    {
        std::lock_guard<std::mutex> lock(mutex);
        auto found = records.find(body);
        if (found == records.end()) return std::nullopt;
        return found->second.request;
    }
};

// ---------------------------------------------------------------------------------------------------------------------
// AiMmoDungeonMailbox.h
// ---------------------------------------------------------------------------------------------------------------------
// Cross-thread input contains values only. Native state is touched by the owner
// update (Forever: the lease Poll on the world thread), never by peer Player access.
class Mailbox
{
public:
    struct View { Request request; bool dispatch = false, cancel = false; std::string phase, reason; std::uint64_t observed = 0, queuedAt = 0; };
private:
    std::mutex mutex;
    std::optional<View> current;
    std::set<std::string> usedRuns, usedLeases;
public:
    static bool Terminal(std::string const& phase)
    { return phase == "denied" || phase == "cancelled" || phase == "expired" || phase == "failed" || phase == "preparation_ended"; }
    template<class Selected>
    bool Submit(Request const& r, std::uint64_t now, std::uint32_t body, std::uint64_t generation, std::string const& boot, Selected selected)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (r.body != body || r.boot != boot || !Valid(r, now, selected)) return false;
        Member const* owner = OwnerOf(r);
        if (!owner || owner->generation != generation) return false;
        if (current && current->request == r) return !current->cancel && !Terminal(current->phase);
        if ((current && !Terminal(current->phase)) || usedRuns.size() >= 128 ||
            usedRuns.count(r.run) || usedLeases.count(owner->lease)) return false;
        usedRuns.insert(r.run); usedLeases.insert(owner->lease);
        current = View{r, false, false, "submitted", "owner_update_pending", 0, 0}; return true;
    }
    template<class Withdraw>
    bool Command(std::string const& lease, std::uint64_t generation, bool cancel, Withdraw withdraw)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!current || Terminal(current->phase)) return false;
        for (auto const& member : current->request.roster)
            if (member.body == current->request.body && member.lease == lease && member.generation == generation)
            {
                if (cancel) { current->cancel = true; withdraw(current->request); }
                else if (!current->cancel) current->dispatch = true;
                else return false;
                return true;
            }
        return false;
    }
    bool Command(std::string const& lease, std::uint64_t generation, bool cancel)
    { return Command(lease, generation, cancel, [](Request const&) {}); }
    // Serialize one native owner pulse with submit/cancel. Once cancellation
    // acknowledges and withdraws its gate, no stale pulse can republish it.
    // The callback must not call another method on this mailbox.
    template<class Consume>
    void Process(Consume consume)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (current && !Terminal(current->phase)) consume(*current);
    }
    std::optional<View> Read()
    { std::lock_guard<std::mutex> lock(mutex); return current; }
    bool Update(Request const& exact, std::uint64_t now, std::string const& phase, std::string const& reason)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!current || !(current->request == exact) || Terminal(current->phase)) return false;
        // A cancellation queued while the owner was processing cannot be lost
        // by publishing an older receipt. It remains pending for that consumer.
        current->phase = phase; current->reason = reason; current->observed = now; return true;
    }
};

inline bool ParseRoster(std::string const& text, std::array<Member, 5>& roster)
{
    if (text.empty() || text.size() > 1024) return false;
    std::size_t at = 0;
    auto number = [&](std::uint64_t maximum, std::uint64_t& value, char separator) {
        value = 0; unsigned digits = 0;
        while (at < text.size() && text[at] >= '0' && text[at] <= '9') {
            unsigned digit = unsigned(text[at++] - '0'); ++digits;
            if (value > maximum / 10 || (value == maximum / 10 && digit > maximum % 10)) return false;
            value = value * 10 + digit;
        }
        return digits && value && at < text.size() && text[at++] == separator;
    };
    for (unsigned i = 0; i < 5; ++i) {
        std::uint64_t body, generation, role;
        if (!number(0xffffffffULL, body, ':') || !number(9007199254740991ULL, generation, ':') ||
            !number(8, role, ':') || (role != 2 && role != 4 && role != 8) || at + 36 > text.size()) return false;
        auto lease = text.substr(at, 36); at += 36;
        if (!AiMmoSoulAuthority::ValidId(lease)) return false;
        roster[i] = Member{std::uint32_t(body), std::uint32_t(role), generation, lease};
        if (i < 4 && (at >= text.size() || text[at++] != ';')) return false;
    }
    return at == text.size();
}

// ---------------------------------------------------------------------------------------------------------------------
// AiMmoDungeonReplay.h
// ---------------------------------------------------------------------------------------------------------------------
class ReplayDirectory
{
    int fd = -1;
    static bool PrivateOwnedDirectory(int directory)
    {
        struct stat info{};
        return directory >= 0 && fstat(directory, &info) == 0 && S_ISDIR(info.st_mode) &&
            info.st_uid == geteuid() && !(info.st_mode & (S_IWGRP | S_IWOTH));
    }
    template<class Sync>
    bool Create(std::string const& name, Sync sync)
    {
        int marker = openat(fd, name.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
        if (marker < 0) return false;
        bool durable = sync(marker) == 0;
        if (close(marker) != 0) durable = false;
        // Persist both the inode and its directory entry before execution.
        return durable && sync(fd) == 0;
    }
public:
    // Parent is opened by trusted native code, never by a model or HTTP input.
    // Reject symlinks, unexpected ownership and shared writable directories.
    explicit ReplayDirectory(int parent)
    {
        if (!PrivateOwnedDirectory(parent)) return;
        if (mkdirat(parent, "ai-mmo-dungeon-once", 0700) != 0 && errno != EEXIST) return;
        int child = openat(parent, "ai-mmo-dungeon-once", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        if (!PrivateOwnedDirectory(child) || fsync(parent) != 0)
        { if (child >= 0) close(child); return; }
        fd = child;
    }
    ~ReplayDirectory() { if (fd >= 0) close(fd); }
    ReplayDirectory(ReplayDirectory const&) = delete;
    ReplayDirectory& operator=(ReplayDirectory const&) = delete;
    bool Ready() const { return fd >= 0; }

    template<class Sync>
    bool Reserve(Request const& request, Member const& owner, Sync sync)
    {
        if (!Ready() || !AiMmoSoulAuthority::ValidId(request.run) ||
            !AiMmoSoulAuthority::ValidId(request.dispatch) || !AiMmoSoulAuthority::ValidId(request.boot) ||
            !AiMmoSoulAuthority::ValidId(owner.lease) || request.dungeon != kDungeonId || request.map != kDungeonMap ||
            request.team > 1 || !owner.body || owner.body != request.body || !owner.generation)
            return false;
        bool matched = false;
        for (auto const& member : request.roster) if (member == owner) matched = true;
        if (!matched) return false;
        std::string const suffix = "-" + std::to_string(owner.body);
        // Shared run/dispatch identities have one marker per independently
        // consenting body. A lease may never be reused by any other body.
        std::array<std::string, 3> names{{"run-" + request.run + suffix,
            "dispatch-" + request.dispatch + suffix, "lease-" + owner.lease}};
        for (auto const& name : names)
            if (!Create(name, sync)) return false;
        // Failure intentionally retains every created marker. Partial writes,
        // a crash or a lost response can lose a run, never replay an execution.
        return true;
    }
    bool Reserve(Request const& request, Member const& owner)
    { return Reserve(request, owner, [](int descriptor) { return fsync(descriptor); }); }

    // Forever stand-in for the persisted LFG group flag (3.3.5 Group::isLFGGroup): the party the
    // soul finder formed for an exact run is marked once, durably, so a later login can recognize it
    // (mod-playerbots-cohort-lfg-login-fence.patch). The marker names the run that formed it.
    template<class Sync>
    bool MarkGroup(std::uint64_t group, std::string const& run, Sync sync)
    {
        if (!Ready() || !group || !AiMmoSoulAuthority::ValidId(run)) return false;
        return Create("group-" + std::to_string(group), sync);
    }
    bool MarkGroup(std::uint64_t group, std::string const& run)
    { return MarkGroup(group, run, [](int descriptor) { return fsync(descriptor); }); }
    bool GroupMarked(std::uint64_t group) const
    {
        if (!Ready() || !group) return false;
        struct stat info{};
        return fstatat(fd, ("group-" + std::to_string(group)).c_str(), &info, AT_SYMLINK_NOFOLLOW) == 0 && S_ISREG(info.st_mode);
    }
};
}

// ---------------------------------------------------------------------------------------------------------------------
// The soul finder queue (Forever stand-in for the 3.3.5 Dungeon Finder queue state)
// ---------------------------------------------------------------------------------------------------------------------
namespace AiMmoDungeonAuthority
{
// 3.3.5 queued each body with one CMSG_LFG_JOIN for exactly dungeon 6 and its exact role, and the
// core matchmaker proposed a group only when AllowProposal saw the exact five queued. On Forever
// each body joins this queue for its run (its "queued" fact), and the matchmaker forms the group
// through PlayerbotV2's finder only when the gate's AllowsProposal holds for the exact five.
class FinderQueue
{
public:
    struct Entry { std::string run; std::uint32_t role = 0; std::uint64_t at = 0; };
private:
    std::map<std::uint32_t, Entry> bodies;
public:
    /** One place per body; false when it already waits for any run. */
    bool Join(std::uint32_t body, std::string const& run, std::uint32_t role, std::uint64_t now)
    {
        if (!body || !AiMmoSoulAuthority::ValidId(run) || (role != 2 && role != 4 && role != 8) || bodies.count(body) ||
            bodies.size() >= 100) return false;
        bodies.emplace(body, Entry{run, role, now});
        return true;
    }
    /** Leave only this run's place (3.3.5 LeavePreparationQueue: never another activity's queue). */
    bool Leave(std::uint32_t body, std::string const& run)
    {
        auto found = bodies.find(body);
        if (found == bodies.end() || found->second.run != run) return false;
        bodies.erase(found);
        return true;
    }
    std::optional<Entry> Of(std::uint32_t body) const
    {
        auto found = bodies.find(body);
        if (found == bodies.end()) return std::nullopt;
        return found->second;
    }
    /** The exact five places of `r`, each with its roster role, in roster order; nullopt while any is missing. */
    std::optional<std::array<std::uint32_t, 5>> Complete(Request const& r) const
    {
        std::array<std::uint32_t, 5> out{};
        for (unsigned i = 0; i < 5; ++i)
        {
            auto found = bodies.find(r.roster[i].body);
            if (found == bodies.end() || found->second.run != r.run || found->second.role != r.roster[i].role) return std::nullopt;
            out[i] = r.roster[i].body;
        }
        return out;
    }
    /** Runs with at least one place, for the matchmaker sweep. */
    std::vector<std::string> Runs() const
    {
        std::set<std::string> runs;
        for (auto const& [body, entry] : bodies) runs.insert(entry.run);
        return {runs.begin(), runs.end()};
    }
    std::vector<std::uint32_t> BodiesOf(std::string const& run) const
    {
        std::vector<std::uint32_t> out;
        for (auto const& [body, entry] : bodies) if (entry.run == run) out.push_back(body);
        return out;
    }
    std::size_t Size() const { return bodies.size(); }
};
}

// ---------------------------------------------------------------------------------------------------------------------
// AiMmoDungeonProgress.h
// ---------------------------------------------------------------------------------------------------------------------
namespace AiMmoDungeonProgress
{
// Value-only copy of the loaded encounter catalog. This validates observations;
// it cannot change an encounter, lease or permission.
struct Encounter
{
    std::uint32_t id, index, creditType, creditEntry, lastDungeon;
};
struct Catalog
{
    std::vector<Encounter> encounters;
    std::uint32_t requiredMask = 0, finalMask = 0, completedMask = 0;
};
inline std::optional<Catalog> Validate(std::vector<Encounter> entries, std::uint32_t completed)
{
    if (entries.empty() || entries.size() > 32) return std::nullopt;
    std::sort(entries.begin(), entries.end(), [](auto const& a, auto const& b) { return a.index < b.index; });
    Catalog result; result.encounters = std::move(entries); result.completedMask = completed;
    std::set<std::uint32_t> ids;
    for (auto const& e : result.encounters)
    {
        if (!e.id || !ids.insert(e.id).second || e.index >= 32 || e.creditType > 1 || !e.creditEntry ||
            (e.lastDungeon != 0 && e.lastDungeon != AiMmoDungeonContent::kDungeonId)) return std::nullopt;
        std::uint32_t bit = std::uint32_t(1) << e.index;
        if (result.requiredMask & bit) return std::nullopt;
        result.requiredMask |= bit;
        if (e.lastDungeon == AiMmoDungeonContent::kDungeonId)
        {
            if (result.finalMask) return std::nullopt;
            result.finalMask = bit;
        }
    }
    if (!result.finalMask || (completed & ~result.requiredMask)) return std::nullopt;
    return result;
}
}

// ---------------------------------------------------------------------------------------------------------------------
// AiMmoDungeonFormation.h
// ---------------------------------------------------------------------------------------------------------------------
// Execution of an already formed party, not consent to join content. Never changes
// Group ownership, roles, roster, queue state or human masters. Engine-free: the caller
// supplies the facts of each member in group order.
namespace AiMmoDungeonFormation
{
struct MemberFacts
{
    std::uint64_t guid = 0;
    bool inWorld = false, bot = false, battleground = false, sameMap = false, samePhase = false, tank = false, alive = false;
};
/** The one alive tank of a complete bot-only 5-member party on a dungeon map with the actor in it; 0 otherwise. */
inline std::uint64_t TankAnchor(std::vector<MemberFacts> const& members, std::uint64_t actor, bool enabled, bool partyGroup,
                                bool actorOnDungeon)
{
    if (!enabled || !partyGroup || !actorOnDungeon || members.size() != 5)
        return 0;
    std::uint64_t tank = 0;
    bool actorPresent = false;
    for (MemberFacts const& m : members)
    {
        if (!m.guid || !m.inWorld || !m.bot || m.battleground || !m.sameMap || !m.samePhase)
            return 0;
        actorPresent = actorPresent || m.guid == actor;
        if (m.tank)
        {
            // Ambiguous role composition must not pick a random leader.
            if (tank || !m.alive) return 0;
            tank = m.guid;
        }
    }
    return actorPresent ? tank : 0;
}
}

// ---------------------------------------------------------------------------------------------------------------------
// AiMmoLfgArrival.h
// ---------------------------------------------------------------------------------------------------------------------
namespace AiMmoLfgArrival
{
inline bool LeaderReady(bool selfIsLeader, bool leaderOnline, bool leaderOnDungeonMap, std::uint32_t leaderInstance)
{
    return selfIsLeader || (leaderOnline && leaderOnDungeonMap && leaderInstance != 0);
}

inline bool ArrivedTogether(bool selfIsLeader, std::uint32_t botMap, std::uint32_t botInstance,
                            std::uint32_t dungeonMap, bool leaderReady, std::uint32_t leaderInstance)
{
    if (!dungeonMap || botMap != dungeonMap || botInstance == 0)
        return false;
    return selfIsLeader || (leaderReady && botInstance == leaderInstance);
}

inline bool SafeToRequest(bool alive, bool inCombat, bool beingTeleported, bool removing, bool falling, bool jumping)
{
    return alive && !inCombat && !beingTeleported && !removing && !falling && !jumping;
}

// A formed group has already accepted the dungeon. This lease only retries native
// entrance delivery when an eligible bot remains outside the assigned dungeon; it
// never chooses content or bypasses the core's teleport checks.
struct Lease
{
    // A follower can remain temporarily ineligible while its world state is
    // settling after the group teleport. Keep retries bounded, but cover a
    // full ten-minute recovery window rather than abandoning it after 2m30s.
    static constexpr std::uint8_t MaxAttempts = 20;

    std::uint64_t group = 0;
    std::uint64_t retryAt = 0;
    std::uint8_t attempts = 0;

    bool Update(std::uint64_t groupId, std::uint64_t now, bool eligible, bool arrived, bool safeToRequest)
    {
        if (!eligible || !groupId || arrived)
        {
            *this = {};
            return false;
        }
        if (group != groupId)
        {
            group = groupId;
            retryAt = now;
            attempts = 0;
        }
        if (!safeToRequest || attempts >= MaxAttempts || now < retryAt)
            return false;
        ++attempts;
        retryAt = now + 30;
        return true;
    }
};
}
