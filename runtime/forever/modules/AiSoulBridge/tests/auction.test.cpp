// SPDX-License-Identifier: GPL-2.0-or-later
// Standalone tests for F12 owned auctions (AiSoulAuctionCore.h + patch 0013 commodity slice semantics):
//   - ValidId and MailPermits (one in-flight claimed mail command per body, deadline + decision id fencing)
//   - Classic 1.60 commodity mail subject/body parsing (Won and Sold with auctionId 0, buyout slot = quantity)
//   - Commodity purchase slice admission (cheapest-first, skip self/same-account, single whole-lot match only)
//   - Recipe deficit (Linen Bandage / Heavy Linen Bandage), route/offer snapshot fences, and receipt conservation bounds
//   - Per-body witness Ledger<T> (unique key, 8-entry FIFO cap, boot + native generation + 5-minute TTL fences) and JSON output

#include "AiSoulAuctionCore.h"

#include <algorithm>
#include <cassert>
#include <iostream>
#include <string>
#include <utility>
#include <vector>

using namespace AiSoul::Auction;

namespace
{

std::string const kBoot     = "11111111-1111-4111-8111-111111111111";
std::string const kOtherBoot = "22222222-2222-4222-8222-222222222222";
std::string const kDecision = "33333333-3333-4333-9333-333333333333";
std::string const kOtherDec = "44444444-4444-4444-a444-444444444444";

void Permits()
{
    assert(ValidId(kBoot) && ValidId("00000000-0000-4000-b000-00000000000f"));
    assert(!ValidId("") && !ValidId("short") && !ValidId("../../escape"));
    assert(!ValidId("11111111-1111-4111-8111-11111111111A"));   // uppercase rejected
    assert(!ValidId("11111111_1111-4111-8111-111111111111"));   // wrong separator

    MailPermits permits;
    MailPermit p{ kDecision, "snap:1", 401, 30, 5000 };
    assert(permits.Begin(7, p));
    assert(!permits.Begin(7, MailPermit{ kOtherDec, "snap:2", 402, 31, 5000 }));   // one in-flight per body
    assert(permits.Begin(8, MailPermit{ kOtherDec, "snap:2", 402, 31, 5000 }));    // distinct body allowed

    assert(permits.For(7, 401, 4999).has_value());
    assert(permits.For(7, 401, 4999)->id == kDecision && permits.For(7, 401, 4999)->auction == 30);
    assert(!permits.For(7, 402, 4999).has_value());   // wrong mail id
    assert(!permits.For(9, 401, 4999).has_value());   // wrong body
    assert(!permits.For(7, 401, 5000).has_value());   // expired at deadline

    permits.End(7, kOtherDec);                        // wrong decision id does not release
    assert(permits.For(7, 401, 4999).has_value());
    permits.End(7, kDecision);
    assert(!permits.For(7, 401, 4999).has_value());
    assert(permits.Begin(7, MailPermit{ kOtherDec, "snap:3", 403, 32, 6000 }));    // released body accepts next permit

    MailPermits invalid;
    assert(!invalid.Begin(7, MailPermit{ "bad", "snap", 401, 30, 5000 }));
    assert(!invalid.Begin(7, MailPermit{ kDecision, "", 401, 30, 5000 }));
    assert(!invalid.Begin(7, MailPermit{ kDecision, std::string(1001, 'x'), 401, 30, 5000 }));
    assert(!invalid.Begin(7, MailPermit{ kDecision, "snap", 0, 30, 5000 }));
    assert(!invalid.Begin(7, MailPermit{ kDecision, "snap", 401, 0, 5000 }));
    assert(!invalid.Begin(7, MailPermit{ kDecision, "snap", 401, 30, 0 }));
}

// Reference model of Patch 0013 AuctionHouseObject::GetCommodityPurchaseSlice + AiSoulAuction::ExactLot slice check.
struct MockPosting
{
    std::uint32_t id = 0;
    std::uint32_t owner = 0;
    std::uint32_t ownerAccount = 0;
    std::uint32_t unitPrice = 0;
    std::vector<std::uint32_t> stackCounts;
};

std::vector<std::pair<MockPosting const*, std::uint32_t>> CommoditySlice(
    std::vector<MockPosting> const& bucketOrderedByPrice,
    std::uint32_t buyerGuid,
    std::uint32_t buyerAccount,
    std::uint32_t quantity)
{
    std::vector<std::pair<MockPosting const*, std::uint32_t>> slice;
    if (!quantity)
        return slice;
    std::uint32_t remaining = quantity;
    for (MockPosting const& auction : bucketOrderedByPrice)
    {
        if (auction.owner == buyerGuid || auction.ownerAccount == buyerAccount)
            continue;
        std::uint32_t taken = 0;
        for (std::uint32_t count : auction.stackCounts)
        {
            std::uint32_t const units = std::min(count, remaining);
            taken += units;
            remaining -= units;
            if (!remaining)
                break;
        }
        slice.emplace_back(&auction, taken);
        if (!remaining)
            return slice;
    }
    slice.clear();
    return slice;
}

bool ExactWholeLotSlice(std::vector<std::pair<MockPosting const*, std::uint32_t>> const& slice,
                        MockPosting const* targetLot, std::uint32_t quantity)
{
    return slice.size() == 1 && slice[0].first == targetLot && slice[0].second == quantity;
}

void CommoditySliceSemantics()
{
    // Cheaper own-character and same-account lots are skipped by BuyCommodity; exact seller lot wins when cheapest eligible.
    std::vector<MockPosting> bucket{
        MockPosting{ 10, 8, 108, 10, { 3 } },   // buyer's own lot (skipped)
        MockPosting{ 11, 9, 108, 12, { 3 } },   // buyer's alt on same account (skipped)
        MockPosting{ 30, 7, 107, 52, { 3 } },   // target cohort seller lot (3 linen @ 52c)
        MockPosting{ 31, 6, 106, 60, { 5 } },   // more expensive lot
    };
    auto slice = CommoditySlice(bucket, 8, 108, 3);
    assert(ExactWholeLotSlice(slice, &bucket[2], 3));

    // A cheaper third-party lot diverts the commodity buyout away from lot 30 -> rejected before quote/confirm.
    std::vector<MockPosting> undercut{
        MockPosting{ 29, 5, 105, 40, { 3 } },
        MockPosting{ 30, 7, 107, 52, { 3 } },
    };
    assert(!ExactWholeLotSlice(CommoditySlice(undercut, 8, 108, 3), &undercut[1], 3));

    // A partial cheaper lot causes a multi-lot slice -> rejected.
    std::vector<MockPosting> splitFill{
        MockPosting{ 29, 5, 105, 40, { 1 } },
        MockPosting{ 30, 7, 107, 52, { 3 } },
    };
    auto multi = CommoditySlice(splitFill, 8, 108, 3);
    assert(multi.size() == 2 && !ExactWholeLotSlice(multi, &splitFill[1], 3));

    // Insufficient total bucket supply returns empty slice.
    std::vector<MockPosting> scarce{ MockPosting{ 30, 7, 107, 52, { 2 } } };
    assert(CommoditySlice(scarce, 8, 108, 3).empty());
}

void MailFormat()
{
    std::uint64_t n = 0;
    assert(Number("0", n) && n == 0);
    assert(Number("4294967295", n) && n == kMaxU32);
    assert(!Number("4294967296", n));
    assert(Number("0000001f", n, 16) && n == 31);
    assert(!Number("", n) && !Number("12g", n, 16));
    assert(Split(std::string(257, 'a')).empty());

    assert(MailPlayerGuid("Player-1-00000007") == 7ULL);
    assert(MailPlayerGuid("Player-12-ABCDEF01") == 0xABCDEF01ULL);
    assert(!MailPlayerGuid("Player-1-0000007").has_value());     // < 8 hex digits
    assert(!MailPlayerGuid("Player-1-00000000").has_value());    // zero low guid
    assert(!MailPlayerGuid("Player-1-100000000").has_value());   // > u32
    assert(!MailPlayerGuid("Creature-1-00000007").has_value());

    // Classic 13-field subject: "{item}:0:{type}:{auctionId}:{count}:0:0:0:0:0:{context}:0:"
    auto subj = ParseSubject("2589:0:1:0:3:0:0:0:0:0:0:0:");
    assert(subj && subj->item == kLinen && subj->type == kMailWon && subj->auction == 0 && subj->count == 3);
    assert(ParseSubject("2589:0:3:30:3:0:0:0:0:0:0:0:")->auction == 30);
    assert(!ParseSubject("2589:0:1:30:3").has_value());                 // 3.3.5 5-field subject rejected
    assert(!ParseSubject("2589:0:1:0:3:1:0:0:0:0:0:0:").has_value());   // battle pet rejected
    assert(!ParseSubject("2589:0:1:0:3:0:0:0:0:0:0:1:42").has_value()); // bonus list rejected

    // Commodity Won mail: subject auctionId == 0, body "{Player-realm-HEX}:{price}:{quantity}:0"
    auto won = ParseWon("2589:0:1:0:3:0:0:0:0:0:0:0:", "Player-1-00000007:156:3:0", 30);
    assert(won && won->auction == 30 && won->quantity == 3 && won->seller == 7 && won->price == 156);
    assert(!ParseWon("2589:0:1:0:3:0:0:0:0:0:0:0:", "Player-1-00000007:156:156:0", 30).has_value()); // buyout slot != count
    assert(!ParseWon("2589:0:1:0:3:0:0:0:0:0:0:0:", "Player-1-00000007:156:3:0", 0).has_value());    // caller must name auction
    assert(!ParseWon("2589:0:1:31:3:0:0:0:0:0:0:0:", "Player-1-00000007:156:156:0", 30).has_value()); // mismatched item auction

    // Non-commodity Won mail: subject carries auctionId, buyout slot carries price.
    auto itemWon = ParseWon("2589:0:1:30:3:0:0:0:0:0:0:0:", "Player-1-00000007:156:156:0", 30);
    assert(itemWon && itemWon->auction == 30 && itemWon->price == 156);

    // Commodity Sold mail: subject auctionId == 0, body "{Player-realm-HEX}:{price}:{quantity}:{deposit}:{cut}:0"
    auto sold = ParseSold("2589:0:2:0:3:0:0:0:0:0:0:0:", "Player-1-00000008:156:3:10:7:0", 30);
    assert(sold && sold->auction == 30 && sold->count == 3 && sold->buyer == 8 && sold->bid == 156 &&
           sold->buyout == 156 && sold->deposit == 10 && sold->fee == 7 && sold->amount == 159);
    assert(!ParseSold("2589:0:2:0:3:0:0:0:0:0:0:0:", "Player-1-00000008:156:2:10:7:0", 30).has_value());   // wrong quantity
    assert(!ParseSold("2589:0:2:0:3:0:0:0:0:0:0:0:", "Player-1-00000008:156:3:1001:7:0", 30).has_value()); // deposit > 1000
    assert(!ParseSold("2589:0:2:0:3:0:0:0:0:0:0:0:", "Player-1-00000008:156:3:0:156:0", 30).has_value());  // zero net proceeds
    assert(!ParseSold("2589:0:2:0:21:0:0:0:0:0:0:0:", "Player-1-00000008:156:21:10:7:0", 30).has_value()); // count > 20
}

void RecipesAndFences()
{
    assert(RecipeOutput(kLinenBandageSpell) == kLinenBandage);
    assert(RecipeOutput(kHeavyLinenBandageSpell) == kHeavyLinenBandage);
    assert(RecipeOutput(9999) == 0);

    assert(RequiredLinen(kLinenBandageSpell, { { std::int32_t(kLinen), 1 }, { 0, 0 } }, { kLinenBandage }) == 1);
    assert(RequiredLinen(kHeavyLinenBandageSpell, { { std::int32_t(kLinen), 2 } }, { kHeavyLinenBandage }) == 2);
    assert(RequiredLinen(kHeavyLinenBandageSpell, { { std::int32_t(kLinen), 1 } }, { kHeavyLinenBandage }) == 0);
    assert(RequiredLinen(kLinenBandageSpell, { { 2592, 1 } }, { kLinenBandage }) == 0);   // Wool Cloth rejected
    assert(RequiredLinen(kLinenBandageSpell, { { std::int32_t(kLinen), 1 } }, { kLinenBandage, kHeavyLinenBandage }) == 0);

    assert(RouteSnapshot(false, 6, 0, 1, 501) == "6:0:1:501");
    assert(RouteSnapshot(true, 6, 0, 1, 601) == "mailbox:6:0:1:601");
    assert(RouteSnapshot(false, 7, 0, 1, 501) != RouteSnapshot(false, 6, 0, 1, 501));   // native generation fences route
    assert(Join("head", { 7, 30, 156 }) == "head:7:30:156");

    ListingReceipt lr{ kBoot, 6, 10000, 7, 30, 77, kLinen, 3, 156, 156, 10, 2000, 1990 };
    assert(ListingValid(lr));
    ListingReceipt badListing = lr;
    badListing.moneyAfter = 1991;   // deposit delta mismatch
    assert(!ListingValid(badListing));
    badListing = lr;
    badListing.moneyBefore = 109;
    badListing.moneyAfter = 99;     // below 100c reserve
    assert(!ListingValid(badListing));

    PurchaseReceipt pr{ kBoot, kDecision, "snap:buy", "90", 6, 10000, 8, 7, 30, 77, 3, 156, 2000, 1844, 2, 0, 0,
                        kHeavyLinenBandageSpell, kHeavyLinenBandage };
    assert(PurchaseValid(pr));
    PurchaseReceipt badPurchase = pr;
    badPurchase.seller = 8;         // self-purchase rejected
    assert(!PurchaseValid(badPurchase));
    badPurchase = pr;
    badPurchase.outputCarried = 1;  // carried bandage output blocks deficit purchase
    assert(!PurchaseValid(badPurchase));
    badPurchase = pr;
    badPurchase.walletBefore = 1155;
    badPurchase.walletAfter = 999;  // below 1000c buyer reserve
    assert(!PurchaseValid(badPurchase));

    PickupReceipt pkr{ kBoot, kDecision, "snap:pick", "700", 6, 10000, 8, 7, 401, 30, 77, 3, 156, 1844, 0, 3, 0, 35 };
    assert(PickupValid(pkr));
    PickupReceipt badPickup = pkr;
    badPickup.carriedAfter = 2;     // inventory gain != quantity
    assert(!PickupValid(badPickup));

    Sale sale{ 30, kLinen, 3, 8, 156, 156, 10, 7, 159 };
    CollectionReceipt cr{ kBoot, kDecision, "snap:col", 6, 10000, 7, 402, sale, 1990, 2149 };
    assert(CollectionValid(cr));
    CollectionReceipt badCollection = cr;
    badCollection.sale.buyer = 7;   // self-sale rejected
    assert(!CollectionValid(badCollection));
    badCollection = cr;
    badCollection.moneyAfter = 2148;
    assert(!CollectionValid(badCollection));
}

void WitnessLedgersAndJson()
{
    Ledger<ListingReceipt> listings([](ListingReceipt const& r) { return r.auction; },
                                    [](ListingReceipt const& r) { return r.itemGuid; });
    ListingReceipt base{ kBoot, 6, 10000, 7, 30, 77, kLinen, 3, 156, 156, 10, 2000, 1990 };
    assert(listings.Record(base));
    assert(!listings.Record(base));   // duplicate auction id rejected

    assert(listings.Read(77, 7, 6, kBoot, 10000).has_value());
    assert(listings.Read(77, 7, 6, kBoot, 10000 + kWitnessKeepMs).has_value());
    assert(!listings.Read(77, 7, 6, kBoot, 10000 + kWitnessKeepMs + 1).has_value());   // > 5 min TTL
    assert(!listings.Read(77, 7, 6, kBoot, 9999).has_value());                         // observed in future
    assert(!listings.Read(77, 7, 7, kBoot, 10000).has_value());                        // wrong native generation
    assert(!listings.Read(77, 7, 6, kOtherBoot, 10000).has_value());                   // wrong boot
    assert(!listings.Read(77, 8, 6, kBoot, 10000).has_value());                        // wrong body

    // Bounded 8-entry FIFO per body.
    for (std::uint32_t i = 1; i <= 8; ++i)
    {
        ListingReceipt next = base;
        next.auction = 100 + i;
        next.itemGuid = 200 + i;
        assert(listings.Record(next));
    }
    assert(!listings.Read(77, 7, 6, kBoot, 10000).has_value());    // 1st evicted on 9th insert
    assert(listings.Read(201, 7, 6, kBoot, 10000).has_value());    // 2nd..9th retained
    assert(listings.Read(208, 7, 6, kBoot, 10000).has_value());

    std::string const ljson = ListingJson(base);
    assert(ljson.find("\"format\":\"native-auction-listing-v1\"") != std::string::npos);
    assert(ljson.find("\"auction_id\":30") != std::string::npos);
    assert(ljson.find("\"durability_verified\":false") != std::string::npos);

    PurchaseReceipt pr{ kBoot, kDecision, "snap:buy", "90", 6, 10000, 8, 7, 30, 77, 3, 156, 2000, 1844, 2, 0, 0,
                        kHeavyLinenBandageSpell, kHeavyLinenBandage };
    assert(PurchaseJson(pr, false).find("\"purchase_decision_id\"") == std::string::npos);
    assert(PurchaseJson(pr, true).find("\"format\":\"native-auction-purchase-v1\"") != std::string::npos);
    assert(PurchaseJson(pr, true).find("\"deficit_count\":2") != std::string::npos);
    assert(PurchaseJson(pr, true).find("\"excess_quantity\":1") != std::string::npos);

    PickupReceipt pkr{ kBoot, kDecision, "snap:pick", "700", 6, 10000, 8, 7, 401, 30, 77, 3, 156, 1844, 0, 3, 0, 35 };
    assert(PickupJson(pkr, false).find("\"pickup_decision_id\"") == std::string::npos);
    assert(PickupJson(pkr, true).find("\"format\":\"native-auction-pickup-v1\"") != std::string::npos);
    assert(PickupJson(pkr, true).find("\"carried_after\":3") != std::string::npos);

    Sale sale{ 30, kLinen, 3, 8, 156, 156, 10, 7, 159 };
    CollectionReceipt cr{ kBoot, kDecision, "snap:col", 6, 10000, 7, 402, sale, 1990, 2149 };
    assert(CollectionOfferJson(cr, "snap:col", "700", 10000).find("\"collect_copper\":159") != std::string::npos);
    assert(CollectionJson(cr).find("\"collection_decision_id\":\"" + kDecision + "\"") != std::string::npos);
    cr.collectionDecision.clear();
    assert(CollectionJson(cr).find("\"collection_decision_id\"") == std::string::npos);
}

} // namespace

int main()
{
    Permits();
    CommoditySliceSemantics();
    MailFormat();
    RecipesAndFences();
    WitnessLedgersAndJson();
    std::cout << "PASS owned auction: permits, commodity slice, mail format, fences, witness ledgers\n";
    return 0;
}
