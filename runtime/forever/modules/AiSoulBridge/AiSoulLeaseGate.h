// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulLeaseGate - the AiSoulBridge side of the PlayerbotV2 soul lease
// (runtime/forever/patches/0005-playerbot-v2-soul-lease.patch, Bot/SoulLease.h).
//
// A family's lease adapter takes the body's external commitment slot for the
// lifetime of its native lease, so PlayerbotV2's autonomous rules of the held
// classes stay quiet while the adapter drives the body through Playerbot::API:
//
//   class MyLease : public AiSoul::SoulHeldLease {
//       AdmitResult Admit(LeaseCall const& c, std::string const& params) override {
//           if (auto denied = TakeHold(c, SoulClass::kLeaseDefault | SoulClass::kMotor))
//               return *denied;                       // native_denied, native_reason soul_lease_held / ...
//           ...                                       // drive the body through Playerbot::API
//       }
//       std::optional<LeaseOutcome> Poll(LeaseCall const& c) override {
//           ... if (done) return Terminal("completed", "reason", receipt);   // releases the hold
//       }
//       void Cancel(LeaseCall const& c, std::string const&) override { DropHold(); ... }
//   };
//
// One holder per body (a second lease on a held body is denied), and a new
// login is a new PlayerbotV2 BotAI with an empty slot, so a hold never outlives
// the body. The standing fence (adapter.config soul_fence) suppresses objective
// choice on every unleased soul-mapped bot, the PlayerbotV2 counterpart of the
// 3.3.5 realm's `rpg do quest fence`.
//
// World thread only (lease callbacks, adapter.config, OnWorldUpdate).

#pragma once

#include "AiSoulLeases.h"

#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <unordered_set>

class Player;

namespace AiSoul
{

// Mirrors Playerbot::SoulLease::Class (static_assert'ed in AiSoulLeaseGate.cpp).
namespace SoulClass
{
constexpr std::uint32_t kQuest        = 1u << 0;
constexpr std::uint32_t kGrind        = 1u << 1;
constexpr std::uint32_t kLoot         = 1u << 2;
constexpr std::uint32_t kGather       = 1u << 3;
constexpr std::uint32_t kErrand       = 1u << 4;
constexpr std::uint32_t kSocial       = 1u << 5;
constexpr std::uint32_t kQueue        = 1u << 6;
constexpr std::uint32_t kRecovery     = 1u << 7;
constexpr std::uint32_t kTravel       = 1u << 8;
constexpr std::uint32_t kOwnerCatchUp = 1u << 9;
constexpr std::uint32_t kWander       = 1u << 10;
constexpr std::uint32_t kMotor        = 1u << 11;
constexpr std::uint32_t kAll          = (1u << 12) - 1u;
constexpr std::uint32_t kLeaseDefault = kAll & ~kMotor;
constexpr std::uint32_t kFenceDefault = kQuest | kGrind | kErrand | kTravel | kWander;

/** Bit for "quest", "motor", ... (0 when unknown). */
std::uint32_t FromName(std::string const& name);
/** "quest,grind,..." */
std::string Names(std::uint32_t mask);
}

struct SoulHoldInfo
{
    std::string   holder;
    std::string   reason;
    std::uint32_t mask = 0;
    std::uint64_t since_ms = 0;
};

/** Whether this build has PlayerbotV2 (soul holds need it). */
bool SoulHoldsAvailable();

/**
 * Take the body's external commitment slot for `holder` (a lease id). Returns "" on success, else the native
 * reason: "soul_lease_held" (another holder), "no_bot_ai" (not a PlayerbotV2 bot), "invalid_holder".
 */
std::string AcquireSoulHold(Player* body, std::string const& holder, std::string const& reason, std::uint32_t mask);
/** Release the holder's own slot on the body's current BotAI (no-op when it is gone or held by someone else). */
void ReleaseSoulHold(std::uint64_t guidLow, std::string const& holder);
std::optional<SoulHoldInfo> QuerySoulHold(std::uint64_t guidLow);
/** Classes suppressed for the body now (hold, else fence); 0 without a BotAI. */
std::uint32_t SoulSuppressed(std::uint64_t guidLow);
/** True when the body's slot is held by anyone but `holder` ("" = anyone). */
bool SoulHeldByOther(std::uint64_t guidLow, std::string const& holder = {});

/** Base for lease adapters that hold the slot. Releases it on terminal, cancel, and destruction. */
class SoulHeldLease : public NativeLease
{
public:
    ~SoulHeldLease() override { DropHold(); }

protected:
    /** nullopt when held; else a denied AdmitResult carrying the native reason. */
    std::optional<AdmitResult> TakeHold(LeaseCall const& call, std::uint32_t mask);
    void DropHold();
    /** A terminal outcome; the hold is released first. */
    std::optional<LeaseOutcome> Terminal(std::string phase, std::string reason, std::string receiptJson);

    std::uint64_t holdGuid_ = 0;
    std::string   holdId_;
};

// ---------- family configuration (adapter.config) ----------

struct SoulFamilyConfig
{
    // soul_fence {enabled, classes[]}: the standing fence on unleased soul-mapped bots.
    bool          fence_enabled = false;
    std::uint32_t fence_mask = SoulClass::kFenceDefault;
    // soul_execution {enabled, party_departure, party_departure_guids[]}: the 3.3.5 realm's
    // AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED / AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED / _GUIDS, sent by the sidecar
    // from the soul-mapped cohort instead of a GUID list in the engine's environment.
    bool          execution = false;
    bool          party_departure = false;
    std::unordered_set<std::uint64_t> party_departure_guids;
};

SoulFamilyConfig const& FamilyConfig();
/**
 * Extra standing-fence classes a family puts on one body (0 = none), applied by the fence sweep on top of soul_fence
 * to bodies PvP does not own, whether or not soul_fence is enabled (F17: the duel cohort's `social`).
 */
void RegisterFenceClasses(std::function<std::uint32_t(Player* body)> classes);
/** adapter.config action JSON (the whole action object). */
void ConfigureSoulFamilies(std::string const& configJson);
/** Every world update (world thread): tick-load window, fence sweep, party absence. */
void TickSoulFamilies(std::uint64_t nowMs);
/** 3.3.5 LoadReady: last world tick <= 1 s and the 95th percentile <= 1.5 s. */
bool WorldLoadReady();

// ---------- families (registered from Adapter::RegisterBuiltins) ----------

void RegisterRecoveryFamily(SoulProtocol& protocol);
void RegisterPartyFamily(SoulProtocol& protocol);
// Party absence sweep (AiSoulParty.cpp); called from TickSoulFamilies.
void TickPartyAbsence(std::uint64_t nowMs);

} // namespace AiSoul
