// SPDX-License-Identifier: GPL-2.0-or-later
// F12 owned auctions: the engine-free pieces (no TrinityCore includes), shared by AiSoulAuction.cpp and the standalone
// tests (tests/owned-auction.test.cpp).
//
// Ported from the 3.3.5 realm's runtime/native/AiMmoAuctionCollection.h (mail parsing, collection ledger),
// AiMmoAuctionListing.h, AiMmoAuctionPurchase.h, AiMmoAuctionPickup.h (ledgers) and the *Lua.h witness tables.
//
// Classic 1.60 on TrinityCore master lists every stackable item as a commodity. The auction mails follow
// AuctionHouseMgr::BuildAuctionMailSubject / BuildAuction{Won,Sold}MailBody:
//   subject  "{item}:0:{type}:{auctionId}:{count}:{petSpecies}:0:0:0:0:{context}:{nBonus}:{bonus...}"
//            (a commodity Won / Sold mail carries auctionId 0)
//   won      "{Player-realm-HEX}:{bid}:{buyout}:0"             commodity: buyout field = quantity
//   sold     "{Player-realm-HEX}:{bid}:{buyout}:{deposit}:{cut}:0"  commodity: buyout field = quantity
// so the auction a commodity mail belongs to is never in the mail: the caller names it and the exact lot (count, price,
// counterparty, the bought item's GUID) binds the mail to it. A commodity has no starting bid; its sale is always the
// whole buyout, so bid == buyout throughout (the sidecar's auction-dialect.ts normalizes the same way).

#pragma once

#include "AiSoulLeases.h"   // JsonQuote (engine-free)

#include <array>
#include <cstdint>
#include <deque>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace AiSoul::Auction
{

constexpr std::uint32_t kLinen = 2589;
constexpr std::uint32_t kTailoring = 197;
constexpr std::uint32_t kFirstAid = 129;
constexpr std::uint32_t kLinenBandageSpell = 3275, kLinenBandage = 1251;
constexpr std::uint32_t kHeavyLinenBandageSpell = 3276, kHeavyLinenBandage = 2581;
constexpr std::uint32_t kMailWon = 1, kMailSold = 2, kMailExpired = 3;
constexpr std::uint32_t kMessageAuction = 2;   // MAIL_AUCTION
constexpr std::uint64_t kMaxSafe = 9007199254740991ULL;
constexpr std::uint64_t kMaxU32 = 0xFFFFFFFFULL;
constexpr std::uint64_t kWitnessKeepMs = 300000;
constexpr std::uint64_t kTripMs = 300000;
constexpr float kTripRange = 1500.0f;
constexpr float kInteractRange = 5.0f;
// Classic 1.60 runs auctions 2, 8 or 24 hours (retail 12 / 24 / 48). 3.3.5 listed for its shortest 12 hours; 24 hours is
// the only Classic duration that keeps the lot up at least as long.
constexpr std::uint32_t kListingMinutes = 24 * 60;

/** AiMmoSoulAuthority::ValidId: a lowercase UUID. */
inline bool ValidId(std::string const& id)
{
    if (id.size() != 36)
        return false;
    for (std::size_t i = 0; i < id.size(); ++i)
    {
        if (i == 8 || i == 13 || i == 18 || i == 23)
        {
            if (id[i] != '-')
                return false;
        }
        else if (!((id[i] >= '0' && id[i] <= '9') || (id[i] >= 'a' && id[i] <= 'f')))
            return false;
    }
    return true;
}

// ---------- mail parsing -------------------------------------------------------------

inline bool Number(std::string_view value, std::uint64_t& out, unsigned base = 10, std::uint64_t max = kMaxU32)
{
    if (value.empty() || value.size() > (base == 16 ? 16u : 20u))
        return false;
    std::uint64_t result = 0;
    for (char c : value)
    {
        unsigned digit = c >= '0' && c <= '9' ? unsigned(c - '0') : c >= 'a' && c <= 'f' ? unsigned(c - 'a' + 10)
                       : c >= 'A' && c <= 'F' ? unsigned(c - 'A' + 10) : base;
        if (digit >= base)
            return false;
        if (result > (max - digit) / base)
            return false;
        result = result * base + digit;
    }
    out = result;
    return true;
}

inline std::vector<std::string_view> Split(std::string const& text)
{
    std::vector<std::string_view> out;
    if (text.size() > 256)
        return out;
    std::size_t start = 0;
    for (;;)
    {
        std::size_t end = text.find(':', start);
        out.push_back(std::string_view(text).substr(start, end == std::string::npos ? std::string::npos : end - start));
        if (end == std::string::npos)
            break;
        start = end + 1;
    }
    return out;
}

/** ObjectGuid::ToString for a player (no subtype): "Player-<realm dec>-<low hex, 8+ digits>" -> the low guid. */
inline std::optional<std::uint64_t> MailPlayerGuid(std::string_view text)
{
    constexpr std::string_view prefix = "Player-";
    if (text.substr(0, prefix.size()) != prefix)
        return std::nullopt;
    text.remove_prefix(prefix.size());
    std::size_t dash = text.find('-');
    std::uint64_t realm = 0, low = 0;
    if (dash == std::string_view::npos || !Number(text.substr(0, dash), realm, 10, kMaxU32))
        return std::nullopt;
    std::string_view hex = text.substr(dash + 1);
    if (hex.size() < 8 || !Number(hex, low, 16, ~0ULL) || !low || low > kMaxU32)
        return std::nullopt;
    return low;
}

struct Subject
{
    std::uint32_t item = 0, type = 0, auction = 0, count = 0;
};

/** BuildAuctionMailSubject with no battle pet and no bonus list (every linen auction mail). */
inline std::optional<Subject> ParseSubject(std::string const& text)
{
    std::vector<std::string_view> f = Split(text);
    std::uint64_t item = 0, type = 0, auction = 0, count = 0, context = 0;
    if (f.size() != 13 || f[1] != "0" || f[5] != "0" || f[6] != "0" || f[7] != "0" || f[8] != "0" || f[9] != "0" ||
        f[11] != "0" || !f[12].empty() || !Number(f[0], item) || !Number(f[2], type) || !Number(f[3], auction) ||
        !Number(f[4], count) || !Number(f[10], context))
        return std::nullopt;
    return Subject{ std::uint32_t(item), std::uint32_t(type), std::uint32_t(auction), std::uint32_t(count) };
}

/** The buyer's won mail for lot `auction` (AiMmoAuctionPickup::Parse): the item mailed is the lot's own. */
struct Won
{
    std::uint32_t auction = 0, quantity = 0, seller = 0, price = 0;
};

inline std::optional<Won> ParseWon(std::string const& subject, std::string const& body, std::uint32_t auction)
{
    std::optional<Subject> s = ParseSubject(subject);
    std::vector<std::string_view> b = Split(body);
    if (!s || !auction || s->item != kLinen || s->type != kMailWon || (s->auction != 0 && s->auction != auction) ||
        !s->count || s->count > 20 || b.size() != 4 || b[3] != "0")
        return std::nullopt;
    std::optional<std::uint64_t> seller = MailPlayerGuid(b[0]);
    std::uint64_t price = 0, buyout = 0;
    if (!seller || !Number(b[1], price) || !price || price > 10000 || !Number(b[2], buyout))
        return std::nullopt;
    // Commodity (auction 0): the buyout field is the quantity bought. An item auction reports its buyout there.
    if (s->auction == 0 ? buyout != s->count : buyout != price)
        return std::nullopt;
    return Won{ auction, s->count, std::uint32_t(*seller), std::uint32_t(price) };
}

/** The seller's sold mail (AiMmoAuctionCollection::Parse): amount = sale + deposit - auction house cut. */
struct Sale
{
    std::uint32_t auction = 0, item = kLinen, count = 0, buyer = 0, bid = 0, buyout = 0, deposit = 0, fee = 0, amount = 0;
};

inline std::optional<Sale> ParseSold(std::string const& subject, std::string const& body, std::uint32_t auction)
{
    std::optional<Subject> s = ParseSubject(subject);
    std::vector<std::string_view> b = Split(body);
    if (!s || !auction || s->item != kLinen || s->type != kMailSold || (s->auction != 0 && s->auction != auction) ||
        !s->count || s->count > 20 || b.size() != 6 || b[5] != "0")
        return std::nullopt;
    std::optional<std::uint64_t> buyer = MailPlayerGuid(b[0]);
    std::uint64_t bid = 0, buyout = 0, deposit = 0, fee = 0;
    if (!buyer || !Number(b[1], bid) || !bid || !Number(b[2], buyout) || !Number(b[3], deposit) || deposit > 1000 ||
        !Number(b[4], fee) || fee > bid)
        return std::nullopt;
    if (s->auction == 0)
    {
        if (buyout != s->count)   // commodity: quantity in the buyout slot; the sale is the whole buyout
            return std::nullopt;
        buyout = bid;
    }
    if (bid > buyout || buyout > 10000)
        return std::nullopt;
    Sale r;
    r.auction = auction;
    r.count = s->count;
    r.buyer = std::uint32_t(*buyer);
    r.bid = std::uint32_t(bid);
    r.buyout = std::uint32_t(buyout);
    r.deposit = std::uint32_t(deposit);
    r.fee = std::uint32_t(fee);
    r.amount = r.bid + r.deposit - r.fee;
    if (!r.amount)
        return std::nullopt;
    return r;
}

// ---------- recipe deficit (ReadOwnedAuctioneerForLot / AiMmoAuctionPurchase::Observe) ----------------

struct Reagent
{
    std::int32_t item = 0;
    std::uint32_t count = 0;
};

/**
 * The learned linen bandage recipe's reagent requirement: only linen reagents (each 1..20), exactly one create-item
 * effect making `output`, and 1 (Linen Bandage) or 2 (Heavy Linen Bandage) linen in total. 0 when the recipe differs.
 */
inline std::uint32_t RequiredLinen(std::uint32_t recipeSpell, std::vector<Reagent> const& reagents,
                                   std::vector<std::uint32_t> const& createdItems)
{
    std::uint32_t const output = recipeSpell == kLinenBandageSpell ? kLinenBandage : recipeSpell == kHeavyLinenBandageSpell ? kHeavyLinenBandage : 0;
    std::uint32_t const expected = recipeSpell == kLinenBandageSpell ? 1u : 2u;
    if (!output)
        return 0;
    std::uint32_t required = 0;
    for (Reagent const& r : reagents)
    {
        if (r.item <= 0)
            continue;
        if (std::uint32_t(r.item) != kLinen || !r.count || r.count > 20)
            return 0;
        required += r.count;
    }
    if (createdItems.size() != 1 || createdItems[0] != output || required != expected)
        return 0;
    return required;
}

inline std::uint32_t RecipeOutput(std::uint32_t recipeSpell)
{
    return recipeSpell == kLinenBandageSpell ? kLinenBandage : recipeSpell == kHeavyLinenBandageSpell ? kHeavyLinenBandage : 0;
}

// ---------- receipts and ledgers -------------------------------------------------------

struct ListingReceipt
{
    std::string boot;
    std::uint64_t generation = 0, observed = 0;
    std::uint32_t body = 0, auction = 0, itemGuid = 0, item = 0, count = 0, bid = 0, buyout = 0, deposit = 0;
    std::uint64_t moneyBefore = 0, moneyAfter = 0;
};

struct PurchaseReceipt
{
    std::string boot, decision, snapshot, auctioneer;
    std::uint64_t generation = 0, observed = 0;
    std::uint32_t body = 0, seller = 0, auction = 0, itemGuid = 0, quantity = 0, price = 0;
    std::uint64_t walletBefore = 0, walletAfter = 0;
    std::uint32_t required = 0, carried = 0, outputCarried = 0;
    std::uint32_t recipeSpell = kLinenBandageSpell, outputItem = kLinenBandage;
};

struct PickupReceipt
{
    std::string boot, decision, snapshot, mailbox;
    std::uint64_t generation = 0, observed = 0;
    std::uint32_t body = 0, seller = 0, mail = 0, auction = 0, itemGuid = 0, quantity = 0, price = 0;
    std::uint64_t wallet = 0;
    std::uint32_t carriedBefore = 0, carriedAfter = 0, bagGuid = 0, slot = 0;
};

struct CollectionReceipt
{
    std::string boot, collectionDecision, collectionSnapshot;
    std::uint64_t generation = 0, observed = 0;
    std::uint32_t body = 0, mail = 0;
    Sale sale;
    std::uint64_t moneyBefore = 0, moneyAfter = 0;
};

inline bool ListingValid(ListingReceipt const& r)
{
    return ValidId(r.boot) && r.generation && r.generation <= kMaxSafe && r.observed && r.observed <= kMaxSafe && r.body &&
           r.auction && r.itemGuid && r.item == kLinen && r.count && r.count <= 20 && r.bid && r.bid <= r.buyout &&
           r.buyout <= 10000 && r.deposit <= 1000 && r.moneyAfter >= 100 && r.moneyBefore <= kMaxU32 &&
           r.moneyAfter + r.deposit == r.moneyBefore;
}

inline bool PurchaseValid(PurchaseReceipt const& r)
{
    bool const recipe = (r.recipeSpell == kLinenBandageSpell && r.outputItem == kLinenBandage && r.required == 1) ||
                        (r.recipeSpell == kHeavyLinenBandageSpell && r.outputItem == kHeavyLinenBandage && r.required == 2);
    return ValidId(r.boot) && ValidId(r.decision) && !r.snapshot.empty() && r.snapshot.size() <= 1000 && r.generation &&
           r.observed && r.body && r.seller && r.body != r.seller && r.auction && r.itemGuid && r.quantity && r.quantity <= 20 &&
           r.price && r.price <= 10000 && r.walletBefore <= kMaxU32 && r.walletAfter + r.price == r.walletBefore &&
           r.walletAfter >= 1000 && recipe && r.carried < r.required && r.quantity >= r.required - r.carried && !r.outputCarried;
}

inline bool PickupValid(PickupReceipt const& r)
{
    return ValidId(r.boot) && ValidId(r.decision) && !r.snapshot.empty() && r.snapshot.size() <= 1000 && r.generation &&
           r.observed && r.body && r.seller && r.body != r.seller && r.mail && r.auction && r.itemGuid && r.quantity &&
           r.quantity <= 20 && r.price && r.price <= 10000 && std::uint64_t(r.carriedBefore) + r.quantity == r.carriedAfter;
}

inline bool CollectionValid(CollectionReceipt const& r)
{
    return ValidId(r.boot) && r.generation && r.generation <= kMaxSafe && r.body && r.mail && r.body != r.sale.buyer &&
           r.observed && r.observed <= kMaxSafe && r.sale.amount && r.moneyAfter <= kMaxU32 &&
           r.moneyBefore + r.sale.amount == r.moneyAfter;
}

/**
 * Bounded per-body witness retention (8 per body, unique key), read back only by the same body epoch and boot within
 * 5 minutes. Eviction never rearms anything: the one-shot claims are separate durable markers.
 */
template <class Receipt>
class Ledger
{
public:
    using KeyFn = std::uint32_t (*)(Receipt const&);

    explicit Ledger(KeyFn unique, KeyFn lookup) : unique_(unique), lookup_(lookup) { }

    bool Record(Receipt const& r)
    {
        std::lock_guard<std::mutex> lock(mutex_);
        auto& list = receipts_[r.body];
        for (Receipt const& prior : list)
            if (unique_(prior) == unique_(r))
                return false;
        if (list.size() == 8)
            list.pop_front();
        list.push_back(r);
        return true;
    }

    std::optional<Receipt> Read(std::uint32_t key, std::uint32_t body, std::uint64_t generation, std::string const& boot,
                                std::uint64_t now) const
    {
        std::lock_guard<std::mutex> lock(mutex_);
        auto it = receipts_.find(body);
        if (it == receipts_.end())
            return std::nullopt;
        for (auto i = it->second.rbegin(); i != it->second.rend(); ++i)
            if (lookup_(*i) == key && i->body == body && i->generation == generation && i->boot == boot && now >= i->observed &&
                now - i->observed <= kWitnessKeepMs)
                return *i;
        return std::nullopt;
    }

private:
    mutable std::mutex mutex_;
    std::unordered_map<std::uint32_t, std::deque<Receipt>> receipts_;
    KeyFn unique_;
    KeyFn lookup_;
};

/**
 * One in-flight, sidecar-claimed mail command per body (AiMmoAuctionCollection::Ledger::Begin/End): the mail take
 * observer links the native transfer to it. The permit also names the auction, which a commodity mail does not carry.
 */
struct MailPermit
{
    std::string id, snapshot;
    std::uint64_t mail = 0;
    std::uint32_t auction = 0;
    std::uint64_t deadline = 0;
};

class MailPermits
{
public:
    bool Begin(std::uint32_t body, MailPermit const& permit)
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (permits_.count(body) || !ValidId(permit.id) || permit.snapshot.empty() || permit.snapshot.size() > 1000 ||
            !permit.mail || !permit.auction || !permit.deadline)
            return false;
        permits_[body] = permit;
        return true;
    }
    void End(std::uint32_t body, std::string const& id)
    {
        std::lock_guard<std::mutex> lock(mutex_);
        auto it = permits_.find(body);
        if (it != permits_.end() && it->second.id == id)
            permits_.erase(it);
    }
    std::optional<MailPermit> For(std::uint32_t body, std::uint64_t mail, std::uint64_t now) const
    {
        std::lock_guard<std::mutex> lock(mutex_);
        auto it = permits_.find(body);
        if (it == permits_.end() || it->second.mail != mail || now >= it->second.deadline)
            return std::nullopt;
        return it->second;
    }

private:
    mutable std::mutex mutex_;
    std::unordered_map<std::uint32_t, MailPermit> permits_;
};

// ---------- snapshots (the 3.3.5 strings; Forever's body epoch is the PlayerbotV2 native generation and its phase is
// the lowest phase id) ----------------------------------------------------------------------------

/** AiMmoAuctionTravel::Snapshot / MailboxSnapshot. */
inline std::string RouteSnapshot(bool mailbox, std::uint64_t generation, std::uint32_t map, std::uint32_t phase, std::uint64_t spawn)
{
    return std::string(mailbox ? "mailbox:" : "") + std::to_string(generation) + ":" + std::to_string(map) + ":" +
           std::to_string(phase) + ":" + std::to_string(spawn);
}

inline std::string Join(std::string head, std::initializer_list<std::uint64_t> values)
{
    for (std::uint64_t v : values)
        head += ":" + std::to_string(v);
    return head;
}

// ---------- witness / offer JSON (the 3.3.5 Lua tables, key for key) ----------------------------------------

class JsonObject
{
public:
    JsonObject& N(char const* key, std::uint64_t v) { return Raw(key, std::to_string(v)); }
    JsonObject& S(char const* key, std::string const& v) { return Raw(key, JsonQuote(v)); }
    JsonObject& B(char const* key, bool v) { return Raw(key, v ? "true" : "false"); }
    JsonObject& Raw(char const* key, std::string const& v)
    {
        text_ += (text_.empty() ? "{" : ",") + JsonQuote(key) + ":" + v;
        return *this;
    }
    std::string Done() const { return text_.empty() ? "{}" : text_ + "}"; }

private:
    std::string text_;
};

/** ReadSoulAuctionListingWitness. */
inline std::string ListingJson(ListingReceipt const& r)
{
    return JsonObject()
        .S("format", "native-auction-listing-v1").S("evidence_source", "native_auction_sell_item").S("boot_id", r.boot)
        .N("character_guid", r.body).N("native_generation", r.generation).N("observed_at_ms", r.observed)
        .N("auction_id", r.auction).N("item_guid", r.itemGuid).N("item_id", r.item).N("quantity", r.count)
        .N("bid_copper", r.bid).N("buyout_copper", r.buyout).N("deposit_copper", r.deposit)
        .N("wallet_before_copper", r.moneyBefore).N("wallet_after_copper", r.moneyAfter).B("durability_verified", false).Done();
}

/** PushAuctionPurchase (offer, or the witness with `witness`). */
inline std::string PurchaseJson(PurchaseReceipt const& r, bool witness)
{
    JsonObject o;
    o.S("source", "native_recipe_deficit_and_auction").S("boot_id", r.boot).S("native_snapshot", r.snapshot)
        .S("auctioneer_guid", r.auctioneer).N("character_guid", r.body).N("native_generation", r.generation)
        .N("observed_at_ms", r.observed).N("seller_character_guid", r.seller).N("auction_id", r.auction)
        .N("item_guid", r.itemGuid).N("item_id", kLinen).N("quantity", r.quantity).N("buyout_copper", r.price)
        .N("wallet_copper", r.walletBefore).N("reserve_copper", 1000).N("recipe_spell_id", r.recipeSpell)
        .N("output_item_id", r.outputItem).N("required_reagent_count", r.required).N("carried_reagent_count", r.carried)
        .N("carried_output_count", r.outputCarried).N("deficit_count", r.required - r.carried)
        .N("excess_quantity", r.quantity - (r.required - r.carried));
    if (witness)
        o.S("purchase_decision_id", r.decision).S("format", "native-auction-purchase-v1").N("wallet_after_copper", r.walletAfter)
            .B("durability_verified", false);
    return o.Done();
}

/** PushAuctionPickup. */
inline std::string PickupJson(PickupReceipt const& r, bool witness)
{
    JsonObject o;
    o.S("source", "native_auction_item_mail").S("boot_id", r.boot).S("native_snapshot", r.snapshot).S("mailbox_guid", r.mailbox)
        .N("character_guid", r.body).N("native_generation", r.generation).N("observed_at_ms", r.observed)
        .N("seller_character_guid", r.seller).N("mail_id", r.mail).N("auction_id", r.auction).N("item_guid", r.itemGuid)
        .N("item_id", kLinen).N("quantity", r.quantity).N("buyout_copper", r.price).N("wallet_copper", r.wallet)
        .N("carried_before", r.carriedBefore).N("bag_guid", r.bagGuid).N("slot", r.slot);
    if (witness)
        o.S("format", "native-auction-pickup-v1").S("pickup_decision_id", r.decision).N("carried_after", r.carriedAfter)
            .B("durability_verified", false);
    return o.Done();
}

/** ReadSoulAuctionCollectionOffer. */
inline std::string CollectionOfferJson(CollectionReceipt const& q, std::string const& snapshot, std::string const& mailbox, std::uint64_t now)
{
    Sale const& r = q.sale;
    return JsonObject()
        .S("source", "native_auction_mail").S("boot_id", q.boot).S("native_snapshot", snapshot).S("mailbox_guid", mailbox)
        .N("character_guid", q.body).N("native_generation", q.generation).N("observed_at_ms", now).N("mail_id", q.mail)
        .N("auction_id", r.auction).N("item_id", r.item).N("quantity", r.count).N("buyer_character_guid", r.buyer)
        .N("sale_copper", r.bid).N("buyout_copper", r.buyout).N("deposit_returned_copper", r.deposit).N("fee_copper", r.fee)
        .N("collect_copper", r.amount).N("wallet_copper", q.moneyBefore).Done();
}

/** ReadSoulAuctionCollectionWitness. */
inline std::string CollectionJson(CollectionReceipt const& q)
{
    Sale const& r = q.sale;
    JsonObject o;
    o.S("format", "native-auction-collection-v1").S("evidence_source", "native_mail_take_money").S("boot_id", q.boot)
        .N("character_guid", q.body).N("native_generation", q.generation).N("observed_at_ms", q.observed).N("mail_id", q.mail)
        .N("auction_id", r.auction).N("item_id", r.item).N("quantity", r.count).N("buyer_character_guid", r.buyer)
        .N("sale_copper", r.bid).N("buyout_copper", r.buyout).N("deposit_returned_copper", r.deposit).N("fee_copper", r.fee)
        .N("collected_copper", r.amount).N("wallet_before_copper", q.moneyBefore).N("wallet_after_copper", q.moneyAfter);
    if (!q.collectionDecision.empty())
        o.S("collection_decision_id", q.collectionDecision).S("collection_snapshot", q.collectionSnapshot);
    o.B("durability_verified", false);
    return o.Done();
}

} // namespace AiSoul::Auction
