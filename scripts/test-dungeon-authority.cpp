#include "../runtime/native/AiMmoDungeonAuthority.h"
#include <cassert>

using namespace AiMmoDungeonAuthority;
std::string Id(unsigned n)
{
    auto suffix = std::to_string(n);
    return "00000000-0000-4000-8000-" + std::string(12 - suffix.size(), '0') + suffix;
}
Request Fixture()
{
    Request r; r.run = Id(1); r.dispatch = Id(2); r.boot = Id(3);
    r.body = 10; r.dungeon = 6; r.map = 36; r.team = 0; r.expires = 301000;
    for (unsigned i = 0; i < 5; ++i) r.roster[i] = {10 + i, i == 0 ? 2u : i == 1 ? 4u : 8u, 50 + i, Id(10 + i)};
    return r;
}
int main()
{
    auto selected = [](uint32_t body) { return body >= 10 && body <= 109; };
    auto r = Fixture();
    assert(Valid(r, 1000, selected));
    for (unsigned field = 0; field < 16; ++field)
    {
        auto bad = r;
        switch(field) {
        case 0: bad.run = "bad"; break; case 1: bad.dispatch = "bad"; break;
        case 2: bad.boot = "bad"; break; case 3: bad.dungeon = 7; break;
        case 4: bad.map = 37; break; case 5: bad.team = 2; break;
        case 6: bad.expires = 1000; break; case 7: ++bad.expires; break;
        case 8: bad.body = 99; break; case 9: bad.roster[4].body = 110; break;
        case 10: bad.roster[2].body = 10; break; case 11: bad.roster[2].generation = 0; break;
        case 12: bad.roster[2].lease = bad.roster[0].lease; break;
        case 13: bad.roster[3].role = 2; break; case 14: bad.roster[0].role = 3; break;
        case 15: std::swap(bad.roster[0], bad.roster[1]); break;
        }
        assert(!Valid(bad, 1000, selected));
    }
    Ledger ledger;
    assert(!ledger.Admit(r, 1000, 11, 50, r.boot, true, selected));
    assert(!ledger.Admit(r, 1000, 10, 51, r.boot, true, selected));
    assert(!ledger.Admit(r, 1000, 10, 50, Id(4), true, selected));
    assert(!ledger.Admit(r, 1000, 10, 50, r.boot, false, selected));
    assert(ledger.Admit(r, 1000, 10, 50, r.boot, true, selected));
    assert(!ledger.Admit(r, 1001, 10, 50, r.boot, true, selected));
    assert(ledger.Current(1001, 50, r.boot));
    assert(!ledger.Current(999, 50, r.boot));
    assert(!ledger.Current(r.expires, 50, r.boot));
    assert(!ledger.Current(1001, 51, r.boot));
    assert(!ledger.Current(1001, 50, Id(4)));
    unsigned calls = 0;
    auto reserve = [&](Request const& request, Member const& owner) {
        ++calls; assert(request == r); assert(owner.lease == Id(10)); return true;
    };
    auto altered = r; altered.roster[4].generation++;
    assert(!ledger.Consume(altered, 1001, 10, 50, r.boot, true, reserve));
    assert(calls == 0);
    assert(ledger.Consume(r, 1001, 10, 50, r.boot, true, reserve));
    assert(!ledger.Consume(r, 1002, 10, 50, r.boot, true, reserve));
    assert(calls == 1);
    assert(!ledger.Revoke(Id(11), 50)); assert(!ledger.Revoke(Id(10), 51));
    assert(ledger.Revoke(Id(10), 50)); assert(!ledger.Current(1002, 50, r.boot));
    assert(!ledger.Admit(r, 1002, 10, 50, r.boot, true, selected));
    auto other = r; other.run = Id(4); other.dispatch = Id(5); other.roster[0].lease = Id(6);
    assert(ledger.Admit(other, 1002, 10, 50, r.boot, true, selected));
    assert(!ledger.Consume(other, 1003, 10, 50, r.boot, true, [](auto const&, auto const&) { return false; }));
    assert(!ledger.Consume(other, 1004, 10, 50, r.boot, true, reserve));
    assert(!ledger.Admit(other, 1004, 10, 50, r.boot, true, selected));
    for (unsigned mode = 0; mode < 4; ++mode) {
        Ledger expired; assert(expired.Admit(r, 1000, 10, 50, r.boot, true, selected));
        unsigned count = 0;
        assert(!expired.Consume(r, mode == 0 ? r.expires : mode == 1 ? 999 : 1001,
            10, mode == 2 ? 51 : 50, r.boot, mode != 3, [&](auto const&, auto const&) { ++count; return true; }));
        assert(count == 0); assert(!expired.Current(1002, 50, r.boot));
    }
    // Restart must consult durable replay protection, never inherit old state.
    Ledger restarted; assert(restarted.Admit(r, 1000, 10, 50, r.boot, true, selected));
    assert(!restarted.Consume(r, 1001, 10, 50, r.boot, true, [](auto const&, auto const&) { return false; }));
    assert(!restarted.Current(1002, 50, r.boot));
    auto peer = r; peer.body = 11; assert(SameRun(r, peer));
    peer.roster[4].lease = Id(99); assert(!SameRun(r, peer));
    for (unsigned mode = 0; mode < 3; ++mode) {
        Ledger seen; assert(seen.Admit(r, 1000, 10, 50, r.boot, true, selected));
        assert(seen.Revoke(Id(10), 50));
        auto duplicate = r;
        if (mode != 0) duplicate.run = Id(50);
        if (mode != 1) duplicate.dispatch = Id(51);
        if (mode != 2) duplicate.roster[0].lease = Id(52);
        assert(!seen.Admit(duplicate, 1001, 10, 50, r.boot, true, selected));
    }
    // Expiry automatically frees the slot without extending or replaying it.
    Ledger renewal; assert(renewal.Admit(r, 1000, 10, 50, r.boot, true, selected));
    auto next = other; next.expires = r.expires + 300000;
    assert(renewal.Admit(next, r.expires, 10, 50, r.boot, true, selected));
    assert(!renewal.Consume(next, r.expires + 1, 11, 50, r.boot, true, reserve));
    assert(!renewal.Current(r.expires + 1, 50, r.boot));
    Ledger reboot; assert(reboot.Admit(r, 1000, 10, 50, r.boot, true, selected));
    auto newBoot = other; newBoot.boot = Id(60); newBoot.roster[0].generation = 99;
    assert(reboot.Admit(newBoot, 1001, 10, 99, newBoot.boot, true, selected));
    assert(!reboot.Current(1002, 50, r.boot));
    assert(reboot.Current(1002, 99, newBoot.boot));
    Ledger exception; assert(exception.Admit(r, 1000, 10, 50, r.boot, true, selected));
    try {
        exception.Consume(r, 1001, 10, 50, r.boot, true, [](auto const&, auto const&) -> bool { throw 1; });
        assert(false);
    } catch (int) {}
    assert(!exception.Current(1002, 50, r.boot));
    // Saturation fails closed; no eviction of a used identity for recovery.
    Ledger full;
    for (unsigned i = 0; i < 128; ++i) {
        auto next = r; next.run = Id(1000 + i); next.dispatch = Id(2000 + i); next.roster[0].lease = Id(3000 + i);
        assert(full.Admit(next, 1000, 10, 50, r.boot, true, selected));
        assert(full.Revoke(next.roster[0].lease, 50));
    }
    assert(!full.Admit(r, 1000, 10, 50, r.boot, true, selected));
}
