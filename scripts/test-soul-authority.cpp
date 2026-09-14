#include "../runtime/native/AiMmoSoulAuthority.h"
#include <cassert>
#include <iostream>
#include <thread>
#include <atomic>

int main()
{
    using namespace AiMmoSoulAuthority;
    Ledger ledger;
    std::string id = "00000000-0000-4000-8000-000000000001";
    assert(!ledger.Begin(id, 20, "follow;logout", 100));
    assert(!ledger.Begin("bad", 20, "follow", 100));
    assert(ledger.Enqueue(20, "invite", 100).empty());
    assert(ledger.Begin(id, 20, "invite", 100));
    assert(ledger.Enqueue(21, "invite", 101).empty());
    assert(ledger.Enqueue(20, "follow", 101).empty());
    assert(ledger.Enqueue(20, "invite", 101) == id);
    assert(ledger.Enqueue(20, "invite", 102).empty());
    assert(ledger.End(id));
    assert(!ledger.Consume("", 20, "invite", 103)); // preexisting legacy queue
    std::atomic<int> winners{0};
    std::thread a([&] { if (ledger.Consume(id, 20, "invite", 103)) ++winners; });
    std::thread b([&] { if (ledger.Consume(id, 20, "invite", 103)) ++winners; });
    a.join(); b.join(); assert(winners == 1);
    assert(!ledger.Begin(id, 20, "invite", 104));
    Ledger nextSession;
    assert(nextSession.Generation() != ledger.Generation());
    assert(!nextSession.Consume(id, 20, "invite", 105));
    auto reconnect = "00000000-0000-4000-8000-000000000002";
    assert(ledger.Begin(reconnect, 20, "follow", 200, 99));
    assert(ledger.Enqueue(20, "follow", 201, 98).empty());
    assert(ledger.Enqueue(20, "follow", 201, 99) == reconnect);
    assert(ledger.End(reconnect));
    assert(!ledger.Consume(reconnect, 20, "follow", 202, 100));
    for (int i = 0; i < 100; ++i)
    {
        auto next = "00000000-0000-4000-8000-0000000001" + std::string(1, "0123456789abcdef"[i / 16]) + "0123456789abcdef"[i % 16];
        assert(ledger.Begin(next, 20, "leave", 1000));
        assert(ledger.Enqueue(20, "leave", 1001) == next);
        assert(ledger.End(next));
        assert(!ledger.Consume(next, 20, "leave", 6000));
        assert(!ledger.Begin(next, 20, "leave", 6001));
    }
    assert(ledger.Status().find("consumed=1") != std::string::npos);
    // Interrupted adapter cleanup must not lock this session forever. Expiry
    // frees the slot, but never makes the old decision eligible for replay.
    for (bool enqueue : {false, true})
    {
        Ledger interrupted;
        auto replacement = "00000000-0000-4000-8000-000000000003";
        assert(interrupted.Begin(id, 20, "follow", 100));
        if (enqueue) assert(interrupted.Enqueue(20, "follow", 101) == id);
        assert(!interrupted.Begin(replacement, 20, "leave", 5099));
        assert(interrupted.Begin(replacement, 20, "leave", 5100));
        assert(!interrupted.End(id)); // late cleanup cannot cancel replacement
        assert(!interrupted.Consume(id, 20, "follow", 5101));
        assert(interrupted.Enqueue(20, "leave", 5101) == replacement);
        assert(interrupted.End(replacement));
        assert(interrupted.Consume(replacement, 20, "leave", 5102));
        assert(!interrupted.Begin(id, 20, "follow", 5103));
    }
    std::cout << "PASS native soul command permits: 100 expiry/replay cases, concurrency, identity, session and command bounds\n";
}
