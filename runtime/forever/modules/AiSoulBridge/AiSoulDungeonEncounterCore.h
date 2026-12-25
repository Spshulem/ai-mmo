// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulDungeonEncounterCore - engine-free core of F9 dungeon encounter motor and
// F10 dungeon loot custody on WoW Forever (docs/ADAPTER_PROTOCOL_V2.md, "F9/F10").
//
// Ported 1-to-1 from the 3.3.5 realm's native headers:
//   runtime/native/AiMmoDungeonEncounterAuthority.h  Member, Request, Valid, Snapshot, Matches, Observer, Gate, Ledger
//   runtime/native/AiMmoDungeonEncounterMailbox.h    Mailbox (reservations, consume ack, melee/approach/cast tickets, defeat)
//   runtime/native/AiMmoDungeonEncounterTransport.h  Split, Decimal, HexGuid, FormatHexGuid, Decode, Encode
//   runtime/native/AiMmoDungeonEncounterReplay.h     ReplayDirectory (durable one-shot run/dispatch/lease markers)
//   runtime/native/AiMmoDungeonLoot.h                Request, Valid, Decode, Receipt, Mailbox
//   runtime/native/AiMmoDungeonLootConsent.h         Wire, PersistedCurrent (non-blocking private sidecar check)
//   runtime/native/AiMmoDungeonLootReplay.h          ReplayDirectory (durable one-shot loot lease marker)
//
// Dialect constants: Forever's Deadmines is LFGDungeons.db2 ID 5 on map 36 (3.3.5: ID 6 on map 36).
// No TrinityCore includes: built standalone by dungeon-encounter.test.cpp with plain C++20.

#pragma once

#if __has_include("AiSoulDungeonCore.h")
#include "AiSoulDungeonCore.h"
#define AI_SOUL_DUNGEON_CORE_SHARED 1
#endif

#include <algorithm>
#include <array>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <cstdint>
#include <cstdlib>
#include <iomanip>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <set>
#include <sstream>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include <arpa/inet.h>
#include <fcntl.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#ifndef AI_SOUL_DUNGEON_CORE_SHARED
namespace AiMmoDungeonContent
{
inline constexpr std::uint32_t kDungeonId = 5;
inline constexpr std::uint32_t kDungeonMap = 36;
inline constexpr std::uint32_t kDifficulty = 1;
inline constexpr std::uint32_t kRoleTank = 2, kRoleHealer = 4, kRoleDamage = 8;
} // namespace AiMmoDungeonContent

namespace AiMmoSoulAuthority
{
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
} // namespace AiMmoSoulAuthority
#endif

// ---------------------------------------------------------------------------------------------------------------------
// AiMmoDungeonEncounterAuthority.h + AiMmoDungeonEncounterMailbox.h + AiMmoDungeonEncounterReplay.h
// ---------------------------------------------------------------------------------------------------------------------
// Separate from queue preparation. Integration must first atomically verify five persisted independent soul approvals;
// neither membership nor this ledger originates consent.
namespace AiMmoDungeonEncounterAuthority
{
using AiMmoDungeonContent::kDungeonId;
using AiMmoDungeonContent::kDungeonMap;
using AiMmoDungeonContent::kRoleDamage;
using AiMmoDungeonContent::kRoleHealer;
using AiMmoDungeonContent::kRoleTank;

// Matches patch 0010 Spell::ObserveAiSoulFinish() (0 = pending, 1 = SPELL_CAST_OK, 2 = failed).
using SpellFinishToken = std::atomic<std::uint8_t>;

struct Member
{
    std::uint32_t body = 0, role = 0;
    std::uint64_t nativeGeneration = 0, actorGeneration = 0;
    std::string lease;
    bool operator==(Member const& b) const
    {
        return body == b.body && role == b.role && nativeGeneration == b.nativeGeneration &&
               actorGeneration == b.actorGeneration && lease == b.lease;
    }
};

struct Request
{
    std::string run, dispatch, boot;
    std::uint32_t body = 0, dungeon = 0, map = 0, instance = 0, group = 0, phase = 0, targetPhase = 0, targetEntry = 0;
    std::uint64_t targetGuid = 0, expires = 0;
    std::array<Member, 5> roster{};
};

inline bool SameEncounter(Request const& a, Request const& b)
{
    return a.run == b.run && a.dispatch == b.dispatch && a.boot == b.boot && a.dungeon == b.dungeon &&
           a.map == b.map && a.instance == b.instance && a.group == b.group && a.phase == b.phase &&
           a.targetPhase == b.targetPhase && a.targetEntry == b.targetEntry && a.targetGuid == b.targetGuid &&
           a.expires == b.expires && a.roster == b.roster;
}

inline bool Exact(Request const& a, Request const& b)
{
    return a.body == b.body && SameEncounter(a, b);
}

template<class Selected>
bool Valid(Request const& r, std::uint64_t now, Selected selected)
{
    if (!AiMmoSoulAuthority::ValidId(r.run) || !AiMmoSoulAuthority::ValidId(r.dispatch) ||
        !AiMmoSoulAuthority::ValidId(r.boot) || !r.body || r.dungeon != kDungeonId || r.map != kDungeonMap ||
        !r.instance || !r.group || !r.phase || !r.targetPhase || !(r.phase & r.targetPhase) ||
        !r.targetEntry || !r.targetGuid || r.expires <= now || r.expires - now > 120000)
        return false;
    std::set<std::string> leases;
    std::uint32_t previous = 0;
    unsigned owners = 0, tanks = 0, healers = 0, damage = 0;
    for (auto const& m : r.roster)
    {
        if (m.body <= previous || !selected(m.body) || !m.nativeGeneration ||
            !AiMmoSoulAuthority::ValidId(m.lease) || !leases.insert(m.lease).second)
            return false;
        previous = m.body;
        owners += m.body == r.body;
        if (m.role == kRoleTank) ++tanks;
        else if (m.role == kRoleHealer) ++healers;
        else if (m.role == kRoleDamage) ++damage;
        else return false;
    }
    return owners == 1 && tanks == 1 && healers == 1 && damage == 3;
}

// Copied own-body + target facts only; never retains Player or Creature pointers.
struct Snapshot
{
    std::uint32_t body = 0, role = 0, map = 0, instance = 0, group = 0, phase = 0, targetPhase = 0, targetEntry = 0;
    std::uint64_t nativeGeneration = 0, actorGeneration = 0, targetGuid = 0;
    std::string boot;
    std::array<std::uint32_t, 5> roster{};
    bool ready = false;
};

inline bool Matches(Request const& r, Snapshot const& s)
{
    if (!s.ready || s.body != r.body || s.boot != r.boot || s.map != r.map || s.instance != r.instance ||
        s.group != r.group || s.phase != r.phase || s.targetPhase != r.targetPhase ||
        s.targetEntry != r.targetEntry || s.targetGuid != r.targetGuid)
        return false;
    bool owner = false;
    for (unsigned i = 0; i < 5; ++i)
    {
        auto const& m = r.roster[i];
        if (s.roster[i] != m.body)
            return false;
        if (m.body == s.body)
            owner = m.role == s.role && m.nativeGeneration == s.nativeGeneration &&
                    m.actorGeneration == s.actorGeneration;
    }
    return owner;
}

class Observer
{
public:
    virtual ~Observer() = default;
    virtual bool Publish(Request const&, std::uint64_t now, bool consumed) = 0;
    virtual void Withdraw(Request const&) noexcept = 0;
    virtual bool Allows(Request const&, std::uint64_t now) = 0;
};

// Five distinct owners publish their own live binding; all five must have consumed their durable one-shot dispatch.
class Gate final : public Observer
{
    struct Record
    {
        Request request;
        std::uint64_t observed;
        bool consumed;
    };
    std::mutex mutex;
    std::map<std::uint32_t, Record> records;
    std::set<std::string> retired;
    std::string boot;
    bool saturated = false;
    bool (*selected)(std::uint32_t);

    void Retire(std::string const& run) noexcept
    {
        try
        {
            if (!retired.count(run))
            {
                if (retired.size() >= 12800)
                    saturated = true;
                else
                    retired.insert(run);
            }
        }
        catch (...)
        {
            saturated = true;
        }
    }

public:
    explicit Gate(bool (*cohort)(std::uint32_t)) : selected(cohort) { }

    bool BindBoot(std::string const& current)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!AiMmoSoulAuthority::ValidId(current))
            return false;
        if (current != boot)
        {
            boot = current;
            records.clear();
            retired.clear();
            saturated = false;
        }
        return true;
    }

    bool Publish(Request const& r, std::uint64_t now, bool consumed) override
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!selected || saturated || r.boot != boot || retired.count(r.run) || !Valid(r, now, selected))
            return false;
        auto found = records.find(r.body);
        if (found != records.end())
        {
            if (!Exact(found->second.request, r) || now < found->second.observed)
            {
                Retire(found->second.request.run);
                records.erase(found);
                return false;
            }
            found->second = { r, now, consumed || found->second.consumed };
            return true;
        }
        if (records.size() >= 100)
            return false;
        records.emplace(r.body, Record{ r, now, consumed });
        return true;
    }

    void Withdraw(Request const& r) noexcept override
    {
        std::lock_guard<std::mutex> lock(mutex);
        auto found = records.find(r.body);
        if (found == records.end() || !Exact(found->second.request, r))
            return;
        Retire(r.run);
        records.erase(found);
    }

    bool Allows(Request const& r, std::uint64_t now) override
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!selected || saturated || r.boot != boot || retired.count(r.run) || !Valid(r, now, selected))
            return false;
        for (auto const& m : r.roster)
        {
            auto found = records.find(m.body);
            if (found == records.end() || found->second.request.body != m.body ||
                !SameEncounter(found->second.request, r) || !found->second.consumed ||
                now < found->second.observed || now - found->second.observed > 5000)
                return false;
        }
        return true;
    }
};

class Ledger
{
    Observer& observer;
    Request request;
    std::set<std::string> runs, dispatches, leases;
    enum class State { Idle, Admitted, Consumed, Revoked } state = State::Idle;
    std::uint64_t admitted = 0;

    Member const* Owner() const
    {
        for (auto const& m : request.roster)
            if (m.body == request.body)
                return &m;
        return nullptr;
    }

    void Stop() noexcept
    {
        observer.Withdraw(request);
        state = State::Revoked;
    }

public:
    explicit Ledger(Observer& gate) : observer(gate) { }
    Ledger(Ledger const&) = delete;
    Ledger& operator=(Ledger const&) = delete;
    ~Ledger()
    {
        if (state == State::Admitted || state == State::Consumed)
            Stop();
    }

    template<class Selected>
    bool Admit(Request const& r, Snapshot const& s, std::uint64_t now, Selected selected)
    {
        if ((state == State::Admitted || state == State::Consumed) &&
            (now < admitted || now >= request.expires || !Matches(request, s)))
            Stop();
        if (state == State::Admitted || state == State::Consumed || !Valid(r, now, selected) || !Matches(r, s) ||
            runs.size() >= 128 || runs.count(r.run) || dispatches.count(r.dispatch))
            return false;
        auto owner = std::find_if(r.roster.begin(), r.roster.end(), [&](Member const& m) { return m.body == r.body; });
        if (owner == r.roster.end() || leases.count(owner->lease))
            return false;
        // Burn before publishing. Allocation failure must not publish authority.
        runs.insert(r.run);
        dispatches.insert(r.dispatch);
        leases.insert(owner->lease);
        if (!observer.Publish(r, now, false))
            return false;
        request = r;
        admitted = now;
        state = State::Admitted;
        return true;
    }

    bool Refresh(Snapshot const& s, std::uint64_t now)
    {
        if ((state != State::Admitted && state != State::Consumed) || now < admitted || now >= request.expires ||
            !Matches(request, s) || !observer.Publish(request, now, state == State::Consumed))
        {
            Stop();
            return false;
        }
        return true;
    }

    template<class ReserveOnce>
    bool Consume(Request const& r, Snapshot const& s, std::uint64_t now, ReserveOnce reserveOnce)
    {
        if (state != State::Admitted || !Exact(request, r))
            return false;
        if (!Refresh(s, now))
            return false;
        state = State::Revoked;
        try
        {
            if (!reserveOnce(request, *Owner()) || !observer.Publish(request, now, true))
            {
                Stop();
                return false;
            }
        }
        catch (...)
        {
            Stop();
            throw;
        }
        state = State::Consumed;
        return true;
    }

    bool Revoke(Request const& exact)
    {
        if (!Exact(request, exact) || (state != State::Admitted && state != State::Consumed))
            return false;
        Stop();
        return true;
    }

    bool Allows(Request const& exact, Snapshot const& s, std::uint64_t now)
    {
        return state == State::Consumed && Exact(request, exact) && Refresh(s, now) && observer.Allows(request, now);
    }
};

class Mailbox
{
public:
    struct Actor
    {
        std::string boot;
        std::uint64_t nativeGeneration = 0, actorGeneration = 0;
    };

    struct View
    {
        Request request;
        std::string phase = "submitted", reason = "owner_update_pending";
        std::uint64_t observed = 0;
        bool reserved = false, acknowledged = false, cancel = false;
    };

    struct MeleeAction
    {
        std::string id;
        std::uint64_t expires = 0;
        bool executing = false, spent = false;
    };

    struct CastOffer
    {
        std::uint32_t spell = 0;
        std::uint64_t recipient = 0, observed = 0;
        bool heal = false;
    };

    struct CastAction
    {
        std::string id;
        std::uint64_t expires = 0;
        std::uint32_t spell = 0;
        std::uint64_t recipient = 0;
        bool heal = false, executing = false, spent = false, effectExecuting = false;
        std::shared_ptr<SpellFinishToken const> completion;
    };

    struct NativeDefeat
    {
        Request request;
        std::string action;
        std::uint32_t spell = 0;
        std::uint64_t observed = 0;
    };

    static bool Terminal(std::string const& phase)
    {
        return phase == "denied" || phase == "cancelled" || phase == "expired" || phase == "failed";
    }

    static Member const* Owner(Request const& r)
    {
        for (auto const& m : r.roster)
            if (m.body == r.body)
                return &m;
        return nullptr;
    }

private:
    mutable std::mutex mutex;
    std::optional<Actor> actor;
    std::optional<View> current;
    std::optional<Ledger> ledger;
    Request ledgerRequest;
    std::set<std::string> runs, dispatches, leases;
    std::set<std::string> actionIds;
    std::optional<MeleeAction> melee;
    std::optional<MeleeAction> approach;
    std::optional<CastAction> cast;
    std::optional<CastOffer> castOffer;
    std::optional<NativeDefeat> nativeDefeat;
    bool guarded = false;

    bool Bound(Request const& r) const
    {
        auto const* own = Owner(r);
        return actor && own && actor->boot == r.boot && actor->nativeGeneration == own->nativeGeneration &&
               actor->actorGeneration == own->actorGeneration;
    }

    bool CastBusy(std::uint64_t now) const
    {
        return cast && (cast->executing || (!cast->spent && cast->expires > now));
    }

    bool CastCurrentLocked(Request const& exact, std::string const& id, std::uint32_t spell, std::uint64_t recipient,
                           std::uint64_t now, Observer& gate) const
    {
        return current && cast && cast->executing && cast->spent && cast->id == id && cast->spell == spell &&
               cast->recipient == recipient && now < cast->expires && current->phase == "consumed" &&
               !current->cancel && Bound(exact) && Exact(current->request, exact) && gate.Allows(exact, now);
    }

public:
    // Called only by the real core death observer. One actor's attributed defeat evidence only.
    bool RecordNativeDefeat(Request const& exact, std::string const& id, std::uint32_t spell, bool observedDead,
                            std::uint64_t now, Observer& gate)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!observedDead || nativeDefeat || !current || current->phase != "consumed" || current->cancel ||
            !Bound(exact) || !Exact(current->request, exact) || !AiMmoSoulAuthority::ValidId(id) ||
            !gate.Allows(exact, now))
            return false;
        bool const swing = !spell && melee && melee->id == id && melee->spent && melee->executing && now < melee->expires;
        bool const castImpact = spell && cast && !cast->heal && cast->effectExecuting &&
                                CastCurrentLocked(exact, id, spell, exact.targetGuid, now, gate);
        if (!swing && !castImpact)
            return false;
        nativeDefeat = NativeDefeat{ exact, id, spell, now };
        return true;
    }

    std::optional<NativeDefeat> ReadNativeDefeat() const
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!nativeDefeat || !current || !Exact(current->request, nativeDefeat->request) || !Bound(nativeDefeat->request))
            return {};
        return nativeDefeat;
    }

    void SetGuarded(bool value)
    {
        std::lock_guard<std::mutex> lock(mutex);
        guarded = value;
    }

    bool Guarded() const
    {
        std::lock_guard<std::mutex> lock(mutex);
        return guarded;
    }

    bool SubmitMelee(Request const& exact, std::string const& id, std::uint64_t expires, std::uint64_t now)
    {
        std::lock_guard<std::mutex> lock(mutex);
        auto const* own = Owner(exact);
        if (!current || !Exact(current->request, exact) || current->phase != "consumed" || current->cancel ||
            !Bound(exact) || !own || (own->role != kRoleTank && own->role != kRoleDamage) ||
            !AiMmoSoulAuthority::ValidId(id) || expires <= now || expires > exact.expires || expires - now > 2000 ||
            actionIds.size() >= 12800 || actionIds.count(id) || CastBusy(now) ||
            (approach && (approach->executing || (!approach->spent && approach->expires > now))) ||
            (melee && (melee->executing || (!melee->spent && melee->expires > now))))
            return false;
        actionIds.insert(id);
        melee = MeleeAction{ id, expires };
        return true;
    }

    std::optional<MeleeAction> ReadMelee() const
    {
        std::lock_guard<std::mutex> lock(mutex);
        return melee;
    }

    bool BeginMelee(Request const& exact, Snapshot const& s, std::uint64_t now, Observer& gate)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!current || !ledger || !melee || melee->spent || melee->executing || now >= melee->expires ||
            current->phase != "consumed" || current->cancel || !Bound(exact) || !Exact(current->request, exact))
            return false;
        melee->spent = true;
        if (!ledger->Allows(exact, s, now) || !gate.Allows(exact, now))
            return false;
        melee->executing = true;
        return true;
    }

    bool MeleeImpact(Request const& exact, std::uint64_t now, Observer& gate)
    {
        std::lock_guard<std::mutex> lock(mutex);
        return current && melee && melee->executing && melee->spent && now < melee->expires &&
               current->phase == "consumed" && !current->cancel && Bound(exact) &&
               Exact(current->request, exact) && gate.Allows(exact, now);
    }

    void FinishMelee()
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (melee)
            melee->executing = false;
    }

    bool SubmitApproach(Request const& exact, std::string const& id, std::uint64_t expires, std::uint64_t now)
    {
        std::lock_guard<std::mutex> lock(mutex);
        auto const* own = Owner(exact);
        if (!current || !Exact(current->request, exact) || current->phase != "consumed" || current->cancel ||
            !Bound(exact) || !own ||
            (own->role != kRoleTank && own->role != kRoleHealer && own->role != kRoleDamage) ||
            !AiMmoSoulAuthority::ValidId(id) || expires <= now || expires > exact.expires || expires - now > 2000 ||
            actionIds.size() >= 12800 || actionIds.count(id) || CastBusy(now) ||
            (melee && (melee->executing || (!melee->spent && melee->expires > now))) ||
            (approach && (approach->executing || (!approach->spent && approach->expires > now))))
            return false;
        actionIds.insert(id);
        approach = MeleeAction{ id, expires };
        return true;
    }

    std::optional<MeleeAction> ReadApproach() const
    {
        std::lock_guard<std::mutex> lock(mutex);
        return approach;
    }

    bool BeginApproach(Request const& exact, Snapshot const& s, std::uint64_t now, Observer& gate)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!current || !ledger || !approach || approach->spent || approach->executing || now >= approach->expires ||
            current->phase != "consumed" || current->cancel || !Bound(exact) || !Exact(current->request, exact))
            return false;
        approach->spent = true;
        if (!ledger->Allows(exact, s, now) || !gate.Allows(exact, now))
            return false;
        approach->executing = true;
        return true;
    }

    bool ApproachCurrent(Request const& exact, std::uint64_t now, Observer& gate)
    {
        std::lock_guard<std::mutex> lock(mutex);
        return current && approach && approach->executing && approach->spent && now < approach->expires &&
               current->phase == "consumed" && !current->cancel && Bound(exact) &&
               Exact(current->request, exact) && gate.Allows(exact, now);
    }

    void FinishApproach()
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (approach)
            approach->executing = false;
    }

    void PublishCastOffer(std::optional<CastOffer> const& value)
    {
        std::lock_guard<std::mutex> lock(mutex);
        castOffer = value;
    }

    std::optional<CastOffer> ReadCastOffer() const
    {
        std::lock_guard<std::mutex> lock(mutex);
        return castOffer;
    }

    std::optional<CastAction> ReadCast() const
    {
        std::lock_guard<std::mutex> lock(mutex);
        return cast;
    }

    bool SubmitCast(Request const& exact, std::string const& id, std::uint32_t spell, std::uint64_t recipient,
                    bool heal, std::uint64_t expires, std::uint64_t now)
    {
        std::lock_guard<std::mutex> lock(mutex);
        auto const* own = Owner(exact);
        bool recipientAllowed = !heal && recipient == exact.targetGuid;
        if (heal)
            for (auto const& m : exact.roster)
                if (recipient == m.body)
                    recipientAllowed = true;
        if (!current || !Exact(current->request, exact) || current->phase != "consumed" || current->cancel ||
            !Bound(exact) || !own || (heal ? own->role != kRoleHealer : (own->role != kRoleTank && own->role != kRoleDamage)) ||
            !recipientAllowed || !spell || !AiMmoSoulAuthority::ValidId(id) || expires <= now ||
            expires > exact.expires || expires - now > 8000 || actionIds.size() >= 12800 || actionIds.count(id) ||
            CastBusy(now) ||
            (melee && (melee->executing || (!melee->spent && melee->expires > now))) ||
            (approach && (approach->executing || (!approach->spent && approach->expires > now))))
            return false;
        actionIds.insert(id);
        cast = CastAction{ id, expires, spell, recipient, heal, false, false, false, {} };
        return true;
    }

    bool BeginCast(Request const& exact, Snapshot const& s, std::uint64_t now, Observer& gate, bool learnedRecipientReady)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!current || !ledger || !cast || cast->spent || cast->executing || now >= cast->expires ||
            current->phase != "consumed" || current->cancel || !Bound(exact) || !Exact(current->request, exact))
            return false;
        cast->spent = true;
        if (!learnedRecipientReady || !ledger->Allows(exact, s, now) || !gate.Allows(exact, now))
            return false;
        cast->executing = true;
        return true;
    }

    bool CastCurrent(Request const& exact, std::string const& id, std::uint32_t spell, std::uint64_t recipient,
                     std::uint64_t now, Observer& gate)
    {
        std::lock_guard<std::mutex> lock(mutex);
        return CastCurrentLocked(exact, id, spell, recipient, now, gate);
    }

    bool AttachCastCompletion(std::string const& id, std::shared_ptr<SpellFinishToken const> const& completion)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!cast || cast->id != id || !cast->executing || cast->completion || !completion)
            return false;
        cast->completion = completion;
        return true;
    }

    bool BeginCastImpact(Request const& exact, std::string const& id, std::uint32_t spell, std::uint64_t recipient,
                         std::uint64_t now, Observer& gate)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!CastCurrentLocked(exact, id, spell, recipient, now, gate) || cast->effectExecuting)
            return false;
        cast->effectExecuting = true;
        return true;
    }

    void EndCastImpact(std::string const& id)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (cast && cast->id == id)
            cast->effectExecuting = false;
    }

    bool CastEffectCurrent(Request const& exact, std::uint32_t spell, std::uint64_t recipient, bool heal,
                           std::uint64_t now, Observer& gate)
    {
        std::lock_guard<std::mutex> lock(mutex);
        return cast && cast->heal == heal && cast->effectExecuting && (!spell || spell == cast->spell) &&
               CastCurrentLocked(exact, cast->id, cast->spell, recipient, now, gate);
    }

    void FinishCast(std::string const& id)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (cast && cast->id == id)
        {
            cast->executing = false;
            cast->effectExecuting = false;
        }
    }

    template<class Withdraw>
    void FailApproach(Request const& exact, std::uint64_t now, Withdraw withdraw)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!current || !Exact(current->request, exact) || !approach || !approach->executing)
            return;
        approach->executing = false;
        current->phase = "failed";
        current->reason = "native_encounter_path_unavailable";
        current->observed = now;
        if (ledger)
            ledger->Revoke(ledgerRequest);
        withdraw(exact);
    }

    template<class Withdraw>
    bool BindActor(Actor const& next, Withdraw withdraw)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!AiMmoSoulAuthority::ValidId(next.boot) || !next.nativeGeneration || next.actorGeneration > 9007199254740991ULL)
            return false;
        if (actor && next.boot == actor->boot &&
            (next.nativeGeneration < actor->nativeGeneration ||
             (next.nativeGeneration == actor->nativeGeneration && next.actorGeneration < actor->actorGeneration)))
            return false;
        bool const changed = actor && (actor->boot != next.boot || actor->nativeGeneration != next.nativeGeneration ||
                                       actor->actorGeneration != next.actorGeneration);
        if (changed && current && !Terminal(current->phase))
        {
            current->cancel = true;
            withdraw(current->request);
        }
        if (changed)
            nativeDefeat.reset();
        actor = next;
        return true;
    }

    template<class Selected>
    bool Submit(Request const& r, std::uint64_t now, std::uint32_t body, std::uint64_t generation,
                std::string const& boot, Selected selected)
    {
        std::lock_guard<std::mutex> lock(mutex);
        auto const* own = Owner(r);
        if (r.body != body || r.boot != boot || !own || own->nativeGeneration != generation ||
            !Bound(r) || !Valid(r, now, selected))
            return false;
        if (current && Exact(current->request, r))
            return !current->cancel && !Terminal(current->phase);
        if ((current && !Terminal(current->phase)) || runs.size() >= 128 || runs.count(r.run) ||
            dispatches.count(r.dispatch) || leases.count(own->lease))
            return false;
        runs.insert(r.run);
        dispatches.insert(r.dispatch);
        leases.insert(own->lease);
        nativeDefeat.reset();
        current = View{ r };
        return true; // enqueue, never admission or consumption
    }

    template<class Withdraw>
    bool Acknowledge(Request const& exact, std::uint64_t generation, bool consumed, Withdraw withdraw)
    {
        std::lock_guard<std::mutex> lock(mutex);
        auto const* own = Owner(exact);
        if (!current || !Exact(current->request, exact) || !own || own->nativeGeneration != generation ||
            !Bound(exact) || current->phase != "native_reserved" || !current->reserved ||
            current->acknowledged || current->cancel)
            return false;
        current->acknowledged = true;
        if (!consumed)
        {
            current->cancel = true;
            withdraw(exact);
            return false;
        }
        current->phase = "database_acknowledged";
        return true;
    }

    template<class Withdraw>
    bool Cancel(Request const& exact, std::uint64_t generation, Withdraw withdraw)
    {
        std::lock_guard<std::mutex> lock(mutex);
        auto const* own = Owner(exact);
        if (!current || !Exact(current->request, exact) || !own || own->nativeGeneration != generation ||
            Terminal(current->phase))
            return false;
        current->cancel = true;
        withdraw(exact);
        return true;
    }

    std::optional<View> Read() const
    {
        std::lock_guard<std::mutex> lock(mutex);
        return current;
    }

    std::optional<Actor> ReadActor() const
    {
        std::lock_guard<std::mutex> lock(mutex);
        return actor;
    }

    template<class Selected, class ReserveOnce>
    void Advance(Snapshot const& snapshot, std::uint64_t now, Observer& gate, Selected selected, ReserveOnce reserveOnce)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!current || Terminal(current->phase))
            return;
        auto& v = *current;
        auto const& r = v.request;
        auto end = [&](char const* phase, char const* reason) {
            if (ledger)
                ledger->Revoke(ledgerRequest);
            gate.Withdraw(r);
            v.phase = phase;
            v.reason = reason;
            v.observed = now;
        };
        if (v.cancel)
        {
            end("cancelled", "native_cancelled");
            return;
        }
        if (now >= r.expires)
        {
            end("expired", "encounter_lease_expired");
            return;
        }
        if (!Bound(r) || !Matches(r, snapshot))
        {
            end("failed", "native_encounter_scope_changed");
            return;
        }
        if (!ledger || !Exact(ledgerRequest, r))
        {
            ledger.reset();
            ledger.emplace(gate);
            ledgerRequest = r;
        }
        if (v.phase == "submitted")
        {
            if (!ledger->Admit(r, snapshot, now, selected))
            {
                end("denied", "native_encounter_admission_denied");
                return;
            }
            try
            {
                if (!reserveOnce(r, *Owner(r)))
                {
                    end("failed", "native_encounter_replay_unavailable");
                    return;
                }
            }
            catch (...)
            {
                end("failed", "native_encounter_replay_uncertain");
                return;
            }
            v.reserved = true;
            v.phase = "native_reserved";
            v.reason = "durable_database_consume_required";
        }
        if (!ledger->Refresh(snapshot, now))
        {
            end("failed", "native_encounter_readiness_changed");
            return;
        }
        if (v.phase == "database_acknowledged")
        {
            if (!ledger->Consume(r, snapshot, now, [&](Request const& exact, Member const& own) {
                return v.reserved && v.acknowledged && Exact(exact, r) && own == *Owner(r);
            }))
            {
                end("failed", "native_encounter_consume_denied");
                return;
            }
            v.phase = "consumed";
            v.reason = "consent_currency_and_motor_required";
        }
        v.observed = now;
    }
};

class ReplayDirectory
{
    int fd = -1;

    static bool PrivateOwned(int directory)
    {
        struct stat info{};
        return directory >= 0 && fstat(directory, &info) == 0 && S_ISDIR(info.st_mode) &&
               info.st_uid == geteuid() && !(info.st_mode & (S_IWGRP | S_IWOTH));
    }

public:
    explicit ReplayDirectory(int parent)
    {
        if (!PrivateOwned(parent))
            return;
        if (mkdirat(parent, "ai-mmo-encounter-once", 0700) != 0 && errno != EEXIST)
            return;
        int child = openat(parent, "ai-mmo-encounter-once", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        if (!PrivateOwned(child) || fsync(parent) != 0)
        {
            if (child >= 0)
                close(child);
            return;
        }
        fd = child;
    }

    ~ReplayDirectory()
    {
        if (fd >= 0)
            close(fd);
    }

    ReplayDirectory(ReplayDirectory const&) = delete;
    ReplayDirectory& operator=(ReplayDirectory const&) = delete;

    bool Ready() const { return fd >= 0; }

    template<class Selected, class Sync>
    bool Reserve(Request const& r, Member const& owner, std::uint64_t now, Selected selected, Sync sync)
    {
        if (!Ready() || !Valid(r, now, selected) || owner.body != r.body)
            return false;
        bool matched = false;
        for (auto const& member : r.roster)
            if (member == owner)
                matched = true;
        if (!matched)
            return false;
        std::string const suffix = "-" + std::to_string(owner.body);
        std::array<std::string, 3> const names{ {
            "run-" + r.run + suffix,
            "dispatch-" + r.dispatch + suffix,
            "lease-" + owner.lease,
        } };
        for (auto const& name : names)
        {
            int marker = openat(fd, name.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
            if (marker < 0)
                return false;
            bool durable = sync(marker) == 0;
            if (close(marker) != 0)
                durable = false;
            if (!durable || sync(fd) != 0)
                return false;
        }
        return true;
    }

    template<class Selected>
    bool Reserve(Request const& r, Member const& owner, std::uint64_t now, Selected selected)
    {
        return Reserve(r, owner, now, selected, [](int descriptor) { return fsync(descriptor); });
    }
};
} // namespace AiMmoDungeonEncounterAuthority

// ---------------------------------------------------------------------------------------------------------------------
// AiMmoDungeonEncounterTransport.h
// ---------------------------------------------------------------------------------------------------------------------
namespace AiMmoDungeonEncounterTransport
{
inline bool Split(std::string_view text, char separator, std::size_t count, std::vector<std::string_view>& out)
{
    out.clear();
    std::size_t start = 0;
    for (std::size_t i = 0; i <= text.size(); ++i)
    {
        if (i == text.size() || text[i] == separator)
        {
            if (i == start || out.size() >= count)
                return false;
            out.push_back(text.substr(start, i - start));
            start = i + 1;
        }
    }
    return out.size() == count;
}

inline bool Decimal(std::string_view text, std::uint64_t maximum, std::uint64_t& result, bool allowZero = false)
{
    if (text.empty() || text.size() > 16)
        return false;
    if (text[0] == '0')
    {
        if (allowZero && text.size() == 1)
        {
            result = 0;
            return true;
        }
        return false;
    }
    std::uint64_t value = 0;
    for (char c : text)
    {
        if (c < '0' || c > '9')
            return false;
        auto const digit = unsigned(c - '0');
        if (value > maximum / 10 || (value == maximum / 10 && digit > maximum % 10))
            return false;
        value = value * 10 + digit;
    }
    result = value;
    return true;
}

inline bool HexGuid(std::string_view text, std::uint64_t& result)
{
    if (text.size() != 16)
        return false;
    std::uint64_t value = 0;
    for (char c : text)
    {
        unsigned digit = 0;
        if (c >= '0' && c <= '9')
            digit = unsigned(c - '0');
        else if (c >= 'a' && c <= 'f')
            digit = unsigned(c - 'a' + 10);
        else
            return false;
        value = (value << 4) | digit;
    }
    if (!value)
        return false;
    result = value;
    return true;
}

inline std::string FormatHexGuid(std::uint64_t guid)
{
    std::ostringstream out;
    out << std::hex << std::setfill('0') << std::setw(16) << guid;
    return out.str();
}

template<class Selected>
bool Decode(std::string const& text, std::uint32_t ownerBody, std::uint64_t now, Selected selected,
            AiMmoDungeonEncounterAuthority::Request& output)
{
    using namespace AiMmoDungeonEncounterAuthority;
    if (text.empty() || text.size() > 2048)
        return false;
    std::vector<std::string_view> fields;
    if (!Split(text, '|', 15, fields) || fields[0] != "enc1")
        return false;
    Request r;
    r.boot = fields[1];
    r.run = fields[2];
    r.dispatch = fields[3];
    std::uint32_t* values[] = {
        &r.body, &r.dungeon, &r.map, &r.instance, &r.group, &r.phase, &r.targetPhase, &r.targetEntry
    };
    for (unsigned i = 0; i < 8; ++i)
    {
        std::uint64_t value = 0;
        if (!Decimal(fields[4 + i], 0xffffffffULL, value))
            return false;
        *values[i] = std::uint32_t(value);
    }
    if (r.body != ownerBody || !HexGuid(fields[12], r.targetGuid) ||
        !Decimal(fields[13], 9007199254740991ULL, r.expires) || fields[14].size() > 1024)
        return false;
    std::vector<std::string_view> members, parts;
    if (!Split(fields[14], ';', 5, members))
        return false;
    for (unsigned i = 0; i < 5; ++i)
    {
        if (!Split(members[i], ':', 5, parts))
            return false;
        std::uint64_t body = 0, native = 0, actor = 0, role = 0;
        if (!Decimal(parts[0], 0xffffffffULL, body) ||
            !Decimal(parts[1], 9007199254740991ULL, native) ||
            !Decimal(parts[2], 9007199254740991ULL, actor, true) ||
            !Decimal(parts[3], 8, role))
            return false;
        r.roster[i] = Member{ std::uint32_t(body), std::uint32_t(role), native, actor, std::string(parts[4]) };
    }
    if (!Valid(r, now, selected))
        return false;
    output = std::move(r);
    return true;
}

inline std::string Encode(AiMmoDungeonEncounterAuthority::Request const& r)
{
    std::ostringstream out;
    out << "enc1|" << r.boot << '|' << r.run << '|' << r.dispatch << '|' << r.body << '|' << r.dungeon << '|'
        << r.map << '|' << r.instance << '|' << r.group << '|' << r.phase << '|' << r.targetPhase << '|'
        << r.targetEntry << '|' << FormatHexGuid(r.targetGuid) << '|' << r.expires << '|';
    for (unsigned i = 0; i < 5; ++i)
    {
        if (i)
            out << ';';
        auto const& m = r.roster[i];
        out << m.body << ':' << m.nativeGeneration << ':' << m.actorGeneration << ':' << m.role << ':' << m.lease;
    }
    return out.str();
}
} // namespace AiMmoDungeonEncounterTransport

// ---------------------------------------------------------------------------------------------------------------------
// AiMmoDungeonLoot.h + AiMmoDungeonLootConsent.h + AiMmoDungeonLootReplay.h
// ---------------------------------------------------------------------------------------------------------------------
namespace AiMmoDungeonLoot
{
using AiMmoDungeonContent::kDungeonMap;

struct Request
{
    std::string lease, boot, encounter, dispatch, defeatLease, action;
    std::uint32_t body = 0, map = 0, instance = 0, group = 0, phase = 0, targetPhase = 0, entry = 0;
    std::uint32_t item = 0, count = 0, slot = 0, method = 0;
    std::uint64_t nativeGeneration = 0, actorGeneration = 0, target = 0, defeatAt = 0, expires = 0;
    std::array<std::uint32_t, 5> roster{};

    bool operator==(Request const& b) const
    {
        return lease == b.lease && boot == b.boot && encounter == b.encounter && dispatch == b.dispatch &&
               defeatLease == b.defeatLease && action == b.action && body == b.body && map == b.map &&
               instance == b.instance && group == b.group && phase == b.phase && targetPhase == b.targetPhase &&
               entry == b.entry && item == b.item && count == b.count && slot == b.slot && method == b.method &&
               nativeGeneration == b.nativeGeneration && actorGeneration == b.actorGeneration && target == b.target &&
               defeatAt == b.defeatAt && expires == b.expires && roster == b.roster;
    }
};

template<class Selected>
bool Valid(Request const& r, std::uint64_t now, Selected selected)
{
    for (auto const* value : { &r.lease, &r.boot, &r.encounter, &r.dispatch, &r.defeatLease, &r.action })
        if (!AiMmoSoulAuthority::ValidId(*value))
            return false;
    if (r.lease == r.defeatLease || !r.body || !selected(r.body) || r.map != kDungeonMap || !r.instance || !r.group ||
        !r.phase || !r.targetPhase || !(r.phase & r.targetPhase) || !r.entry || !r.target || !r.item || !r.count ||
        r.count > 255 || r.slot > 15 || r.method > 4 || !r.nativeGeneration ||
        r.nativeGeneration > 9007199254740991ULL || r.actorGeneration > 9007199254740991ULL ||
        r.defeatAt > now || r.expires <= now || r.defeatAt > 9007199254740991ULL - 30000 ||
        r.expires > r.defeatAt + 30000)
        return false;
    std::uint32_t previous = 0;
    unsigned own = 0;
    for (auto body : r.roster)
    {
        if (body <= previous || !selected(body))
            return false;
        previous = body;
        own += body == r.body;
    }
    return own == 1;
}

template<class Selected>
bool Decode(std::string const& text, std::uint32_t body, std::uint64_t now, Selected selected, Request& output)
{
    using namespace AiMmoDungeonEncounterTransport;
    std::vector<std::string_view> f;
    if (text.empty() || text.size() > 1024 || !Split(text, '|', 26, f) || f[0] != "loot1")
        return false;
    Request r;
    r.lease = f[1];
    r.boot = f[2];
    r.encounter = f[3];
    r.dispatch = f[4];
    r.defeatLease = f[5];
    r.action = f[6];
    std::uint32_t* ids[] = {
        &r.body, &r.map, &r.instance, &r.group, &r.phase, &r.targetPhase, &r.entry, &r.item, &r.count, &r.slot, &r.method
    };
    for (unsigned i = 0; i < 11; ++i)
    {
        std::uint64_t n = 0;
        if (!Decimal(f[7 + i], 0xffffffffULL, n, i >= 9))
            return false;
        *ids[i] = std::uint32_t(n);
    }
    if (r.body != body || !Decimal(f[18], 9007199254740991ULL, r.nativeGeneration) ||
        !Decimal(f[19], 9007199254740991ULL, r.actorGeneration, true) || !HexGuid(f[20], r.target) ||
        !Decimal(f[21], 9007199254740991ULL, r.defeatAt, true) ||
        !Decimal(f[22], 9007199254740991ULL, r.expires) || f[23] != "ordinary" || f[24] != "own")
        return false;
    std::vector<std::string_view> members;
    if (!Split(f[25], ';', 5, members))
        return false;
    for (unsigned i = 0; i < 5; ++i)
    {
        std::uint64_t n = 0;
        if (!Decimal(members[i], 0xffffffffULL, n))
            return false;
        r.roster[i] = std::uint32_t(n);
    }
    if (!Valid(r, now, selected))
        return false;
    output = std::move(r);
    return true;
}

inline std::string Wire(Request const& r)
{
    std::ostringstream out;
    out << "loot1|" << r.lease << '|' << r.boot << '|' << r.encounter << '|' << r.dispatch << '|' << r.defeatLease
        << '|' << r.action << '|' << r.body << '|' << r.map << '|' << r.instance << '|' << r.group << '|' << r.phase
        << '|' << r.targetPhase << '|' << r.entry << '|' << r.item << '|' << r.count << '|' << r.slot << '|'
        << r.method << '|' << r.nativeGeneration << '|' << r.actorGeneration << '|'
        << std::hex << std::setfill('0') << std::setw(16) << r.target << std::dec << '|' << r.defeatAt << '|'
        << r.expires << "|ordinary|own|";
    for (unsigned i = 0; i < 5; ++i)
    {
        if (i)
            out << ';';
        out << r.roster[i];
    }
    return out.str();
}

struct Receipt
{
    Request request;
    std::string phase, reason;
    std::uint64_t observed = 0, itemGuid = 0;
    bool opening = false; // irreversible native opening attempted; not custody
};

class Mailbox
{
    mutable std::mutex mutex;
    std::optional<Receipt> current;
    std::set<std::string> seen;

public:
    template<class Selected>
    bool Submit(Request const& r, std::uint64_t now, Selected selected)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!Valid(r, now, selected) || seen.size() >= 128 || seen.count(r.lease) ||
            (current && (current->phase == "pending" || current->phase == "executing")))
            return false;
        seen.insert(r.lease);
        current = Receipt{ r, "pending", "awaiting_native_owner", now, 0, false };
        return true;
    }

    std::optional<Receipt> Read() const
    {
        std::lock_guard<std::mutex> lock(mutex);
        return current;
    }

    template<class Reserve>
    bool Begin(Request const& r, std::uint64_t now, bool ready, Reserve reserve)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!current || !(current->request == r) || current->phase != "pending")
            return false;
        if (!ready || now < r.defeatAt || now >= r.expires)
        {
            current->phase = "failed";
            current->reason = "native_scope_unavailable";
            current->observed = now;
            return false;
        }
        if (!reserve(r))
        {
            current->phase = "indeterminate";
            current->reason = "native_replay_or_durability_uncertain";
            current->observed = now;
            return false;
        }
        current->phase = "executing";
        current->reason = "native_ordinary_slot_attempt";
        current->opening = true;
        current->observed = now;
        return true;
    }

    bool Acquired(std::uint64_t now, std::uint64_t generation, std::uint32_t body, std::uint32_t map,
                  std::uint32_t instance, std::uint32_t phase, std::uint64_t source, std::uint32_t slot,
                  std::uint32_t item, std::uint32_t count, std::uint64_t itemGuid)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!current || current->phase != "executing" || current->itemGuid)
            return false;
        auto const& r = current->request;
        if (now < current->observed || now >= r.expires || generation != r.nativeGeneration || body != r.body ||
            map != r.map || instance != r.instance || phase != r.phase || source != r.target || slot != r.slot ||
            item != r.item || count != r.count || !itemGuid)
            return false;
        current->itemGuid = itemGuid;
        current->observed = now;
        current->phase = "completed";
        current->reason = "native_corpse_inventory_acquisition";
        return true;
    }

    void Finish(Request const& r, std::uint64_t now, std::string const& reason)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (current && current->request == r && current->phase == "executing")
        {
            current->phase = "indeterminate";
            current->reason = reason;
            current->observed = now;
        }
    }

    void Cancel(std::string const& lease, std::uint64_t now)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (current && current->request.lease == lease && (current->phase == "pending" || current->phase == "executing"))
        {
            current->phase = current->opening ? "indeterminate" : "failed";
            current->reason = "native_loot_cancelled";
            current->observed = now;
        }
    }
};

class ReplayDirectory
{
    int fd = -1;

    static bool Owned(int d)
    {
        struct stat s{};
        return d >= 0 && fstat(d, &s) == 0 && S_ISDIR(s.st_mode) &&
               s.st_uid == geteuid() && !(s.st_mode & (S_IWGRP | S_IWOTH));
    }

public:
    explicit ReplayDirectory(int parent)
    {
        if (!Owned(parent) || (mkdirat(parent, "ai-mmo-loot-once", 0700) != 0 && errno != EEXIST))
            return;
        int child = openat(parent, "ai-mmo-loot-once", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        if (!Owned(child) || fsync(parent) != 0)
        {
            if (child >= 0)
                close(child);
            return;
        }
        fd = child;
    }

    ~ReplayDirectory()
    {
        if (fd >= 0)
            close(fd);
    }

    ReplayDirectory(ReplayDirectory const&) = delete;
    ReplayDirectory& operator=(ReplayDirectory const&) = delete;

    bool Ready() const { return fd >= 0; }

    template<class Selected, class Sync>
    bool Reserve(Request const& r, std::uint64_t now, Selected selected, Sync sync)
    {
        if (!Ready() || !Valid(r, now, selected))
            return false;
        auto const name = "lease-" + r.lease;
        int marker = openat(fd, name.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
        if (marker < 0)
            return false;
        bool durable = sync(marker) == 0;
        if (close(marker) != 0)
            durable = false;
        return durable && sync(fd) == 0;
    }

    template<class Selected>
    bool Reserve(Request const& r, std::uint64_t now, Selected selected)
    {
        return Reserve(r, now, selected, [](int d) { return fsync(d); });
    }
};

// Non-blocking HTTP POST to the configured private sidecar address only.
// Missing configuration, token, timeout, partial response and denial all fail closed.
inline bool PersistedCurrent(Request const& r)
{
    auto const* ip = std::getenv("AI_MMO_SOUL_NATIVE_CONSENT_IPV4");
    auto const* token = std::getenv("AI_MMO_SIDECAR_TOKEN");
    auto const* portText = std::getenv("AI_MMO_SOUL_NATIVE_CONSENT_PORT");
    if (!ip || !token)
        return false;
    std::string const secret(token);
    if (secret.size() < 16 || secret.size() > 512)
        return false;
    for (unsigned char ch : secret)
        if (ch < 33 || ch > 126)
            return false;
    sockaddr_in address{};
    address.sin_family = AF_INET;
    if (inet_pton(AF_INET, ip, &address.sin_addr) != 1)
        return false;
    auto const host = ntohl(address.sin_addr.s_addr);
    if ((host >> 24) != 127 && (host >> 24) != 10 && (host >> 20) != 0xac1 && (host >> 16) != 0xc0a8)
        return false;
    std::uint64_t port = 8787;
    if (portText && !AiMmoDungeonEncounterTransport::Decimal(portText, 65535, port))
        return false;
    address.sin_port = htons(std::uint16_t(port));
    auto const wire = Wire(r);
    Request decoded;
    if (!Decode(wire, r.body, r.defeatAt, [](std::uint32_t) { return true; }, decoded) || !(decoded == r))
        return false;
    std::string const body = "{\"boot_id\":\"" + r.boot + "\",\"character_guid\":" + std::to_string(r.body) +
                             ",\"lease_id\":\"" + r.lease + "\",\"wire\":\"" + wire + "\"}";
    std::string const request = "POST /soul/life/dungeon-loot/native-current HTTP/1.1\r\nHost: " + std::string(ip) +
                                "\r\nAuthorization: Bearer " + secret +
                                "\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: " +
                                std::to_string(body.size()) + "\r\n\r\n" + body;
    struct OwnedSocket
    {
        int fd;
        ~OwnedSocket()
        {
            if (fd >= 0)
                close(fd);
        }
    } sock{ ::socket(AF_INET, SOCK_STREAM, 0) };
    if (sock.fd < 0 || fcntl(sock.fd, F_SETFL, O_NONBLOCK) < 0)
        return false;
#ifdef SO_NOSIGPIPE
    int noSignal = 1;
    if (setsockopt(sock.fd, SOL_SOCKET, SO_NOSIGPIPE, &noSignal, sizeof(noSignal)))
        return false;
#endif
    using Clock = std::chrono::steady_clock;
    auto const deadline = Clock::now() + std::chrono::milliseconds(50);
    auto wait = [&](short events) {
        for (;;)
        {
            auto const left = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - Clock::now()).count();
            if (left <= 0)
                return false;
            pollfd item{ sock.fd, events, 0 };
            auto const result = poll(&item, 1, int(left));
            if (result < 0 && errno == EINTR)
                continue;
            return result > 0 && !(item.revents & POLLNVAL) && bool(item.revents & (events | POLLHUP | POLLERR));
        }
    };
    if (connect(sock.fd, reinterpret_cast<sockaddr*>(&address), sizeof(address)) < 0)
    {
        if (errno != EINPROGRESS || !wait(POLLOUT))
            return false;
        int error = 0;
        socklen_t size = sizeof(error);
        if (getsockopt(sock.fd, SOL_SOCKET, SO_ERROR, &error, &size) || error)
            return false;
    }
    std::size_t sent = 0;
    while (sent < request.size())
    {
        if (!wait(POLLOUT))
            return false;
#ifdef MSG_NOSIGNAL
        auto const n = send(sock.fd, request.data() + sent, request.size() - sent, MSG_NOSIGNAL);
#else
        auto const n = send(sock.fd, request.data() + sent, request.size() - sent, 0);
#endif
        if (n < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK))
            continue;
        if (n <= 0)
            return false;
        sent += std::size_t(n);
    }
    std::string response;
    char buffer[1024];
    for (;;)
    {
        if (!wait(POLLIN))
            return false;
        auto const n = recv(sock.fd, buffer, sizeof(buffer), 0);
        if (n < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK))
            continue;
        if (n < 0)
            return false;
        if (n == 0)
            break;
        response.append(buffer, std::size_t(n));
        if (response.size() > 4096)
            return false;
    }
    if (Clock::now() >= deadline || response.compare(0, 13, "HTTP/1.1 200 ") != 0)
        return false;
    auto const separator = response.find("\r\n\r\n");
    return separator != std::string::npos &&
           response.substr(separator + 4) == "{\"current\":true,\"native_execution_observed\":false}";
}
} // namespace AiMmoDungeonLoot
