#ifndef AI_MMO_CONTINUOUS_DUEL_H
#define AI_MMO_CONTINUOUS_DUEL_H
#include "AiMmoSoulAuthority.h"
#include <chrono>
#include <set>

namespace AiMmoContinuousDuel
{
inline bool Enabled()
{
    auto const* value = std::getenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED");
    return value && std::string(value) == "1";
}
// Exact certified fixed-cohort size: AI_MMO_FIXED_COHORT_SIZE (1..100, default
// 100). An invalid value yields 0, which no non-empty cohort can match.
inline std::size_t FixedCohortSize()
{
    auto const* raw = std::getenv("AI_MMO_FIXED_COHORT_SIZE");
    std::string text = raw ? raw : "";
    if (text.empty()) return 100;
    if (text.size() > 3) return 0;
    std::size_t value = 0;
    for (char c : text) { if (c < '0' || c > '9') return 0; value = value * 10 + std::size_t(c - '0'); }
    return value >= 1 && value <= 100 ? value : 0;
}
inline std::set<uint32_t> Cohort(char const* value)
{
        std::set<uint32_t> result;
        std::string text = value ? value : "";
        if (text.empty() || text.size() > 1100) return result;
        uint64_t number = 0; bool digit = false;
        for (char c : text + ",")
        {
            if (c >= '0' && c <= '9')
            {
                number = number * 10 + (c - '0'); digit = true;
                if (number > 0xffffffffULL) return std::set<uint32_t>{};
            }
            else if (c == ',' && digit && number && result.insert(uint32_t(number)).second)
            { number = 0; digit = false; }
            else return std::set<uint32_t>{};
        }
        return result.size() == FixedCohortSize() ? result : std::set<uint32_t>{};
}
inline bool Selected(uint32_t guid)
{
    static std::set<uint32_t> const cohort = Cohort(std::getenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS"));
    return cohort.count(guid) != 0;
}
inline std::mutex bootMutex;
inline std::string currentBoot;
inline bool BindBoot(std::string const& boot)
{
    if (!AiMmoSoulAuthority::ValidId(boot)) return false;
    std::lock_guard<std::mutex> lock(bootMutex); currentBoot = boot; return true;
}
inline bool BootMatches(std::string const& boot)
{
    std::lock_guard<std::mutex> lock(bootMutex); return !boot.empty() && boot == currentBoot;
}
inline uint64_t Now()
{
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
}
struct Request
{
    std::string pair, lease, peerLease, boot;
    uint32_t body = 0, peer = 0, map = 0, phase = 0, peerPhase = 0;
    uint64_t generation = 0, peerGeneration = 0, expires = 0;
};
class Ledger
{
    std::set<std::string> seen;
public:
    Request request;
    std::string phase = "idle", reason;
    uint64_t admittedAt = 0, requestedAt = 0, startedAt = 0, endedAt = 0, arbiter = 0;
    uint64_t startedSteady = 0; // Observation fence; never grants combat authority.
    uint32_t winner = 0;
    int endType = -1;
    bool damageFinish = false, castAttempted = false, acceptanceAttempted = false;
    bool Active() const { return phase == "admitted" || phase == "requested" || phase == "started"; }
    bool CanAdmit(Request const& r, uint64_t now, bool ready) const
    {
        return ready && !Active() && seen.size() < 128 && !seen.count(r.lease) &&
            AiMmoSoulAuthority::ValidId(r.pair) && AiMmoSoulAuthority::ValidId(r.lease) &&
            AiMmoSoulAuthority::ValidId(r.peerLease) && AiMmoSoulAuthority::ValidId(r.boot) && r.lease != r.peerLease &&
            r.body && r.peer && r.body != r.peer && r.generation && r.peerGeneration && r.phase && r.peerPhase &&
            (r.phase & r.peerPhase) && r.expires > now && r.expires - now <= 120000;
    }
    bool Admit(Request const& r, uint64_t now, bool ready)
    {
        if (!CanAdmit(r, now, ready)) return false;
        seen.insert(r.lease); request = r; admittedAt = now;
        requestedAt = startedAt = startedSteady = endedAt = arbiter = 0; winner = 0; endType = -1;
        damageFinish = castAttempted = acceptanceAttempted = false; reason.clear(); phase = "admitted";
        return true;
    }
    bool Current(uint64_t now, uint64_t generation, uint32_t map, uint32_t phaseMask) const
    {
        return Active() && now >= admittedAt && now < request.expires && generation == request.generation &&
            map == request.map && phaseMask == request.phase;
    }
    void Fail(uint64_t now, char const* why)
    {
        if (!Active()) return;
        phase = "failed"; reason = why; endedAt = now;
    }
};
inline bool Reciprocal(Request const& a, Request const& b)
{
    return a.pair == b.pair && a.boot == b.boot && a.lease == b.peerLease && b.lease == a.peerLease &&
        a.body == b.peer && b.body == a.peer && a.generation == b.peerGeneration && b.generation == a.peerGeneration &&
        a.map == b.map && a.phase == b.peerPhase && b.phase == a.peerPhase && a.expires == b.expires;
}
inline bool CurrentPair(Ledger const& a, Ledger const& b, uint64_t now, uint64_t ag, uint64_t bg,
    uint32_t am, uint32_t bm, uint32_t ap, uint32_t bp)
{
    return Reciprocal(a.request, b.request) && a.Current(now, ag, am, ap) && b.Current(now, bg, bm, bp);
}
// Called only from the actual native request, start and duel-end sites. A cast,
// acceptance opcode, queue attempt or Lua event cannot synthesize these facts.
inline void RequestedPair(Ledger& a, Ledger& b, uint64_t now, uint64_t flag)
{
    if (!flag || !Reciprocal(a.request, b.request) || a.phase != "admitted" || b.phase != "admitted" ||
        now < a.admittedAt || now < b.admittedAt || now >= a.request.expires || now >= b.request.expires) return;
    a.arbiter = b.arbiter = flag; a.requestedAt = b.requestedAt = now; a.phase = b.phase = "requested";
}
inline void StartedPair(Ledger& a, Ledger& b, uint64_t now)
{
    if (!Reciprocal(a.request, b.request) || a.phase != "requested" || b.phase != "requested" ||
        !a.arbiter || a.arbiter != b.arbiter || now < a.requestedAt || now < b.requestedAt ||
        now >= a.request.expires || now >= b.request.expires) return;
    a.startedAt = b.startedAt = now; a.phase = b.phase = "started";
    a.startedSteady = b.startedSteady = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count();
}
inline void EndPair(Ledger& a, Ledger& b, uint64_t now, int type, uint32_t winner)
{
    if (!Reciprocal(a.request, b.request) || !a.Active() || !b.Active()) return;
    if (now < a.admittedAt || now < b.admittedAt || now >= a.request.expires || now >= b.request.expires)
    { a.Fail(now, "native_duel_lease_expired"); b.Fail(now, "native_duel_lease_expired"); return; }
    bool const fought = type == 1 && a.phase == "started" && b.phase == "started" &&
        a.damageFinish && b.damageFinish && (winner == a.request.body || winner == b.request.body);
    a.endType = b.endType = type; a.endedAt = b.endedAt = now; a.winner = b.winner = type == 0 ? 0 : winner;
    a.phase = b.phase = fought ? "completed" : "failed";
    a.reason = b.reason = fought ? "native_duel_damage_win" : type == 2 ? "native_duel_fled" :
        type == 1 ? "native_duel_forfeit_or_unproven_damage" : "native_duel_interrupted";
}
}
#endif
