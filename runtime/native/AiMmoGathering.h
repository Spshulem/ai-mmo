#pragma once
#include <cstdint>
#include <chrono>
#include <set>
#include <string>
#include <vector>

namespace AiMmoGathering
{
inline uint64_t Now()
{
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
}
struct Request
{
    std::string id;
    uint64_t node = 0, generation = 0, expires = 0;
    uint32_t spawn = 0, entry = 0, map = 0, phase = 0, skill = 0, spell = 0;
    bool operator==(Request const& r) const
    {
        return id == r.id && node == r.node && generation == r.generation && expires == r.expires &&
            spawn == r.spawn && entry == r.entry && map == r.map && phase == r.phase && skill == r.skill && spell == r.spell;
    }
};
struct Acquisition { uint32_t item, count; uint64_t itemGuid, at; };
class Ledger
{
    std::set<std::string> seen;
public:
    Request request;
    std::string phase = "idle", reason;
    uint64_t admitted = 0, castAt = 0;
    unsigned segments = 0, lootAttempts = 0;
    std::vector<Acquisition> acquired;
    bool Active() const { return phase == "walking" || phase == "casting" || phase == "looting"; }
    bool Current(uint64_t now, uint64_t generation, uint32_t map, uint32_t phaseMask) const
    {
        return Active() && now >= admitted && now < request.expires && generation == request.generation &&
            map == request.map && phaseMask == request.phase;
    }
    bool Admit(Request const& r, uint64_t now, bool ready)
    {
        if (!ready || Active() || seen.size() >= 128 || seen.count(r.id) || r.id.empty() || !r.node ||
            !r.spawn || !r.entry || !r.generation || !r.phase || r.expires <= now || r.expires - now > 120000 ||
            !((r.skill == 182 && r.spell == 2366) || (r.skill == 186 && r.spell == 2575))) return false;
        seen.insert(r.id); request = r; admitted = now; castAt = 0; segments = lootAttempts = 0;
        acquired.clear(); reason.clear(); phase = "walking"; return true;
    }
    void Fail(std::string const& why) { if (Active()) { phase = "failed"; reason = why; } }
    // Called only after native StoreNewItem succeeded, while the exact resource
    // remains the player's loot source. A spell, open window or count delta is
    // not acquisition evidence. Never turn an expired/terminal receipt into success.
    bool Acquired(uint64_t now, uint64_t generation, uint32_t map, uint32_t phaseMask,
        uint64_t source, uint32_t item, uint32_t count, uint64_t itemGuid)
    {
        if (!Current(now, generation, map, phaseMask) || phase != "looting" || source != request.node ||
            !item || !count || !itemGuid || acquired.size() >= 16) return false;
        acquired.push_back({item, count, itemGuid, now}); return true;
    }
    bool Finish()
    {
        if (phase != "looting" || acquired.empty()) return false;
        phase = "completed"; reason = "native_resource_inventory_acquisition"; return true;
    }
};
}
