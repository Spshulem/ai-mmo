// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulGatheringCore - engine-free part of the F11 gathering family. Port of
// the 3.3.5 realm's runtime/native/AiMmoGathering.h (the per-login lease ledger),
// AiMmoGatheringObservation.h (ResourceRequirement) and the load gate of
// AiMmoGatheringNative.h (AiMmoQuestActivity::LoadReady + LoadLimit). No
// TrinityCore includes: tests/gathering.test.cpp builds it standalone.
//
// Classic data on WoW Forever (Lock.db2, SpellEffect.db2) differs from 3.3.5:
//   - herb / ore nodes are still chests (GAMEOBJECT_TYPE_CHEST) with a skill lock,
//     but the copper, tin and silver vein locks (38, 39, 41) carry a second case,
//     a LOCK_KEY_ITEM alternative (item 872). A gathering spell never opens a
//     lock through its item case (Spell::CanOpenLock matches only the skill case
//     of its own lock type), so that alternative is not part of the gathering
//     requirement. Spell keys and unknown key types still fail closed, as on 3.3.5.
//   - the gathering spell is not a constant (3.3.5 hard-coded 2366 / 2575): the
//     engine takes the body's own known spell with an OPEN_LOCK effect for the
//     node's lock type (lowest id; 2366 / 2575 whenever the body knows them).

#pragma once

#include <algorithm>
#include <cstdint>
#include <optional>
#include <set>
#include <string>
#include <vector>

namespace AiSoul::Gathering
{

// SkillLine ids of Herbalism and Mining (TrinityCore SKILL_HERBALISM / SKILL_MINING, static_assert'ed in
// AiSoulGathering.cpp). Same skill lines on Classic as on 3.3.5.
constexpr std::uint32_t kHerbalism = 182;
constexpr std::uint32_t kMining    = 186;

constexpr std::uint64_t kMaxLeaseMs      = 120000;   // ExecuteSoulGathering: expiry - now <= 120 s
constexpr unsigned      kMaxSegments     = 16;
constexpr std::uint64_t kLootWindowMs    = 15000;
constexpr unsigned      kMaxLootSlots    = 16;
constexpr std::size_t   kMaxSeen         = 128;
constexpr std::size_t   kMaxAcquisitions = 16;
constexpr float         kObserveYards    = 80.0f;
constexpr unsigned      kObserveProbes   = 20;       // E.gathering_observations: the first 20 objects in range

struct Request
{
    std::string   id;
    std::uint64_t node = 0, generation = 0, expires = 0, spawn = 0;
    std::uint32_t entry = 0, map = 0, phase = 0, skill = 0, spell = 0;
    bool operator==(Request const& r) const
    {
        return id == r.id && node == r.node && generation == r.generation && expires == r.expires &&
            spawn == r.spawn && entry == r.entry && map == r.map && phase == r.phase && skill == r.skill && spell == r.spell;
    }
};

struct Acquisition { std::uint32_t item, count; std::uint64_t itemGuid, at; };

// AiMmoGathering::Ledger, one per body login (3.3.5: Player::soulGathering). The generation is the body's native
// generation (PlayerbotV2 BotAI serial on Forever, the soul chat ledger generation on 3.3.5).
class Ledger
{
    std::set<std::string> seen;
public:
    Request request;
    std::string phase = "idle", reason;
    std::uint64_t admitted = 0, castAt = 0;
    unsigned segments = 0, lootAttempts = 0;
    std::vector<Acquisition> acquired;
    bool Active() const { return phase == "walking" || phase == "casting" || phase == "looting"; }
    bool Current(std::uint64_t now, std::uint64_t generation, std::uint32_t map, std::uint32_t phaseMask) const
    {
        return Active() && now >= admitted && now < request.expires && generation == request.generation &&
            map == request.map && phaseMask == request.phase;
    }
    bool Admit(Request const& r, std::uint64_t now, bool ready)
    {
        if (!ready || Active() || seen.size() >= kMaxSeen || seen.count(r.id) || r.id.empty() || !r.node ||
            !r.spawn || !r.entry || !r.generation || !r.phase || r.expires <= now || r.expires - now > kMaxLeaseMs ||
            (r.skill != kHerbalism && r.skill != kMining) || !r.spell) return false;
        seen.insert(r.id); request = r; admitted = now; castAt = 0; segments = lootAttempts = 0;
        acquired.clear(); reason.clear(); phase = "walking"; return true;
    }
    void Fail(std::string const& why) { if (Active()) { phase = "failed"; reason = why; } }
    // Called only after native StoreNewItem succeeded, while the exact resource
    // remains the player's loot source. A spell, open window or count delta is
    // not acquisition evidence. Never turn an expired/terminal receipt into success.
    bool Acquired(std::uint64_t now, std::uint64_t generation, std::uint32_t map, std::uint32_t phaseMask,
        std::uint64_t source, std::uint32_t item, std::uint32_t count, std::uint64_t itemGuid)
    {
        if (!Current(now, generation, map, phaseMask) || phase != "looting" || source != request.node ||
            !item || !count || !itemGuid || acquired.size() >= kMaxAcquisitions) return false;
        acquired.push_back({item, count, itemGuid, now}); return true;
    }
    bool Finish()
    {
        if (phase != "looting" || acquired.empty()) return false;
        phase = "completed"; reason = "native_resource_inventory_acquisition"; return true;
    }
};

struct Requirement
{
    std::uint32_t skill = 0, value = 0;
    std::vector<std::uint32_t> lockTypes;   // the lock types of its skill cases (the OPEN_LOCK MiscValue a spell needs)
};

// AiMmoGatheringObservation::ResourceRequirement. Describe only ordinary herb/mining locks: every skill case must be
// one gathering skill; spell keys and unknown key types fail closed. Item-key alternatives (Classic vein locks) are
// skipped (see the header comment).
template<class Lock, class SkillForLock>
std::optional<Requirement> ResourceRequirement(Lock const* lock, unsigned caseCount, unsigned skillKey, unsigned itemKey,
    SkillForLock skillForLock)
{
    if (!lock) return std::nullopt;
    std::optional<Requirement> result;
    for (unsigned i = 0; i < caseCount; ++i)
    {
        unsigned const type = lock->Type[i];
        if (!type || type == itemKey) continue;
        if (type != skillKey) return std::nullopt;
        unsigned const lockType = static_cast<unsigned>(lock->Index[i]);
        unsigned const skill = skillForLock(lockType);
        if (skill != kHerbalism && skill != kMining) return std::nullopt;
        if (result && result->skill != skill) return std::nullopt;
        if (!result) result = Requirement{skill, std::uint32_t(lock->Skill[i]), {}};
        else result->value = std::max(result->value, std::uint32_t(lock->Skill[i]));
        if (std::find(result->lockTypes.begin(), result->lockTypes.end(), lockType) == result->lockTypes.end())
            result->lockTypes.push_back(lockType);
    }
    return result;
}

// The gathering spell for a requirement: the lowest known spell id among `known` (spell id -> lock types its
// OPEN_LOCK effects open). 0 = the body knows none.
inline std::uint32_t GatherSpell(Requirement const& req, std::vector<std::pair<std::uint32_t, std::vector<std::uint32_t>>> const& known)
{
    std::uint32_t best = 0;
    for (auto const& [spell, opens] : known)
    {
        bool fits = false;
        for (std::uint32_t t : opens)
            fits = fits || std::find(req.lockTypes.begin(), req.lockTypes.end(), t) != req.lockTypes.end();
        if (fits && spell && (!best || spell < best)) best = spell;
    }
    return best;
}

// AiMmoQuestActivity::LoadLimit(AI_MMO_CONTINUOUS_SOUL_EXECUTION_MAX_TICK_MS): a decimal 200..500, else 325.
inline std::uint64_t LoadLimit(char const* config)
{
    std::uint64_t value = 0;
    if (!config) return 325;
    std::string const v(config);
    if (v.empty() || v.size() > 16 || (v.size() > 1 && v[0] == '0')) return 325;
    for (char c : v)
    {
        if (c < '0' || c > '9' || value > (500 - static_cast<unsigned>(c - '0')) / 10) return 325;
        value = value * 10 + static_cast<unsigned>(c - '0');
    }
    return value <= 500 && value >= 200 ? value : 325;
}

inline bool LoadReady(std::uint64_t last, std::uint64_t p95, std::uint64_t limit)
{
    return last > 0 && p95 > 0 && last <= limit && p95 <= limit;
}

// gathering_nodes reader row (sidecar soul-runtime/gathering.ts GatheringObservationSchema).
struct Node
{
    std::uint64_t node_guid = 0, spawn_id = 0, native_generation = 0;
    std::uint32_t entry = 0, map_id = 0, phase_mask = 0, actor_phase_mask = 0;
    std::uint32_t skill_id = 0, required_skill = 0, skill_value = 0, spell_id = 0;
    float distance_yards = 0;
    bool execution_available = false;
};

// The fence of one node (the keys 12_continuous_gathering.lua node() re-finds the approved resource by, plus its
// execution availability): recomputed by the gather lease for its params.spawn_id.
inline std::string Snapshot(Node const& n)
{
    return "gather|node=" + std::to_string(n.node_guid) + "|spawn=" + std::to_string(n.spawn_id) +
        "|entry=" + std::to_string(n.entry) + "|map=" + std::to_string(n.map_id) + "|phase=" + std::to_string(n.phase_mask) +
        "|actor_phase=" + std::to_string(n.actor_phase_mask) + "|native=" + std::to_string(n.native_generation) +
        "|skill=" + std::to_string(n.skill_id) + "|spell=" + std::to_string(n.spell_id) +
        "|required=" + std::to_string(n.required_skill) + "|available=" + (n.execution_available ? "1" : "0");
}

inline std::string UnavailableSnapshot(std::uint64_t spawn)
{
    return "gather|spawn=" + std::to_string(spawn) + "|unavailable";
}

} // namespace AiSoul::Gathering
