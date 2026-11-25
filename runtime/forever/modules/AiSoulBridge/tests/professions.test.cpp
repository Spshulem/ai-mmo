// Standalone tests for the engine-free F13/F14 core (AiSoulProfessionsCore.h).
// Ports runtime/native/spell-completion.test.cpp (the finish observer's record) and
// the native assertions of scripts/test-reagent-{travel,expiry,priority,vendor-source}.py
// (the bounded reagent intention), plus the lease fence strings and quote arithmetic.
//
// Build (forever-dev container, staged tree):
//   g++ -std=c++20 -Wall -Wextra -Werror -I /src/src/modules/AiSoulBridge professions.test.cpp -o /tmp/professions-test
//   && /tmp/professions-test

#include "AiSoulProfessionsCore.h"

#include <cassert>
#include <cstring>
#include <iostream>
#include <memory>

using namespace AiSoul::Professions;

namespace
{

void SpellCompletion()
{
    // spell-completion.test.cpp: first terminal result wins; a destroyed publisher is not success.
    auto publisher = std::make_shared<std::atomic<std::uint8_t>>(0);
    std::shared_ptr<std::atomic<std::uint8_t> const> observer = publisher;
    assert(ReadFinish(*observer) == Completion::Pending);
    PublishFinish(*publisher, true);
    assert(ReadFinish(*observer) == Completion::Succeeded);
    PublishFinish(*publisher, false);
    assert(ReadFinish(*observer) == Completion::Succeeded);
    publisher.reset();
    assert(ReadFinish(*observer) == Completion::Succeeded); // no retained Spell pointer

    auto failed = std::make_shared<std::atomic<std::uint8_t>>(0);
    PublishFinish(*failed, false);
    PublishFinish(*failed, true);
    assert(ReadFinish(*failed) == Completion::Failed);

    auto abandoned = std::make_shared<std::atomic<std::uint8_t>>(0);
    observer = abandoned;
    abandoned.reset();
    assert(ReadFinish(*observer) == Completion::Pending); // destruction is not success
    assert(std::strcmp(CompletionName(Completion::Pending), "pending") == 0);
    assert(std::strcmp(CompletionName(Completion::Succeeded), "succeeded") == 0);
    assert(std::strcmp(CompletionName(Completion::Failed), "failed") == 0);
}

void ReagentIntention()
{
    ReagentLease lease;
    assert(!lease.valid && lease.selectionResult == 0 && std::strcmp(lease.selectionReason, "none") == 0);
    assert(!lease.Active(1000, true, 7, 0));
    // Incomplete terms never make a lease.
    lease.Start(1000, 2331, 0, 2, 29909);
    assert(!lease.valid);
    lease.Start(1000, 2331, 3371, 2, 29909);
    assert(lease.valid);
    // Only the current reagent intention approaches within interaction range; never widened.
    assert(lease.ApproachRadius(5.0f, 1100, true, 29909) == kApproachYards);
    assert(lease.ApproachRadius(1.0f, 1100, true, 29909) == 1.0f);
    assert(lease.ApproachRadius(5.0f, 1100, false, 29909) == 5.0f);
    assert(lease.ApproachRadius(5.0f, 1100, true, 1) == 5.0f);
    assert(lease.ApproachRadius(5.0f, 1000 + kReagentTripMs, true, 29909) == 5.0f);
    // Active while eligible, the same vendor and still short; five minutes at most.
    assert(lease.Active(2000, true, 29909, 1));
    assert(!lease.Active(2000, true, 29909, 2) && !lease.valid); // acquired: owned >= needed
    lease.Start(1000, 2331, 3371, 2, 29909);
    assert(!lease.Active(2000, false, 29909, 0) && !lease.valid);
    lease.Start(1000, 2331, 3371, 2, 29909);
    assert(!lease.Active(2000, true, 1, 0) && !lease.valid);
    lease.Start(1000, 2331, 3371, 2, 29909);
    assert(lease.Active(1000 + kReagentTripMs - 1, true, 29909, 0));
    assert(!lease.Active(1000 + kReagentTripMs, true, 29909, 0));
    // getMSTime wraps: elapsed time is unsigned arithmetic.
    lease.Start(0xFFFFFF00u, 2331, 3371, 2, 29909);
    assert(lease.Active(0x00000100u, true, 29909, 0));
    // Selection evidence is separate from the lease and from purchase.
    lease.Reject(5, "vendor_not_found");
    assert(lease.selectionResult == 2 && lease.selectionMs == 5 && std::strcmp(lease.selectionReason, "vendor_not_found") == 0);
    lease.Accept(6);
    assert(lease.selectionResult == 1 && std::strcmp(lease.selectionReason, "none") == 0);
}

void Fences()
{
    Recipe r;
    r.spell_id = 2963;
    r.skill_id = 197;
    r.required_rank = 1;
    r.output = { 2996, 1 };
    r.reagents = { { 2589, 2 } };
    assert(CraftSnapshot(0, 0, r, 15, 0, { { 2589, 7 } }) ==
           "craft|map=0|instance=0|spell=2963|skill=197|required=1|rank=15|output=2996:1|reagents=2589:2|output_before=0|carried=2589:7");
    // Any changed rank, carried input or output changes the fence.
    assert(CraftSnapshot(0, 0, r, 16, 0, { { 2589, 7 } }) != CraftSnapshot(0, 0, r, 15, 0, { { 2589, 7 } }));
    assert(CraftSnapshot(0, 0, r, 15, 1, { { 2589, 7 } }) != CraftSnapshot(0, 0, r, 15, 0, { { 2589, 7 } }));
    assert(CraftSnapshot(0, 0, r, 15, 0, { { 2589, 6 } }) != CraftSnapshot(0, 0, r, 15, 0, { { 2589, 7 } }));
    assert(TrainSnapshot(42, 0, 0, 2386, 197, 50) == "train|trainer=42|map=0|instance=0|spell=2386|skill=197|cost=50");
    assert(BuySnapshot(9, 1, 0, r, 2320, 3, 1, 0, 10) ==
           "buy|vendor=9|map=1|instance=0|spell=2963|skill=197|output=2996:1|item=2320|slot=3|buy_count=1|owned=0|cost=10");
    assert(TravelSnapshot(0, 0, 2963, 2589, 1) == "reagent|map=0|instance=0|spell=2963|item=2589|owned=1");
}

void Quotes()
{
    // cost <= cap, reserve <= money, cost <= money - reserve.
    assert(Funded(100, 100, 50, 150));
    assert(Funded(101, 200, 50, 151));
    assert(!Funded(102, 200, 50, 151));
    assert(!Funded(100, 99, 0, 1000));
    assert(!Funded(0, 0, 51, 50));
    assert(Funded(0, 0, 50, 50));
    // One craft only; banked stock counts; never stockpile blindly.
    assert(PurchaseFits(2, 0, 1));
    assert(PurchaseFits(2, 1, 1));
    assert(!PurchaseFits(2, 2, 1));
    assert(!PurchaseFits(2, 1, 2));
    assert(!PurchaseFits(0, 0, 1));
    assert(!PurchaseFits(40, 0, 21));
}

} // namespace

int main()
{
    SpellCompletion();
    ReagentIntention();
    Fences();
    Quotes();
    std::cout << "professions core: completion record, reagent intention, fences and quote arithmetic PASS\n";
    return 0;
}
