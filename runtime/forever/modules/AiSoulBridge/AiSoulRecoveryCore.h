// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulRecoveryCore - engine-free part of the F19 recovery family (instance
// recovery by hearthstone, walking instance exit). Port of the 3.3.5 realm's
// runtime/native/AiMmoInstanceExit.h, AiMmoInstanceExitNative.h (Drive) and
// AiMmoRecoveryLua.h (ReadSoulRecovery), with the completion predicates of
// lua/scripts/12_continuous_recovery.lua (R.drive). No TrinityCore includes:
// tests/soul-recovery.test.cpp builds it standalone.

#pragma once

#include <algorithm>
#include <array>
#include <cstdint>
#include <optional>
#include <string>

namespace AiSoul::Recovery
{

constexpr std::uint32_t kHearthstoneItem      = 6948;   // same item and spell on Classic
constexpr std::uint32_t kHearthstoneSpell     = 8690;
constexpr std::uint64_t kReturnHomeMaxMs      = 60000;  // ExecuteSoulRecovery: expiry - now <= 60 s
constexpr std::uint64_t kLeaveInstanceMaxMs   = 300000; // ExecuteSoulExit: expiry - now <= 300 s
constexpr float         kAtHomeYards          = 20.0f;
constexpr std::uint64_t kExitNoProgressMs     = 60000;
constexpr std::uint64_t kExitCrossingMs       = 10000;
constexpr unsigned      kExitMaxSegments      = 32;
constexpr float         kExitProgressYards    = 2.0f;

// 3.3.5 AiMmoInstanceExitNative.h LoadReady: the last world tick <= 1000 ms and
// the 95th percentile of recent ticks <= 1500 ms. TrinityCore master keeps no
// percentile, so the adapter feeds the last 500 world-tick diffs here (the
// AzerothCore UpdateTime table size).
class WorldTickWindow
{
public:
    static constexpr std::size_t kSize = 500;

    void Add(std::uint32_t diffMs)
    {
        samples_[next_] = diffMs;
        next_ = (next_ + 1) % kSize;
        count_ = std::min(count_ + 1, kSize);
        last_ = diffMs;
    }

    std::uint32_t Last() const { return last_; }

    std::uint32_t Percentile(unsigned p) const
    {
        if (!count_)
            return 0;
        std::array<std::uint32_t, kSize> sorted{};
        std::copy(samples_.begin(), samples_.begin() + count_, sorted.begin());
        std::sort(sorted.begin(), sorted.begin() + count_);
        std::size_t const idx = std::min<std::size_t>(count_ - 1, (count_ * std::min(p, 100u)) / 100);
        return sorted[idx];
    }

    bool LoadReady() const
    {
        std::uint32_t const p95 = Percentile(95);
        return last_ > 0 && last_ <= 1000 && p95 > 0 && p95 <= 1500;
    }

private:
    std::array<std::uint32_t, kSize> samples_{};
    std::size_t   next_  = 0;
    std::size_t   count_ = 0;
    std::uint32_t last_  = 0;
};

// recovery_state reader fields (sidecar soul-runtime/recovery.ts RecoveryObservationSchema).
struct Exit
{
    std::uint32_t trigger_id = 0;
    std::uint32_t destination_map_id = 0;
    float         distance_yards = 0.0f;
};

struct ExitReceipt
{
    std::string   lease_id;
    std::string   phase;   // walking | crossing | completed | failed
    std::uint32_t trigger_id = 0;
    std::uint32_t destination_map_id = 0;
};

struct State
{
    std::uint32_t map_id = 0;
    std::uint32_t instance_id = 0;
    std::uint32_t generation = 0;
    std::uint32_t home_map_id = 0;
    std::uint64_t native_generation = 0;
    bool          in_dungeon = false;
    bool          grouped = false;
    bool          can_return_home = false;
    bool          at_home = false;
    std::optional<Exit>        exit;
    std::optional<ExitReceipt> exit_receipt;
};

/** Canonical fence string. The lease adapters fence the facts their 3.3.5 dispatch rechecked (R.claim). */
inline std::string Snapshot(State const& s, std::string const& adapter)
{
    std::string out = "recovery|map=" + std::to_string(s.map_id) + "|instance=" + std::to_string(s.instance_id) +
                      "|home=" + std::to_string(s.home_map_id) + "|native=" + std::to_string(s.native_generation) +
                      "|dungeon=" + (s.in_dungeon ? "1" : "0") + "|grouped=" + (s.grouped ? "1" : "0");
    if (adapter != "leave_instance")
        out += std::string("|can_return_home=") + (s.can_return_home ? "1" : "0");
    if (adapter != "return_home")
        out += "|exit=" + (s.exit ? std::to_string(s.exit->trigger_id) + ">" + std::to_string(s.exit->destination_map_id) : std::string("0"));
    return out;
}

// R.drive completion, return_home: issued, not failed, out of the dungeon, no instance, ungrouped, at home on the home map.
inline bool ReturnHomeCompleted(State const& s, std::uint32_t originHomeMap)
{
    return !s.in_dungeon && s.instance_id == 0 && !s.grouped && s.at_home && s.map_id == originHomeMap;
}

// R.drive completion, leave_instance: the exit receipt of this lease completed through the planned trigger, the body
// stands on the destination map, out of any instance and ungrouped.
inline bool LeaveInstanceCompleted(State const& s, std::string const& leaseId, std::uint32_t trigger, std::uint32_t destination)
{
    bool const arrived = s.exit_receipt && s.exit_receipt->lease_id == leaseId && s.exit_receipt->phase == "completed" &&
                         s.exit_receipt->trigger_id == trigger && s.map_id == destination;
    return arrived && !s.in_dungeon && s.instance_id == 0 && !s.grouped;
}

// ---------- the walking exit motor (AiMmoInstanceExit::Lease + Drive) ----------

struct ExitLease
{
    std::string   id;
    std::string   phase = "idle";
    std::uint32_t map = 0, instance = 0, trigger = 0, destination = 0;
    std::uint64_t native_generation = 0, expires = 0, progress_at = 0, trigger_at = 0;
    float         x = 0, y = 0, z = 0;
    unsigned      segments = 0;

    bool Active() const { return phase == "walking" || phase == "crossing"; }
    bool Current(std::uint64_t now, std::uint32_t curMap, std::uint32_t curInstance, std::uint64_t curNative) const
    {
        return Active() && now < expires && map == curMap && instance == curInstance && native_generation == curNative;
    }
};

// One look at the body for Drive. All engine reads happen before the call.
struct ExitView
{
    std::uint64_t now = 0;
    std::uint64_t native_generation = 0;
    bool          safe = false;          // Safe(): alive, out of combat, ungrouped, no duel/trade/flight/BG, no other hold
    bool          teleporting = false;
    std::uint32_t map = 0;
    std::uint32_t instance = 0;
    bool          trigger_valid = false; // the area trigger and its teleport still lead from lease.map to lease.destination
    bool          in_trigger = false;
    float         x = 0, y = 0, z = 0;
    bool          moving = false;
};

enum class ExitAction : std::uint8_t
{
    Idle,      // not active (finished or never started)
    Wait,      // teleport in flight or walking: nothing to do this look
    Cross,     // stop and send the area trigger
    Segment,   // compute the next path segment and walk it
    Failed,    // phase became failed: stop the body
    Completed, // phase became completed
};

/** The 3.3.5 Drive() state machine, minus the engine calls. Mutates `lease` exactly as Drive did. */
inline ExitAction DriveStep(ExitLease& lease, ExitView const& v)
{
    if (!lease.Active())
        return ExitAction::Idle;
    auto fail = [&] { lease.phase = "failed"; return ExitAction::Failed; };
    if (v.now >= lease.expires || v.native_generation != lease.native_generation || !v.safe)
        return fail();
    if (lease.phase == "crossing" && !v.teleporting && v.map == lease.destination && v.instance == 0)
    {
        lease.phase = "completed";
        return ExitAction::Completed;
    }
    if (v.teleporting)
        return ExitAction::Wait;
    if (!lease.Current(v.now, v.map, v.instance, v.native_generation))
        return fail();
    if (!v.trigger_valid)
        return fail();
    if (lease.phase == "crossing")
        return v.now - lease.trigger_at > kExitCrossingMs ? fail() : ExitAction::Wait;
    if (v.in_trigger)
    {
        lease.phase = "crossing";
        lease.trigger_at = v.now;
        return ExitAction::Cross;   // only the later map transition is completion
    }
    float const dx = v.x - lease.x, dy = v.y - lease.y, dz = v.z - lease.z;
    if (dx * dx + dy * dy + dz * dz > kExitProgressYards * kExitProgressYards)
    {
        lease.x = v.x; lease.y = v.y; lease.z = v.z;
        lease.progress_at = v.now;
    }
    if (v.now - lease.progress_at > kExitNoProgressMs)
        return fail();
    if (!v.moving)
    {
        if (++lease.segments > kExitMaxSegments)
            return fail();
        return ExitAction::Segment;
    }
    return ExitAction::Wait;
}

} // namespace AiSoul::Recovery
