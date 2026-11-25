// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulProfessionsCore - engine-free part of the F13 professions / F14 reagent
// travel families. Ports of the 3.3.5 realm's runtime/native/AiMmoSpellCompletion.h
// (the finish observer's first-result-wins record), AiMmoReagentTravel.h (the
// bounded reagent intention: Start / Active / ApproachRadius) and the fence
// strings the readers compute so a lease can recheck "the same quote, the same
// recipe and the same inventory" the 3.3.5 Lua callers compared field by field.
// No TrinityCore includes: tests/professions.test.cpp builds it standalone.

#pragma once

#include <atomic>
#include <cstdint>
#include <string>
#include <vector>

namespace AiSoul::Professions
{

// ---------- spell completion (patch 0010, Spell::ObserveAiSoulFinish) --------

/**
 * The record behind Spell::ObserveAiSoulFinish(): 0 pending, 1 finished with
 * SPELL_CAST_OK, 2 finished with any failure. Spell::finish publishes with
 * exactly PublishFinish's compare-exchange, so the first terminal result wins
 * and a spell destroyed without finishing stays pending (never success).
 */
enum class Completion : std::uint8_t { Pending = 0, Succeeded = 1, Failed = 2 };

inline void PublishFinish(std::atomic<std::uint8_t>& record, bool ok)
{
    std::uint8_t pending = 0;
    record.compare_exchange_strong(pending, ok ? 1 : 2);
}

inline Completion ReadFinish(std::atomic<std::uint8_t> const& record)
{
    std::uint8_t const v = record.load();
    return v == 1 ? Completion::Succeeded : v == 2 ? Completion::Failed : Completion::Pending;
}

inline char const* CompletionName(Completion c)
{
    return c == Completion::Pending ? "pending" : c == Completion::Succeeded ? "succeeded" : "failed";
}

// ---------- reagent travel (AiMmoReagentTravel::Lease) -----------------------

constexpr std::uint32_t kReagentTripMs       = 300000;  // 5 * MINUTE * IN_MILLISECONDS
constexpr std::uint32_t kReagentMaxTickMs    = 200;     // GetMaxUpdateTimeOfCurrentTable() <= 200
constexpr float         kVendorSearchYards   = 5000.0f; // SelectAiMmoReagentVendor
constexpr float         kInteractionYards    = 5.0f;    // INTERACTION_DISTANCE (both cores)
constexpr float         kApproachYards       = 2.0f;    // ApproachRadius
constexpr float         kNearbyYards         = 10.0f;   // GetCreaturesInRange(10) in the trials
constexpr unsigned      kNearbyMax           = 32;      // math.min(#nearby, 32)

/** Native intention only. Restart (a new BotAI) never restores or extends it. */
struct ReagentLease
{
    std::uint32_t started = 0, spell = 0, item = 0, needed = 0, vendor = 0;
    bool valid = false;
    // Last selection attempt, not travel completion or a purchase receipt (0 none, 1 accepted, 2 rejected).
    std::uint32_t selectionResult = 0, selectionMs = 0;
    char const* selectionReason = "none";

    float ApproachRadius(float nativeRadius, std::uint32_t now, bool forced, std::uint32_t selectedVendor) const
    {
        if (!valid || std::uint32_t(now - started) >= kReagentTripMs || !forced || selectedVendor != vendor)
            return nativeRadius;
        return nativeRadius < kApproachYards ? nativeRadius : kApproachYards;
    }

    void Start(std::uint32_t now, std::uint32_t recipe, std::uint32_t reagent, std::uint32_t count, std::uint32_t entry)
    {
        started = now; spell = recipe; item = reagent; needed = count; vendor = entry;
        valid = recipe && reagent && count && entry;
    }

    bool Active(std::uint32_t now, bool eligible, std::uint32_t selectedVendor, std::uint32_t owned)
    {
        if (!valid)
            return false;
        if (std::uint32_t(now - started) >= kReagentTripMs || !eligible || selectedVendor != vendor || owned >= needed)
            valid = false;
        return valid;
    }

    void Reject(std::uint32_t now, char const* reason)
    {
        selectionMs = now;
        selectionResult = 2;
        selectionReason = reason;
    }

    void Accept(std::uint32_t now)
    {
        selectionMs = now;
        selectionResult = 1;
        selectionReason = "none";
    }
};

// ---------- fence strings ----------------------------------------------------

struct ItemCount
{
    std::uint32_t item_id = 0;
    std::uint32_t count = 0;
};

/** ReadCraftRecipe's table: one deterministic CREATE_ITEM output, 1..8 reagents. */
struct Recipe
{
    std::uint32_t spell_id = 0, skill_id = 0, required_rank = 0;
    ItemCount output;
    std::vector<ItemCount> reagents;
};

inline std::string Join(std::vector<ItemCount> const& rows)
{
    std::string out;
    for (ItemCount const& r : rows)
    {
        if (!out.empty())
            out += ',';
        out += std::to_string(r.item_id) + ":" + std::to_string(r.count);
    }
    return out;
}

/** 20_craft_training.lua's fresh-quote comparison (spell, skill, cost; never attempted or learned) at the same trainer. */
inline std::string TrainSnapshot(std::uint64_t trainer, std::uint32_t map, std::uint32_t instance, std::uint32_t spell,
                                 std::uint32_t skill, std::uint32_t cost)
{
    return "train|trainer=" + std::to_string(trainer) + "|map=" + std::to_string(map) + "|instance=" + std::to_string(instance) +
           "|spell=" + std::to_string(spell) + "|skill=" + std::to_string(skill) + "|cost=" + std::to_string(cost);
}

/** 22_reagent_purchase.lua's fresh recipe + quote comparison (quoted_cost, slot, buy_count, owned_before; skill and output). */
inline std::string BuySnapshot(std::uint64_t vendor, std::uint32_t map, std::uint32_t instance, Recipe const& recipe,
                               std::uint32_t item, std::uint32_t slot, std::uint32_t buyCount, std::uint32_t ownedBefore,
                               std::uint32_t cost)
{
    return "buy|vendor=" + std::to_string(vendor) + "|map=" + std::to_string(map) + "|instance=" + std::to_string(instance) +
           "|spell=" + std::to_string(recipe.spell_id) + "|skill=" + std::to_string(recipe.skill_id) +
           "|output=" + std::to_string(recipe.output.item_id) + ":" + std::to_string(recipe.output.count) +
           "|item=" + std::to_string(item) + "|slot=" + std::to_string(slot) + "|buy_count=" + std::to_string(buyCount) +
           "|owned=" + std::to_string(ownedBefore) + "|cost=" + std::to_string(cost);
}

/**
 * 26_craft_production.lua's pre-cast recheck: the same recipe (equal tables), skill rank, carried output and every
 * carried reagent count, on the same map and instance.
 */
inline std::string CraftSnapshot(std::uint32_t map, std::uint32_t instance, Recipe const& recipe, std::uint32_t rank,
                                 std::uint32_t outputCarried, std::vector<ItemCount> const& carried)
{
    return "craft|map=" + std::to_string(map) + "|instance=" + std::to_string(instance) +
           "|spell=" + std::to_string(recipe.spell_id) + "|skill=" + std::to_string(recipe.skill_id) +
           "|required=" + std::to_string(recipe.required_rank) + "|rank=" + std::to_string(rank) +
           "|output=" + std::to_string(recipe.output.item_id) + ":" + std::to_string(recipe.output.count) +
           "|reagents=" + Join(recipe.reagents) + "|output_before=" + std::to_string(outputCarried) +
           "|carried=" + Join(carried);
}

/** Reagent trip fence: the body's scope and current shortage for the recipe input. */
inline std::string TravelSnapshot(std::uint32_t map, std::uint32_t instance, std::uint32_t spell, std::uint32_t item,
                                  std::uint32_t owned)
{
    return "reagent|map=" + std::to_string(map) + "|instance=" + std::to_string(instance) + "|spell=" + std::to_string(spell) +
           "|item=" + std::to_string(item) + "|owned=" + std::to_string(owned);
}

// ---------- quote arithmetic ------------------------------------------------

/** cost <= maxCost and reserve <= money and cost <= money - reserve (the 3.3.5 natives' funding rule). */
inline bool Funded(std::uint64_t cost, std::uint64_t maxCost, std::uint64_t reserve, std::uint64_t money)
{
    return cost <= maxCost && reserve <= money && cost <= money - reserve;
}

/** One craft only; banked stock also satisfies need (CraftReagentPurchase). */
inline bool PurchaseFits(std::uint32_t needed, std::uint32_t owned, std::uint32_t buyCount)
{
    return needed && owned < needed && buyCount && buyCount <= 20 && buyCount <= needed - owned;
}

} // namespace AiSoul::Professions
