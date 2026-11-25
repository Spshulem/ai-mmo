// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulRendezvousCore - the engine-free pieces of F16 meetings and rendezvous
// (docs/ADAPTER_PROTOCOL_V2.md, "F16 meetings and rendezvous").
//
// Ported from the 3.3.5 realm's runtime/native/AiMmoRendezvous.h (load gate, uuid,
// cancellation tombstone, the actor-owned travel leg, the travel schedule gate),
// AiMmoMeetingSite.h (shared site) and AiMmoMeetingPermit.h (the meeting permit
// registry), plus the ground-route cursor of AiMmoRendezvousTarget::AdvanceWaypoint.
//
// Forever differences (see AiSoulRendezvous.cpp):
//   - a permit's body identity is the adapter's login generation of that guid (3.3.5:
//     the Player pointer), so a relog never inherits a permit;
//   - phase compatibility is decided by the engine (PhaseShift::CanSee against the
//     spawn's DB phase shift) and passed in as one flag instead of a phase-mask AND;
//   - the flying branch of the waypoint controller is gone: Classic has no flying
//     mounts, every rendezvous leg is ground travel.
//
// No TrinityCore includes: tests/rendezvous.test.cpp builds this standalone.

#pragma once

#include <charconv>
#include <cmath>
#include <cstdint>
#include <functional>
#include <limits>
#include <mutex>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace AiSoul::Rendezvous
{

/** Leg and permit horizon (AiMmoRendezvous: five minutes). */
constexpr std::uint32_t kLegMaxMs = 300000;
/** Arrival envelope around the meeting point. */
constexpr float kArrivalYards = 5.0f;
/** A waiting leg ends this long after arrival. */
constexpr std::uint32_t kWaitMs = 30000;
/** A travelling leg with no 2 yd improvement for this long is stalled. */
constexpr std::uint32_t kStallMs = 90000;
/** Readiness and site observations reject meetings farther than this. */
constexpr float kMaxSiteYards = 5000.0f;

// Admission and execution share the same bounded load policy. A missing sample
// is not evidence of spare capacity. This never authorizes an actor by itself.
inline bool LoadReady(std::uint32_t lastWorldTickMs, std::uint32_t percentile95WorldTickMs)
{
    return lastWorldTickMs > 0 && percentile95WorldTickMs > 0 && lastWorldTickMs <= 200 && percentile95WorldTickMs <= 200;
}

inline bool Uuid(std::string_view value)
{
    if (value.size() != 36)
        return false;
    for (std::size_t i = 0; i < value.size(); ++i)
    {
        bool const dash = i == 8 || i == 13 || i == 18 || i == 23;
        if (dash ? value[i] != '-' : !((value[i] >= '0' && value[i] <= '9') || (value[i] >= 'a' && value[i] <= 'f')))
            return false;
    }
    return true;
}

/** A positive decimal uint32 with no sign, space or suffix (AiMmoRendezvous::Number). */
inline bool Number(std::string_view value, std::uint32_t& result)
{
    if (value.empty() || value.size() > 10)
        return false;
    auto parsed = std::from_chars(value.data(), value.data() + value.size(), result);
    return parsed.ec == std::errc{} && parsed.ptr == value.data() + value.size() && result;
}

/** The trial's two configured actors (AI_MMO_RENDEZVOUS_FIRST_GUID / _SECOND_GUID). */
inline bool Selected(char const* first, char const* second, std::uint64_t actor)
{
    std::uint32_t a = 0, b = 0;
    return first && second && Number(first, a) && Number(second, b) && a != b && (actor == a || actor == b);
}

// One configured operation per actor lifetime. Tombstones precede cancellation
// side effects and fence delayed native commands, including an uninstalled leg.
struct Cancellation
{
    std::string operation;
    std::uint32_t spawn = 0, checked = 0;
    bool Matches(std::string const& id, std::uint32_t place) const { return !operation.empty() && operation == id && spawn == place; }
    bool CanRecord(std::string const& id, std::uint32_t place) const { return Uuid(id) && place && (operation.empty() || Matches(id, place)); }
    bool Record(std::string const& id, std::uint32_t place, std::uint32_t now)
    {
        if (!CanRecord(id, place))
            return false;
        if (operation.empty())
        {
            operation = id;
            spawn = place;
            checked = now;
        }
        return true;
    }
};

struct Leg
{
    enum class State { Unstarted, Traveling, Waiting, WaitExpired, Stalled, Expired, Interrupted };
    State state = State::Unstarted;
    std::uint32_t started = 0, progress = 0;
    std::uint32_t arrived = 0;
    std::uint32_t checked = 0;
    float best = 0;
    bool Active() const { return state == State::Traveling || state == State::Waiting; }
    bool Terminal() const
    {
        return state == State::WaitExpired || state == State::Stalled || state == State::Expired || state == State::Interrupted;
    }
    void CheckOwnership(std::uint32_t now, bool authorized, bool ownsDestination)
    {
        if ((state == State::Traveling || state == State::Waiting) && (!authorized || !ownsDestination))
        {
            checked = now;
            state = State::Interrupted;
        }
    }
    bool AllowsActivity(std::uint32_t now, bool authorized, bool eligible, bool ownsDestination, std::uint32_t lastWorldTickMs,
        std::uint32_t percentile95WorldTickMs) const
    {
        if (!authorized || !eligible || !ownsDestination || !LoadReady(lastWorldTickMs, percentile95WorldTickMs) ||
            std::uint32_t(now - started) >= kLegMaxMs)
            return false;
        return state == State::Traveling || (state == State::Waiting && std::uint32_t(now - arrived) < kWaitMs);
    }
    bool Start(std::uint32_t now, float distance)
    {
        if (state != State::Unstarted || !std::isfinite(distance) || distance < 0 || distance > kMaxSiteYards)
            return false;
        started = progress = checked = now;
        best = distance;
        state = State::Traveling;
        return true;
    }
    State Pause(std::uint32_t now)
    {
        if (state != State::Traveling && state != State::Waiting)
            return state;
        checked = now;
        if (std::uint32_t(now - started) >= kLegMaxMs)
            state = State::Expired;
        else if (state == State::Traveling)
            progress = now;
        else
            arrived = now;
        return state;
    }
    State Observe(std::uint32_t now, float distance, bool eligible)
    {
        if (state != State::Traveling && state != State::Waiting)
            return state;
        checked = now;
        if (!eligible || !std::isfinite(distance) || distance < 0)
            state = State::Interrupted;
        else if (std::uint32_t(now - started) >= kLegMaxMs)
            state = State::Expired;
        else if (state == State::Waiting)
        {
            if (distance > kArrivalYards)
                state = State::Interrupted;
            else if (std::uint32_t(now - arrived) >= kWaitMs)
                state = State::WaitExpired;
        }
        else if (distance <= kArrivalYards)
        {
            arrived = now;
            state = State::Waiting;
        }
        else if (best - distance >= 2)
        {
            best = distance;
            progress = now;
        }
        else if (std::uint32_t(now - progress) >= kStallMs)
            state = State::Stalled;
        return state;
    }
    char const* Name() const
    {
        switch (state)
        {
            case State::Unstarted:   return "unstarted";
            case State::Traveling:   return "traveling";
            case State::Waiting:     return "waiting";
            case State::WaitExpired: return "wait_expired";
            case State::Stalled:     return "stalled";
            case State::Expired:     return "expired";
            case State::Interrupted: return "interrupted";
        }
        return "invalid";
    }
};

// Pure action-selection gate (the 3.3.5 travel strategy's rendezvous schedule): only a
// travelling, eligible, owned leg under a ready load moves. It never mutates the leg.
inline bool ShouldScheduleTravel(Leg::State state, bool eligible, bool targetOwned, bool loadReady, bool activityAllowed)
{
    return state == Leg::State::Traveling && eligible && targetOwned && loadReady && activityAllowed;
}

// ---------- meeting site ----------------------------------------------------------

struct SitePoint
{
    std::uint32_t map;
    double x, y, z;
};

/**
 * AiMmoMeetingSite::SharedSite: both actors react at least neutral to the site's faction, share its map and its phase
 * (`sharedPhase`: the engine's phase visibility of the spawn for both bodies; 3.3.5 ANDed the three phase masks) and
 * stand within 5000 yd of it.
 */
inline bool SharedSite(SitePoint const& a, SitePoint const& b, SitePoint const& site, bool sharedPhase, bool friendlyA, bool friendlyB)
{
    auto finite = [](SitePoint const& p) { return std::isfinite(p.x) && std::isfinite(p.y) && std::isfinite(p.z); };
    auto distance = [&](SitePoint const& p) { return std::hypot(std::hypot(p.x - site.x, p.y - site.y), p.z - site.z); };
    return friendlyA && friendlyB && sharedPhase && finite(a) && finite(b) && finite(site) && a.map == site.map && b.map == site.map &&
           distance(a) <= kMaxSiteYards && distance(b) <= kMaxSiteYards;
}

// ---------- meeting permits -----------------------------------------------------------

// Capability only: grant never installs movement. Actor/body identity, pair,
// destination and expiry are immutable. Durable claims survive process restart.
struct MeetingPermit
{
    std::string operation;
    std::uint64_t first = 0, second = 0;
    std::uint32_t spawn = 0;
    std::uint64_t firstBody = 0, secondBody = 0;   // the login generation of each guid (3.3.5: the Player pointer)
    std::uint64_t expires = 0;
    bool Same(MeetingPermit const& p) const
    {
        return operation == p.operation && first == p.first && second == p.second && spawn == p.spawn && firstBody == p.firstBody &&
               secondBody == p.secondBody && expires == p.expires;
    }
    bool Actor(std::uint64_t actor, std::uint64_t body) const
    {
        return (actor == first && body == firstBody) || (actor == second && body == secondBody);
    }
};

class MeetingPermits
{
    std::mutex mutex;
    std::unordered_map<std::uint64_t, MeetingPermit> actors;

public:
    enum class GrantResult { Rejected, Duplicate, Granted };
    template <class Claim>
    GrantResult Grant(MeetingPermit const& p, std::uint64_t now, Claim claim)
    {
        if (!Uuid(p.operation) || !p.first || !p.second || p.first == p.second || !p.spawn || !p.firstBody || !p.secondBody ||
            p.firstBody == p.secondBody || !now || p.expires <= now || p.expires - now > kLegMaxMs)
            return GrantResult::Rejected;
        std::lock_guard<std::mutex> lock(mutex);
        auto a = actors.find(p.first), b = actors.find(p.second);
        if (a != actors.end() && b != actors.end() && a->second.Same(p) && b->second.Same(p))
            return GrantResult::Duplicate;
        for (auto it : { a, b })
            if (it != actors.end() && (it->second.expires > now || it->second.operation == p.operation))
                return GrantResult::Rejected;
        if (actors.size() + (a == actors.end()) + (b == actors.end()) > 2000)
            return GrantResult::Rejected;
        // Claim BEFORE replacing the old scope. An uncertain crash cannot grant
        // the same operation again; old on-disk tombstones are never removed.
        if (!claim())
            return GrantResult::Rejected;
        actors[p.first] = p;
        actors[p.second] = p;
        return GrantResult::Granted;
    }
    bool HasActor(std::uint64_t actor)
    {
        std::lock_guard<std::mutex> lock(mutex);
        return actors.count(actor) != 0;
    }
    bool Allows(std::uint64_t actor, std::uint64_t body, std::string const& operation, std::uint32_t spawn, std::uint64_t now, bool execution)
    {
        std::lock_guard<std::mutex> lock(mutex);
        auto it = actors.find(actor);
        return it != actors.end() && it->second.Actor(actor, body) && it->second.operation == operation && it->second.spawn == spawn &&
               (!execution || (now && now < it->second.expires));
    }
};

inline MeetingPermits& MeetingPermitRegistry()
{
    static MeetingPermits registry;
    return registry;
}

// ---------- the ground route cursor (AdvanceWaypoint) -------------------------------------

/**
 * The next waypoint of a walking-only route (AiMmoRendezvousTarget::AdvanceWaypoint's travel-graph branch). `cursor`
 * advances to the nearest remaining node, then to the farthest node at most 75 yd ahead that is at least 2 yd away, or
 * to the next node when it is within 200 yd. Returns the selected index (and moves `cursor` there), or route.size()
 * when the route is empty.
 */
template <class Point>
std::size_t SelectWaypoint(std::vector<Point> const& route, std::size_t& cursor, std::function<float(Point const&)> const& distanceTo)
{
    if (route.empty())
        return route.size();
    std::size_t closest = cursor;
    float closestDistance = std::numeric_limits<float>::max();
    for (std::size_t i = cursor; i < route.size(); ++i)
    {
        float const distance = distanceTo(route[i]);
        if (std::isfinite(distance) && distance < closestDistance)
        {
            closest = i;
            closestDistance = distance;
        }
    }
    cursor = closest;
    std::size_t selected = closest;
    for (std::size_t i = closest; i < route.size(); ++i)
    {
        float const distance = distanceTo(route[i]);
        if (!std::isfinite(distance) || distance > 75.0f)
            break;
        if (distance >= 2.0f)
            selected = i;
    }
    if (selected == closest && selected + 1 < route.size() && distanceTo(route[selected + 1]) <= 200.0f)
        ++selected;
    if (selected < route.size())
        cursor = selected;
    return selected;
}

} // namespace AiSoul::Rendezvous
