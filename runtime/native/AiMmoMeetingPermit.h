#pragma once
#include "AiMmoRendezvous.h"
#include <mutex>
#include <unordered_map>

namespace AiMmoRendezvous
{
// Capability only: grant never installs movement. Actor/body identity, pair,
// destination and expiry are immutable. Durable claims survive process restart.
struct MeetingPermit
{
    std::string operation;
    uint32_t first = 0, second = 0, spawn = 0;
    uintptr_t firstBody = 0, secondBody = 0;
    uint64_t expires = 0;
    bool Same(MeetingPermit const& p) const
    {
        return operation == p.operation && first == p.first && second == p.second &&
            spawn == p.spawn && firstBody == p.firstBody && secondBody == p.secondBody && expires == p.expires;
    }
    bool Actor(uint32_t actor, uintptr_t body) const
    { return (actor == first && body == firstBody) || (actor == second && body == secondBody); }
};
class MeetingPermits
{
    std::mutex mutex;
    std::unordered_map<uint32_t, MeetingPermit> actors;
public:
    enum class GrantResult { Rejected, Duplicate, Granted };
    template<class Claim> GrantResult Grant(MeetingPermit const& p, uint64_t now, Claim claim)
    {
        if (!Uuid(p.operation) || !p.first || !p.second || p.first == p.second || !p.spawn ||
            !p.firstBody || !p.secondBody || p.firstBody == p.secondBody || !now ||
            p.expires <= now || p.expires - now > 300000) return GrantResult::Rejected;
        std::lock_guard<std::mutex> lock(mutex);
        auto a = actors.find(p.first), b = actors.find(p.second);
        if (a != actors.end() && b != actors.end() && a->second.Same(p) && b->second.Same(p)) return GrantResult::Duplicate;
        for (auto it : {a, b})
            if (it != actors.end() && (it->second.expires > now || it->second.operation == p.operation)) return GrantResult::Rejected;
        if (actors.size() + (a == actors.end()) + (b == actors.end()) > 2000) return GrantResult::Rejected;
        // Claim BEFORE replacing the old scope. An uncertain crash cannot grant
        // the same operation again; old on-disk tombstones are never removed.
        if (!claim()) return GrantResult::Rejected;
        actors[p.first] = p; actors[p.second] = p;
        return GrantResult::Granted;
    }
    bool HasActor(uint32_t actor)
    { std::lock_guard<std::mutex> lock(mutex); return actors.count(actor) != 0; }
    bool Allows(uint32_t actor, uintptr_t body, std::string const& operation, uint32_t spawn, uint64_t now, bool execution)
    {
        std::lock_guard<std::mutex> lock(mutex);
        auto it = actors.find(actor);
        return it != actors.end() && it->second.Actor(actor, body) && it->second.operation == operation &&
            it->second.spawn == spawn && (!execution || (now && now < it->second.expires));
    }
};
inline MeetingPermits& MeetingPermitRegistry() { static MeetingPermits registry; return registry; }
}
