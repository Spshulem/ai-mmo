#pragma once
#include <charconv>
#include <cmath>
#include <cstdint>
#include <string>
#include <string_view>

namespace AiMmoRendezvous
{
// Admission and execution share the same bounded load policy. A missing sample
// is not evidence of spare capacity. This never authorizes an actor by itself.
inline bool LoadReady(uint32_t lastWorldTickMs, uint32_t percentile95WorldTickMs)
{
    return lastWorldTickMs > 0 && percentile95WorldTickMs > 0 &&
        lastWorldTickMs <= 200 && percentile95WorldTickMs <= 200;
}
inline bool Uuid(std::string_view value)
{
    if (value.size() != 36) return false;
    for (size_t i = 0; i < value.size(); ++i)
    {
        bool const dash = i == 8 || i == 13 || i == 18 || i == 23;
        if (dash ? value[i] != '-' : !((value[i] >= '0' && value[i] <= '9') || (value[i] >= 'a' && value[i] <= 'f')))
            return false;
    }
    return true;
}
inline bool Number(std::string_view value, uint32_t& result)
{
    if (value.empty() || value.size() > 10) return false;
    auto parsed = std::from_chars(value.data(), value.data() + value.size(), result);
    return parsed.ec == std::errc{} && parsed.ptr == value.data() + value.size() && result;
}
struct Command { std::string operation; uint32_t spawn = 0; };
// One configured operation per actor lifetime. Tombstones precede cancellation
// side effects and fence delayed native commands, including an uninstalled leg.
struct Cancellation
{
    std::string operation;
    uint32_t spawn = 0, checked = 0;
    bool Matches(std::string const& id, uint32_t place) const
    { return !operation.empty() && operation == id && spawn == place; }
    bool CanRecord(std::string const& id, uint32_t place) const
    { return Uuid(id) && place && (operation.empty() || Matches(id, place)); }
    bool Record(std::string const& id, uint32_t place, uint32_t now)
    {
        if (!CanRecord(id, place)) return false;
        if (operation.empty()) { operation = id; spawn = place; checked = now; }
        return true;
    }
};
// In-memory, one-shot resumption authority. The quest log is never modified.
struct SoloPause
{
    uint32_t quest = 0;
    bool Capture(uint32_t id, bool unowned)
    {
        if (quest || !id || !unowned) return false;
        quest = id;
        return true;
    }
    uint32_t Finish(bool ownsSelection, bool eligible, bool incomplete)
    {
        uint32_t const resume = ownsSelection && eligible && incomplete ? quest : 0;
        quest = 0;
        return resume;
    }
};
inline bool Parse(std::string_view text, Command& command)
{
    constexpr std::string_view prefix = "go rendezvous ";
    if (text.substr(0, prefix.size()) != prefix) return false;
    auto rest = text.substr(prefix.size());
    if (rest.size() < 38 || rest[36] != ' ' || !Uuid(rest.substr(0, 36))) return false;
    uint32_t spawn = 0;
    if (!Number(rest.substr(37), spawn)) return false;
    command = {std::string(rest.substr(0, 36)), spawn};
    return true;
}
inline bool Selected(char const* first, char const* second, uint32_t actor)
{
    uint32_t a = 0, b = 0;
    return first && second && Number(first, a) && Number(second, b) && a != b && (actor == a || actor == b);
}
struct Leg
{
    enum class State { Unstarted, Traveling, Waiting, WaitExpired, Stalled, Expired, Interrupted };
    State state = State::Unstarted;
    uint32_t started = 0, progress = 0;
    uint32_t arrived = 0;
    uint32_t checked = 0;
    float best = 0;
    bool Active() const
    { return state == State::Traveling || state == State::Waiting; }
    bool Terminal() const
    {
        return state == State::WaitExpired || state == State::Stalled ||
            state == State::Expired || state == State::Interrupted;
    }
    void CheckOwnership(uint32_t now, bool authorized, bool ownsDestination)
    {
        if ((state == State::Traveling || state == State::Waiting) && (!authorized || !ownsDestination))
        {
            checked = now;
            state = State::Interrupted;
        }
    }
    bool AllowsActivity(uint32_t now, bool authorized, bool eligible, bool ownsDestination,
        uint32_t lastWorldTickMs, uint32_t percentile95WorldTickMs) const
    {
        if (!authorized || !eligible || !ownsDestination ||
            !LoadReady(lastWorldTickMs, percentile95WorldTickMs) || uint32_t(now - started) >= 300000)
            return false;
        return state == State::Traveling || (state == State::Waiting && uint32_t(now - arrived) < 30000);
    }
    bool Start(uint32_t now, float distance)
    {
        if (state != State::Unstarted || !std::isfinite(distance) || distance < 0 || distance > 5000) return false;
        started = progress = checked = now; best = distance; state = State::Traveling; return true;
    }
    State Pause(uint32_t now)
    {
        if (state != State::Traveling && state != State::Waiting) return state;
        checked = now;
        if (uint32_t(now - started) >= 300000) state = State::Expired;
        else if (state == State::Traveling) progress = now;
        else arrived = now;
        return state;
    }
    State Observe(uint32_t now, float distance, bool eligible)
    {
        if (state != State::Traveling && state != State::Waiting) return state;
        checked = now;
        if (!eligible || !std::isfinite(distance) || distance < 0) state = State::Interrupted;
        else if (uint32_t(now - started) >= 300000) state = State::Expired;
        else if (state == State::Waiting)
        {
            if (distance > 5) state = State::Interrupted;
            else if (uint32_t(now - arrived) >= 30000) state = State::WaitExpired;
        }
        else if (distance <= 5) { arrived = now; state = State::Waiting; }
        else if (best - distance >= 2) { best = distance; progress = now; }
        else if (uint32_t(now - progress) >= 90000) state = State::Stalled;
        return state;
    }
    char const* Name() const
    {
        switch (state)
        {
            case State::Unstarted: return "unstarted";
            case State::Traveling: return "traveling";
            case State::Waiting: return "waiting";
            case State::WaitExpired: return "wait_expired";
            case State::Stalled: return "stalled";
            case State::Expired: return "expired";
            case State::Interrupted: return "interrupted";
        }
        return "invalid";
    }
};

// Pure action-selection gate shared by the normal Playerbots strategy path and
// its fixture. It does not execute an action, inspect Lua state, or mutate a
// rendezvous. The caller must supply fresh native eligibility and ownership.
inline bool ShouldScheduleTravel(Leg::State state, bool eligible, bool targetOwned,
    bool loadReady, bool activityAllowed)
{
    return state == Leg::State::Traveling && eligible && targetOwned && loadReady && activityAllowed;
}
}
