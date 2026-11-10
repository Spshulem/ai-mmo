// Standalone tests for the engine-free F15 material trade pieces:
//   AiSoulMaterialTradeCore.h: the dynamic delivery permit registry, term / fund / measure bounds, the fence and receipt
//   TradeCommitWitness.h (patch 0011, TrinityCore): the trade's save observation
// Ports the native assertions of the 3.3.5 realm's runtime/native/rendezvous.test.cpp (AiMmoMaterialTradePermit.h) and
// the AiMmoTradeCompletion semantics (an abandoned callback stays pending; first completion wins).
//
// Build (forever-dev container, staged tree with the patches applied):
//   g++ -std=c++20 -Wall -Wextra -Werror -I /src/src/modules/AiSoulBridge -I /src/src/server/game/Entities/Player
//       material-trade.test.cpp -o /tmp/material-trade-test && /tmp/material-trade-test

#include "AiSoulMaterialTradeCore.h"
#include "TradeCommitWitness.h"

#include <cassert>
#include <iostream>
#include <memory>

using namespace AiSoul::MaterialTrade;

namespace
{

std::string const kMeeting = "11111111-1111-4111-8111-111111111111";

void Permits()
{
    TradePermits trades;
    TradePermit trade{ "33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444", kMeeting,
                       "55555555-5555-4555-8555-555555555555", 70, 80, 30, 100, 2589, 5, 20, 2, 100, 700, 800, 1900 };
    using Grant = TradePermits::GrantResult;
    unsigned claims = 0;
    assert(trades.Grant(trade, 1000, [&] { ++claims; return true; }) == Grant::Granted);
    assert(trades.Grant(trade, 1100, [&] { ++claims; return true; }) == Grant::Duplicate && claims == 1);
    TradePermit changed = trade;
    changed.price = 21;
    assert(trades.Grant(changed, 1100, [&] { ++claims; return true; }) == Grant::Rejected && claims == 1);
    assert(trades.AllowsExecution(trade.commitment, 700, 800, 100, 2589, 5, 20, 2, 100, 1899));
    assert(!trades.AllowsExecution(trade.commitment, 701, 800, 100, 2589, 5, 20, 2, 100, 1899));   // another body
    assert(!trades.AllowsExecution(trade.commitment, 700, 800, 100, 2589, 5, 21, 2, 100, 1899));   // other terms
    assert(!trades.AllowsExecution(trade.commitment, 700, 800, 100, 2589, 5, 20, 2, 100, 1900));   // expired
    assert(trades.ConsumeExecution(trade.commitment, 700, 800, 100, 2589, 5, 20, 2, 100, 1899));
    assert(!trades.ConsumeExecution(trade.commitment, 700, 800, 100, 2589, 5, 20, 2, 100, 1899));  // one execution
    TradePermits restarted;
    assert(restarted.Grant(trade, 1000, [] { return false; }) == Grant::Rejected);              // the claim fences restarts
    for (unsigned invalid = 0; invalid < 7; ++invalid)
    {
        TradePermit bad = trade;
        bad.commitment = "66666666-6666-4666-8666-66666666666" + std::to_string(invalid);
        if (invalid == 0) bad.operation = "../../escape";
        if (invalid == 1) bad.recipient = bad.supplier;
        if (invalid == 2) bad.recipientBody = bad.supplierBody;
        if (invalid == 3) bad.expires = 1000 + kPermitMaxMs + 1;
        if (invalid == 4) bad.spawn = 0;
        if (invalid == 5) bad.count = kMaxItems + 1;
        if (invalid == 6) bad.expires = 1000;
        assert(restarted.Grant(bad, 1000, [&] { ++claims; return true; }) == Grant::Rejected);
    }
    assert(claims == 1);
    // At most 20 outstanding permits.
    TradePermits full;
    for (unsigned i = 0; i < 21; ++i)
    {
        TradePermit p = trade;
        p.commitment = "77777777-7777-4777-8777-" + std::string(12 - std::to_string(i).size(), '0') + std::to_string(i);
        assert(full.Grant(p, 1000, [] { return true; }) == (i < 20 ? Grant::Granted : Grant::Rejected));
    }
}

void Bounds()
{
    Terms t{ "11111111-1111-4111-8111-111111111111", 100, 2589, 5, 20, 2, 100 };
    assert(TermsValid(t));
    Terms bad = t;
    bad.trial = "short";
    assert(!TermsValid(bad));
    bad = t;
    bad.count = 0;
    assert(!TermsValid(bad));
    bad = t;
    bad.stack = 0;
    assert(!TermsValid(bad));

    // measure(): supplier holds count + reserve, recipient room for count, wallets within bounds.
    Balances b{ 7, 1, 100, 120 };
    assert(MeasureBounds(b, t) && Funded(b, t));
    assert(!MeasureBounds(Balances{ 6, 1, 100, 120 }, t) && !Funded(Balances{ 6, 1, 100, 120 }, t));   // reserve
    assert(!MeasureBounds(Balances{ 7, 99996, 100, 120 }, t));                                         // recipient full
    assert(!MeasureBounds(Balances{ 7, 1, 100, 119 }, t) && !Funded(Balances{ 7, 1, 100, 119 }, t));   // gold reserve
    assert(!MeasureBounds(Balances{ 7, 1, kMaxCopper - 19, 120 }, t));                                 // supplier wallet
    assert(!MeasureBounds(Balances{ 7, 1, 100, std::uint64_t(kMaxCopper) + 1 }, t));

    std::string const snap = MeasureSnapshot(70, 80, 1, 6, 255, 23, t, b);
    assert(snap == "material_trade|supplier=70|recipient=80|recipient_generation=1|recipient_native=6|bag=255|slot=23|stack=100"
                   "|item=2589|count=5|price=20|supplier_reserve=2|recipient_gold_reserve=100|si=7|ri=1|sg=100|rg=120");
    assert(MeasureSnapshot(70, 80, 1, 6, 255, 23, t, Balances{ 7, 1, 101, 120 }) != snap);   // any balance change fences
    assert(MeasureSnapshot(70, 80, 2, 6, 255, 23, t, b) != snap);                            // a relogged recipient fences
    assert(UnmeasuredSnapshot("apart") != snap);

    std::string const json = ResultJson(true, Persistence::Committed, b, Balances{ 2, 6, 120, 100 });
    assert(json == "{\"attempted\":true,\"persistence\":\"committed\",\"supplier_inventory\":{\"before\":7,\"after\":2},"
                   "\"recipient_inventory\":{\"before\":1,\"after\":6},\"supplier_money\":{\"before\":100,\"after\":120},"
                   "\"recipient_money\":{\"before\":120,\"after\":100}}");
    assert(std::string(PersistenceName(Persistence::Unconfirmed)) == "unconfirmed");
    assert(std::string(PersistenceName(Persistence::Pending)) == "pending");
    assert(std::string(PersistenceName(Persistence::Failed)) == "failed");
}

void Witness()
{
    using State = TradeCommitWitness::State;
    auto publisher = std::make_shared<TradeCommitWitness>();
    std::shared_ptr<TradeCommitWitness const> observer = publisher;
    assert(observer->Read() == State::Pending);
    publisher->Complete(true);
    assert(observer->Read() == State::Committed);
    publisher->Complete(false);
    assert(observer->Read() == State::Committed);   // the first completion wins
    publisher.reset();
    assert(observer->Read() == State::Committed);   // no retained TradeData / Player pointer

    auto failed = std::make_shared<TradeCommitWitness>();
    failed->Complete(false);
    failed->Complete(true);
    assert(failed->Read() == State::Failed);

    auto abandoned = std::make_shared<TradeCommitWitness>();
    observer = abandoned;
    abandoned.reset();
    assert(observer->Read() == State::Pending);     // a discarded callback is not failure, nor success
}

} // namespace

int main()
{
    Permits();
    Bounds();
    Witness();
    assert(Uuid("11111111-1111-4111-8111-111111111111") && !Uuid("11111111-1111-4111-8111-11111111111G") && !Uuid(""));
    std::cout << "PASS material trade: permits, bounds, fence, receipt, commit witness\n";
    return 0;
}
