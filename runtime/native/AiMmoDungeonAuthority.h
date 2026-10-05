#pragma once
#include "AiMmoSoulAuthority.h"
#include <array>
#include <set>

// Per-Player, owner-thread-only preparation authority. This state alone never
// queues content, approves a proposal or certifies instance/boss/loot progress.
namespace AiMmoDungeonAuthority
{
struct Member
{
    uint32_t body = 0, role = 0;
    uint64_t generation = 0;
    std::string lease;
    bool operator==(Member const& other) const
    { return body == other.body && role == other.role && generation == other.generation && lease == other.lease; }
};
struct Request
{
    std::string run, dispatch, boot;
    uint32_t body = 0, dungeon = 0, map = 0, team = 0;
    uint64_t expires = 0;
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
template<class Selected>
bool Valid(Request const& r, uint64_t now, Selected selected)
{
    if (!AiMmoSoulAuthority::ValidId(r.run) || !AiMmoSoulAuthority::ValidId(r.dispatch) ||
        !AiMmoSoulAuthority::ValidId(r.boot) || r.dungeon != 6 || r.map != 36 || r.team > 1 ||
        !r.body || r.expires <= now || r.expires - now > 300000) return false;
    std::set<std::string> leases;
    unsigned tanks = 0, healers = 0, damage = 0, owners = 0;
    uint32_t previous = 0;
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
    virtual bool Publish(Request const&, uint64_t, bool packetQueued) = 0;
    virtual void Withdraw(Request const&) noexcept = 0;
};
class Ledger
{
    Observer* observer = nullptr;
    std::set<std::string> usedLeases, usedRuns, usedDispatches;
    Request request;
    uint64_t admittedAt = 0;
    enum class State { Idle, Admitted, Consumed, Revoked } state = State::Idle;
    Member const* Owner() const
    {
        for (auto const& member : request.roster) if (member.body == request.body) return &member;
        return nullptr;
    }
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
    bool Admit(Request const& r, uint64_t now, uint32_t body, uint64_t generation, std::string const& boot,
        bool nativeReady, Selected selected)
    {
        // A finite expired or replaced native session cannot occupy the slot
        // forever, but none of its consumed identities are released for replay.
        if ((state == State::Admitted || state == State::Consumed) && !Current(now, generation, boot))
        { if (observer) observer->Withdraw(request); state = State::Revoked; }
        if (state == State::Admitted || state == State::Consumed || !nativeReady || boot != r.boot ||
            body != r.body || !Valid(r, now, selected) || usedRuns.size() >= 128 || usedRuns.count(r.run) ||
            usedDispatches.count(r.dispatch)) return false;
        Member const* owner = nullptr;
        for (auto const& member : r.roster) if (member.body == r.body) owner = &member;
        if (!owner || owner->generation != generation || usedLeases.count(owner->lease)) return false;
        if (observer && !observer->Publish(r, now, false)) return false;
        usedRuns.insert(r.run); usedDispatches.insert(r.dispatch); usedLeases.insert(owner->lease);
        request = r; admittedAt = now; state = State::Admitted;
        return true;
    }
    bool Current(uint64_t now, uint64_t generation, std::string const& boot) const
    {
        auto const* owner = Owner();
        return (state == State::Admitted || state == State::Consumed) && owner &&
            now >= admittedAt && now < request.expires && generation == owner->generation && boot == request.boot;
    }
    // Callback must durably reserve this exact run/dispatch/owner lease before
    // returning true. Failure, including uncertain partial persistence, burns
    // local authority. A new process must still reject its durable marker.
    template<class ReserveOnce>
    bool Consume(Request const& exact, uint64_t now, uint32_t body, uint64_t generation, std::string const& boot,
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
    bool Revoke(std::string const& lease, uint64_t generation)
    {
        auto const* owner = Owner();
        if (!owner || owner->lease != lease || owner->generation != generation ||
            (state != State::Admitted && state != State::Consumed)) return false;
        if (observer) observer->Withdraw(request);
        state = State::Revoked; return true;
    }
    bool RefreshNative(uint64_t now, uint64_t generation, std::string const& boot, bool ready, bool packetQueued = false)
    {
        if (!ready || !Current(now, generation, boot) ||
            (packetQueued && state != State::Consumed) || (observer && !observer->Publish(request, now, packetQueued)))
        { if (observer) observer->Withdraw(request); state = State::Revoked; return false; }
        return true;
    }
    Request const& Binding() const { return request; }
};
}
