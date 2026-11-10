// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulPartyCore - engine-free part of the F20 party family: one approved
// self-departure (port of runtime/native/AiMmoPartyDeparture.h) and the bounded
// human-party absence (runtime/native/AiMmoPartyAbsence.h). No TrinityCore
// includes: tests/soul-party.test.cpp builds it standalone.

#pragma once

#include <cmath>
#include <cstdint>
#include <set>
#include <string>

namespace AiSoul::Party
{

constexpr std::uint64_t kDepartureMaxMs = 30000;
constexpr std::uint64_t kAbsenceSeconds = 300;
constexpr std::uint64_t kAbsenceRetrySeconds = 30;

inline bool ValidId(std::string const& id)
{
    // Canonical UUID text, as AiMmoSoulAuthority::ValidId accepts.
    if (id.size() != 36)
        return false;
    for (std::size_t i = 0; i < id.size(); ++i)
    {
        char const c = id[i];
        bool const dash = i == 8 || i == 13 || i == 18 || i == 23;
        if (dash ? c != '-' : !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')))
            return false;
    }
    return true;
}

struct Request
{
    std::string   lease, boot;
    std::uint32_t body = 0, group = 0, map = 0, instance = 0, phase = 0, members = 0;
    std::uint64_t generation = 0, expires = 0;   // generation: the native (BotAI) generation
    bool          travel = false;
    std::uint32_t destinationMap = 0;
    float         x = 0, y = 0, z = 0, orientation = 0;
};

// Per bot body; never a reusable guid-keyed authority cache.
class Ledger
{
    std::set<std::string> consumed;

public:
    Request       request;
    std::string   phase = "idle", reason;
    std::uint64_t admittedAt = 0, departedAt = 0;
    std::uint32_t membersAfter = 0;
    bool          ownRemoved = false, peersRetained = false;
    std::set<std::uint32_t> retainedPeers;
    std::uint32_t arrivedMap = 0, arrivedInstance = 0;
    float         arrivedX = 0, arrivedY = 0, arrivedZ = 0;
    bool          deserterApplied = false;

    bool CanAdmit(Request const& r, std::uint64_t now) const
    {
        // Forever: phase is the body's lowest phase id, 0 when unphased (3.3.5 sent a non-zero phase mask).
        return phase != "admitted" && consumed.size() < 128 && !consumed.count(r.lease) && ValidId(r.lease) &&
               ValidId(r.boot) && r.body && r.group && r.generation && r.members >= 3 && r.members <= 40 &&
               r.expires > now && r.expires - now <= kDepartureMaxMs &&
               (!r.travel || (std::isfinite(r.x) && std::isfinite(r.y) && std::isfinite(r.z) && std::isfinite(r.orientation)));
    }

    bool Admit(Request const& r, std::uint64_t now)
    {
        if (!CanAdmit(r, now))
            return false;
        consumed.insert(r.lease);
        request = r;
        admittedAt = now;
        departedAt = 0;
        membersAfter = 0;
        ownRemoved = peersRetained = deserterApplied = false;
        retainedPeers.clear();
        arrivedMap = arrivedInstance = 0;
        arrivedX = arrivedY = arrivedZ = 0;
        reason.clear();
        phase = "admitted";
        return true;
    }

    void Finish(std::uint64_t now, std::uint64_t generation, std::uint32_t map, std::uint32_t instance, std::uint32_t phaseId,
                bool removed, bool retained, std::uint32_t after, float x = 0, float y = 0, float z = 0, bool deserter = false)
    {
        if (phase != "admitted")
            return;
        departedAt = now;
        membersAfter = after;
        ownRemoved = removed;
        peersRetained = retained;
        arrivedMap = map;
        arrivedInstance = instance;
        arrivedX = x;
        arrivedY = y;
        arrivedZ = z;
        deserterApplied = deserter;
        bool const arrival = request.travel
            ? map == request.destinationMap && instance == 0 && std::isfinite(x) && std::isfinite(y) && std::isfinite(z) &&
                  std::pow(x - request.x, 2) + std::pow(y - request.y, 2) + std::pow(z - request.z, 2) <= 4
            : map == request.map && instance == request.instance;
        bool const complete = now >= admittedAt && now < request.expires && generation == request.generation && arrival &&
                              phaseId == request.phase && removed && retained && after >= 2 && after + 1 == request.members;
        phase = complete ? "completed" : "failed";
        reason = complete ? "native_self_departure" : "native_self_departure_unconfirmed";
    }
};

// Monotonic seconds, scoped to one native party. Never infer absence from distance: a human in another zone still owns
// a live group commitment.
struct Absence
{
    std::uint64_t party = 0;
    std::uint64_t started = 0;
    std::uint64_t retryAt = 0;
    bool          waiting = false;

    bool Update(std::uint64_t group, std::uint64_t now, bool eligible, bool hasHuman, bool humanOnline, bool safeToLeave)
    {
        if (!eligible || !group || !hasHuman || humanOnline)
        {
            *this = {};
            return false;
        }
        if (!waiting || party != group || now < started)
        {
            party = group;
            started = now;
            retryAt = 0;
            waiting = true;
        }
        if (!safeToLeave || now - started < kAbsenceSeconds || now < retryAt)
            return false;
        // Native session delivery can be delayed. Retry a leave request at most once every 30 seconds.
        retryAt = now + kAbsenceRetrySeconds;
        return true;
    }
};

} // namespace AiSoul::Party
