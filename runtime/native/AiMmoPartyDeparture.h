#pragma once
#include "AiMmoSoulAuthority.h"
#include <set>
#include <cmath>

namespace AiMmoPartyDeparture
{
struct Request
{
    std::string lease, boot;
    uint32_t body = 0, group = 0, map = 0, instance = 0, phase = 0, members = 0;
    uint64_t generation = 0, expires = 0;
    bool travel = false;
    uint32_t destinationMap = 0;
    float x = 0, y = 0, z = 0, orientation = 0;
};
// Per native PlayerbotAI lifetime; never a reusable GUID-keyed authority cache.
class Ledger
{
    std::set<std::string> consumed;
public:
    Request request;
    std::string phase = "idle", reason;
    uint64_t admittedAt = 0, departedAt = 0;
    uint32_t membersAfter = 0;
    bool ownRemoved = false, peersRetained = false;
    std::set<uint32_t> retainedPeers;
    uint32_t arrivedMap = 0, arrivedInstance = 0;
    float arrivedX = 0, arrivedY = 0, arrivedZ = 0;
    bool deserterApplied = false;
    bool CanAdmit(Request const& r, uint64_t now) const
    {
        return phase != "admitted" && consumed.size() < 128 && !consumed.count(r.lease) &&
            AiMmoSoulAuthority::ValidId(r.lease) && AiMmoSoulAuthority::ValidId(r.boot) &&
            r.body && r.group && r.phase && r.generation && r.members >= 3 && r.members <= 40 &&
            r.expires > now && r.expires - now <= 30000 &&
            (!r.travel || (std::isfinite(r.x) && std::isfinite(r.y) && std::isfinite(r.z) && std::isfinite(r.orientation)));
    }
    bool Admit(Request const& r, uint64_t now)
    {
        if (!CanAdmit(r, now)) return false;
        consumed.insert(r.lease); request = r; admittedAt = now; departedAt = 0; membersAfter = 0;
        ownRemoved = peersRetained = deserterApplied = false; retainedPeers.clear();
        arrivedMap = arrivedInstance = 0; arrivedX = arrivedY = arrivedZ = 0;
        reason.clear(); phase = "admitted"; return true;
    }
    void Finish(uint64_t now, uint64_t generation, uint32_t map, uint32_t instance, uint32_t phaseMask,
        bool removed, bool retained, uint32_t after, float x = 0, float y = 0, float z = 0, bool deserter = false)
    {
        if (phase != "admitted") return;
        departedAt = now; membersAfter = after; ownRemoved = removed; peersRetained = retained;
        arrivedMap = map; arrivedInstance = instance; arrivedX = x; arrivedY = y; arrivedZ = z; deserterApplied = deserter;
        bool arrival = request.travel
            ? map == request.destinationMap && instance == 0 && std::isfinite(x) && std::isfinite(y) && std::isfinite(z) &&
                std::pow(x-request.x,2)+std::pow(y-request.y,2)+std::pow(z-request.z,2) <= 4
            : map == request.map && instance == request.instance;
        bool complete = now >= admittedAt && now < request.expires && generation == request.generation &&
            arrival && phaseMask == request.phase &&
            removed && retained && after >= 2 && after + 1 == request.members;
        phase = complete ? "completed" : "failed";
        reason = complete ? "native_self_departure" : "native_self_departure_unconfirmed";
    }
};
}
