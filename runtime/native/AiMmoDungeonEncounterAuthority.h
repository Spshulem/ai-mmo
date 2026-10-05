#pragma once
#include "AiMmoSoulAuthority.h"
#include <algorithm>
#include <array>
#include <map>
#include <set>

// Separate from queue preparation. Integration must first atomically verify
// five persisted independent Luna approvals; neither membership nor this
// ledger originates consent. This contract does not start a combat motor.
namespace AiMmoDungeonEncounterAuthority
{
struct Member
{
    uint32_t body = 0, role = 0;
    uint64_t nativeGeneration = 0, actorGeneration = 0;
    std::string lease;
    bool operator==(Member const& b) const
    { return body == b.body && role == b.role && nativeGeneration == b.nativeGeneration &&
        actorGeneration == b.actorGeneration && lease == b.lease; }
};
struct Request
{
    std::string run, dispatch, boot;
    uint32_t body = 0, dungeon = 0, map = 0, instance = 0, group = 0, phase = 0, targetPhase = 0, targetEntry = 0;
    uint64_t targetGuid = 0, expires = 0;
    std::array<Member, 5> roster{};
};
inline bool SameEncounter(Request const& a, Request const& b)
{
    return a.run == b.run && a.dispatch == b.dispatch && a.boot == b.boot && a.dungeon == b.dungeon &&
        a.map == b.map && a.instance == b.instance && a.group == b.group && a.phase == b.phase &&
        a.targetPhase == b.targetPhase && a.targetEntry == b.targetEntry && a.targetGuid == b.targetGuid && a.expires == b.expires && a.roster == b.roster;
}
inline bool Exact(Request const& a, Request const& b) { return a.body == b.body && SameEncounter(a, b); }
template<class Selected>
bool Valid(Request const& r, uint64_t now, Selected selected)
{
    if (!AiMmoSoulAuthority::ValidId(r.run) || !AiMmoSoulAuthority::ValidId(r.dispatch) ||
        !AiMmoSoulAuthority::ValidId(r.boot) || !r.body || r.dungeon != 6 || r.map != 36 ||
        !r.instance || !r.group || !r.phase || !r.targetPhase || !(r.phase & r.targetPhase) || !r.targetEntry || !r.targetGuid ||
        r.expires <= now || r.expires - now > 120000) return false;
    std::set<std::string> leases;
    uint32_t previous = 0;
    unsigned owners = 0, tanks = 0, healers = 0, damage = 0;
    for (auto const& m : r.roster)
    {
        if (m.body <= previous || !selected(m.body) || !m.nativeGeneration ||
            !AiMmoSoulAuthority::ValidId(m.lease) || !leases.insert(m.lease).second) return false;
        previous = m.body; owners += m.body == r.body;
        if (m.role == 2) ++tanks;
        else if (m.role == 4) ++healers;
        else if (m.role == 8) ++damage;
        else return false;
    }
    return owners == 1 && tanks == 1 && healers == 1 && damage == 3;
}
// A value copied by the owning Player thread from its current native objects.
// Never publish another Player's snapshot or retain object pointers here.
struct Snapshot
{
    uint32_t body = 0, role = 0, map = 0, instance = 0, group = 0, phase = 0, targetPhase = 0, targetEntry = 0;
    uint64_t nativeGeneration = 0, actorGeneration = 0, targetGuid = 0;
    std::string boot;
    std::array<uint32_t, 5> roster{};
    bool ready = false; // own alive/session/cohort plus exact native target eligibility
};
inline bool Matches(Request const& r, Snapshot const& s)
{
    if (!s.ready || s.body != r.body || s.boot != r.boot || s.map != r.map || s.instance != r.instance ||
        s.group != r.group || s.phase != r.phase || s.targetPhase != r.targetPhase || s.targetEntry != r.targetEntry || s.targetGuid != r.targetGuid)
        return false;
    bool owner = false;
    for (unsigned i = 0; i < 5; ++i)
    {
        auto const& m = r.roster[i];
        if (s.roster[i] != m.body) return false;
        if (m.body == s.body) owner = m.role == s.role && m.nativeGeneration == s.nativeGeneration &&
            m.actorGeneration == s.actorGeneration;
    }
    return owner;
}
class Observer
{
public:
    virtual ~Observer() = default;
    virtual bool Publish(Request const&, uint64_t now, bool consumed) = 0;
    virtual void Withdraw(Request const&) noexcept = 0;
    virtual bool Allows(Request const&, uint64_t now) = 0;
};
// Five distinct owners publish their own live binding. A shared request is
// insufficient; all five must have consumed their durable one-shot dispatch.
class Gate final : public Observer
{
    struct Record { Request request; uint64_t observed; bool consumed; };
    std::mutex mutex;
    std::map<uint32_t, Record> records;
    std::set<std::string> retired;
    std::string boot;
    bool saturated = false;
    bool (*selected)(uint32_t);
    void Retire(std::string const& run) noexcept
    {
        try { if (!retired.count(run)) { if (retired.size() >= 12800) saturated = true; else retired.insert(run); } }
        catch (...) { saturated = true; }
    }
public:
    explicit Gate(bool (*cohort)(uint32_t)) : selected(cohort) {}
    bool BindBoot(std::string const& current)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!AiMmoSoulAuthority::ValidId(current)) return false;
        if (current != boot) { boot = current; records.clear(); retired.clear(); saturated = false; }
        return true;
    }
    bool Publish(Request const& r, uint64_t now, bool consumed) override
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!selected || saturated || r.boot != boot || retired.count(r.run) || !Valid(r, now, selected)) return false;
        auto found = records.find(r.body);
        if (found != records.end())
        {
            if (!Exact(found->second.request, r) || now < found->second.observed)
            { Retire(found->second.request.run); records.erase(found); return false; }
            found->second = {r, now, consumed || found->second.consumed}; return true;
        }
        if (records.size() >= 100) return false;
        records.emplace(r.body, Record{r, now, consumed}); return true;
    }
    void Withdraw(Request const& r) noexcept override
    {
        std::lock_guard<std::mutex> lock(mutex);
        auto found = records.find(r.body);
        if (found == records.end() || !Exact(found->second.request, r)) return;
        Retire(r.run); records.erase(found);
    }
    bool Allows(Request const& r, uint64_t now) override
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!selected || saturated || r.boot != boot || retired.count(r.run) || !Valid(r, now, selected)) return false;
        for (auto const& m : r.roster)
        {
            auto found = records.find(m.body);
            if (found == records.end() || found->second.request.body != m.body ||
                !SameEncounter(found->second.request, r) || !found->second.consumed ||
                now < found->second.observed || now - found->second.observed > 5000) return false;
        }
        return true;
    }
};
// Owner-thread only. Observer must outlive this ledger. Replay identities stay
// burned on cancellation, uncertain persistence and expiry, never renewed.
class Ledger
{
    Observer& observer;
    Request request;
    std::set<std::string> runs, dispatches, leases;
    enum class State { Idle, Admitted, Consumed, Revoked } state = State::Idle;
    uint64_t admitted = 0;
    Member const* Owner() const
    { for (auto const& m : request.roster) if (m.body == request.body) return &m; return nullptr; }
    void Stop() noexcept { observer.Withdraw(request); state = State::Revoked; }
public:
    explicit Ledger(Observer& gate) : observer(gate) {}
    Ledger(Ledger const&) = delete;
    Ledger& operator=(Ledger const&) = delete;
    ~Ledger() { if (state == State::Admitted || state == State::Consumed) Stop(); }
    template<class Selected>
    bool Admit(Request const& r, Snapshot const& s, uint64_t now, Selected selected)
    {
        if ((state == State::Admitted || state == State::Consumed) &&
            (now < admitted || now >= request.expires || !Matches(request, s))) Stop();
        if (state == State::Admitted || state == State::Consumed || !Valid(r, now, selected) || !Matches(r, s) ||
            runs.size() >= 128 || runs.count(r.run) || dispatches.count(r.dispatch)) return false;
        auto owner = std::find_if(r.roster.begin(), r.roster.end(), [&](Member const& m){ return m.body == r.body; });
        if (owner == r.roster.end() || leases.count(owner->lease)) return false;
        // Burn before publishing. Allocation failure must not publish authority.
        runs.insert(r.run); dispatches.insert(r.dispatch); leases.insert(owner->lease);
        if (!observer.Publish(r, now, false)) return false;
        request = r; admitted = now; state = State::Admitted; return true;
    }
    bool Refresh(Snapshot const& s, uint64_t now)
    {
        if ((state != State::Admitted && state != State::Consumed) || now < admitted || now >= request.expires ||
            !Matches(request, s) || !observer.Publish(request, now, state == State::Consumed))
        { Stop(); return false; }
        return true;
    }
    template<class ReserveOnce>
    bool Consume(Request const& r, Snapshot const& s, uint64_t now, ReserveOnce reserveOnce)
    {
        if (state != State::Admitted || !Exact(request, r)) return false;
        if (!Refresh(s, now)) return false;
        // Durable callback must reject this owner/run/dispatch/lease after a
        // process restart. A failed or throwing callback cannot be retried.
        state = State::Revoked;
        try {
            if (!reserveOnce(request, *Owner()) || !observer.Publish(request, now, true))
            { Stop(); return false; }
        } catch (...) { Stop(); throw; }
        state = State::Consumed; return true;
    }
    bool Revoke(Request const& exact)
    {
        if (!Exact(request, exact) || (state != State::Admitted && state != State::Consumed)) return false;
        Stop(); return true;
    }
    // Eventual motor entry must use this, not only a cached Gate result. Own
    // facts are checked synchronously and all five live owners must still allow.
    bool Allows(Request const& exact, Snapshot const& s, uint64_t now)
    {
        return state == State::Consumed && Exact(request, exact) && Refresh(s, now) && observer.Allows(request, now);
    }
};
}
