// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulMaterialTradeCore - engine-free part of the F15 material trade family.
// Port of the 3.3.5 realm's runtime/native/AiMmoMaterialTradePermit.h (the dynamic
// delivery capability), the term / fund bounds of AiMmoMaterialTrade.h (Execute,
// PrepareStack) and the measure() snapshot of lua/scripts/28_material_trade.lua.
// No TrinityCore includes: tests/material-trade.test.cpp builds it standalone.

#pragma once

#include <cstdint>
#include <mutex>
#include <string>
#include <unordered_map>

namespace AiSoul::MaterialTrade
{

constexpr std::uint32_t kMaxItems  = 100000;       // count, reserve and inventory bounds
constexpr std::uint32_t kMaxCopper = 2147483647;   // price, reserves and wallet bounds (3.3.5 int32 coinage)
constexpr float         kTradeYards = 5.0f;        // both bodies within 5 yd (s:GetDistance(r) <= 5, IsWithinDistInMap)
constexpr std::uint32_t kMaxPreparedCount = 20;    // PrepareStack: a split of at most 20 units
constexpr std::uint64_t kPermitMaxMs = 30000;      // a dynamic trade permit expires within 30 s

/** 36 lowercase hex / dash characters (AiMmoRendezvous::Uuid, the Lua id()). */
inline bool Uuid(std::string const& v)
{
    if (v.size() != 36)
        return false;
    for (char c : v)
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || c == '-'))
            return false;
    return true;
}

struct Terms
{
    std::string   trial;   // the commitment id (static trial id, or the dynamic trade commitment)
    std::uint64_t stack = 0;
    std::uint32_t item = 0, count = 0, price = 0, supplierReserve = 0, recipientGoldReserve = 0;
};

/** Execute's term bounds. */
inline bool TermsValid(Terms const& t)
{
    return Uuid(t.trial) && t.stack && t.item && t.count && t.count <= kMaxItems && t.price <= kMaxCopper &&
           t.supplierReserve <= kMaxItems && t.recipientGoldReserve <= kMaxCopper;
}

struct Balances
{
    std::uint64_t supplierItems = 0, recipientItems = 0, supplierGold = 0, recipientGold = 0;
};

inline bool operator==(Balances const& a, Balances const& b)
{
    return a.supplierItems == b.supplierItems && a.recipientItems == b.recipientItems && a.supplierGold == b.supplierGold &&
           a.recipientGold == b.recipientGold;
}

/** Execute's funding preconditions (before any handler). */
inline bool Funded(Balances const& b, Terms const& t)
{
    return b.supplierItems >= std::uint64_t(t.count) + t.supplierReserve &&
           b.recipientGold >= std::uint64_t(t.price) + t.recipientGoldReserve && b.supplierGold + t.price <= kMaxCopper;
}

/**
 * 28_material_trade.lua measure(): the supplier holds count + reserve .. 100000 of the item, the recipient 0 ..
 * 100000 - count, the supplier's wallet leaves room for the price and the recipient can pay price + gold reserve.
 */
inline bool MeasureBounds(Balances const& b, Terms const& t)
{
    return b.supplierItems >= std::uint64_t(t.count) + t.supplierReserve && b.supplierItems <= kMaxItems &&
           b.recipientItems + t.count <= kMaxItems && b.supplierGold + t.price <= kMaxCopper &&
           b.recipientGold >= std::uint64_t(t.price) + t.recipientGoldReserve && b.recipientGold <= kMaxCopper;
}

/** The fence of a material_trade lease: the measured pair, exactly as measure() compared it (equal(fresh, before)). */
inline std::string MeasureSnapshot(std::uint64_t supplier, std::uint64_t recipient, std::uint32_t recipientGeneration,
                                   std::uint64_t recipientNative, std::uint32_t bag, std::uint32_t slot, Terms const& t,
                                   Balances const& b)
{
    return "material_trade|supplier=" + std::to_string(supplier) + "|recipient=" + std::to_string(recipient) +
           "|recipient_generation=" + std::to_string(recipientGeneration) + "|recipient_native=" + std::to_string(recipientNative) +
           "|bag=" + std::to_string(bag) + "|slot=" + std::to_string(slot) + "|stack=" + std::to_string(t.stack) +
           "|item=" + std::to_string(t.item) + "|count=" + std::to_string(t.count) + "|price=" + std::to_string(t.price) +
           "|supplier_reserve=" + std::to_string(t.supplierReserve) + "|recipient_gold_reserve=" + std::to_string(t.recipientGoldReserve) +
           "|si=" + std::to_string(b.supplierItems) + "|ri=" + std::to_string(b.recipientItems) +
           "|sg=" + std::to_string(b.supplierGold) + "|rg=" + std::to_string(b.recipientGold);
}

/** A pair that cannot be measured never matches a measured fence. */
inline std::string UnmeasuredSnapshot(char const* reason)
{
    return std::string("material_trade|unmeasured|") + reason;
}

enum class Persistence { Unconfirmed, Pending, Committed, Failed };

inline char const* PersistenceName(Persistence p)
{
    switch (p)
    {
        case Persistence::Pending:   return "pending";
        case Persistence::Committed: return "committed";
        case Persistence::Failed:    return "failed";
        default:                     return "unconfirmed";
    }
}

/** ReadMaterialTrade: {attempted, persistence, supplier_inventory: {before, after}, ...}. */
inline std::string ResultJson(bool attempted, Persistence persistence, Balances const& before, Balances const& after)
{
    auto pair = [](char const* key, std::uint64_t b, std::uint64_t a) {
        return std::string("\"") + key + "\":{\"before\":" + std::to_string(b) + ",\"after\":" + std::to_string(a) + "}";
    };
    return std::string("{\"attempted\":") + (attempted ? "true" : "false") + ",\"persistence\":\"" + PersistenceName(persistence) +
           "\"," + pair("supplier_inventory", before.supplierItems, after.supplierItems) + "," +
           pair("recipient_inventory", before.recipientItems, after.recipientItems) + "," +
           pair("supplier_money", before.supplierGold, after.supplierGold) + "," +
           pair("recipient_money", before.recipientGold, after.recipientGold) + "}";
}

// ---------- the dynamic delivery capability (AiMmoMaterialTradePermit.h) ----------

// One native capability installed only after the sidecar has durably accepted an exact dynamic delivery dispatch.
// The on-disk claim fences process restarts; this registry binds that claim to bodies, meeting, resources and expiry.
struct TradePermit
{
    std::string   operation, commitment, meetingOperation, meetingEvent;
    std::uint32_t supplier = 0, recipient = 0, spawn = 0, stack = 0, item = 0;
    std::uint32_t count = 0, price = 0, supplierReserve = 0, recipientGoldReserve = 0;
    std::uintptr_t supplierBody = 0, recipientBody = 0;
    std::uint64_t expires = 0;

    bool Same(TradePermit const& p) const
    {
        return operation == p.operation && commitment == p.commitment && meetingOperation == p.meetingOperation &&
               meetingEvent == p.meetingEvent && supplier == p.supplier && recipient == p.recipient && spawn == p.spawn &&
               stack == p.stack && item == p.item && count == p.count && price == p.price &&
               supplierReserve == p.supplierReserve && recipientGoldReserve == p.recipientGoldReserve &&
               supplierBody == p.supplierBody && recipientBody == p.recipientBody && expires == p.expires;
    }
};

class TradePermits
{
public:
    enum class GrantResult { Rejected, Duplicate, Granted };

    template <class Claim>
    GrantResult Grant(TradePermit const& p, std::uint64_t now, Claim claim)
    {
        if (!Uuid(p.operation) || !Uuid(p.commitment) || !Uuid(p.meetingOperation) || !Uuid(p.meetingEvent) ||
            !p.supplier || !p.recipient || p.supplier == p.recipient || !p.spawn || !p.stack || !p.item || !p.count ||
            p.count > kMaxItems || p.price > kMaxCopper || p.supplierReserve > kMaxItems || p.recipientGoldReserve > kMaxCopper ||
            !p.supplierBody || !p.recipientBody || p.supplierBody == p.recipientBody || !now || p.expires <= now ||
            p.expires - now > kPermitMaxMs)
            return GrantResult::Rejected;
        std::lock_guard<std::mutex> lock(mutex_);
        auto prior = permits_.find(p.commitment);
        if (prior != permits_.end())
            return prior->second.Same(p) ? GrantResult::Duplicate : GrantResult::Rejected;
        if (permits_.size() >= 20 || !claim())
            return GrantResult::Rejected;
        permits_.emplace(p.commitment, p);
        return GrantResult::Granted;
    }

    bool AllowsExecution(std::string const& commitment, std::uintptr_t supplierBody, std::uintptr_t recipientBody, std::uint32_t stack,
                         std::uint32_t item, std::uint32_t count, std::uint32_t price, std::uint32_t supplierReserve,
                         std::uint32_t recipientGoldReserve, std::uint64_t now)
    {
        std::lock_guard<std::mutex> lock(mutex_);
        auto it = permits_.find(commitment);
        return it != permits_.end() &&
               Matches(it->second, supplierBody, recipientBody, stack, item, count, price, supplierReserve, recipientGoldReserve) &&
               now && now < it->second.expires;
    }

    bool ConsumeExecution(std::string const& commitment, std::uintptr_t supplierBody, std::uintptr_t recipientBody, std::uint32_t stack,
                          std::uint32_t item, std::uint32_t count, std::uint32_t price, std::uint32_t supplierReserve,
                          std::uint32_t recipientGoldReserve, std::uint64_t now)
    {
        std::lock_guard<std::mutex> lock(mutex_);
        auto it = permits_.find(commitment);
        if (it == permits_.end() ||
            !Matches(it->second, supplierBody, recipientBody, stack, item, count, price, supplierReserve, recipientGoldReserve) ||
            !now || now >= it->second.expires)
            return false;
        permits_.erase(it);
        return true;
    }

private:
    static bool Matches(TradePermit const& p, std::uintptr_t supplierBody, std::uintptr_t recipientBody, std::uint32_t stack,
                        std::uint32_t item, std::uint32_t count, std::uint32_t price, std::uint32_t supplierReserve,
                        std::uint32_t recipientGoldReserve)
    {
        return p.supplierBody == supplierBody && p.recipientBody == recipientBody && p.stack == stack && p.item == item &&
               p.count == count && p.price == price && p.supplierReserve == supplierReserve &&
               p.recipientGoldReserve == recipientGoldReserve;
    }

    std::mutex mutex_;
    std::unordered_map<std::string, TradePermit> permits_;
};

inline TradePermits& TradePermitRegistry()
{
    static TradePermits registry;
    return registry;
}

} // namespace AiSoul::MaterialTrade
