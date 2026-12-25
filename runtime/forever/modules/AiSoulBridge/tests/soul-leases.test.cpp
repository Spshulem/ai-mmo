// Standalone test for AiSoulLeases.h (protocol v2 reader + lease core).
// Build: c++ -std=c++20 -Wall -Wextra -Werror -I runtime/forever/modules/AiSoulBridge
//        runtime/forever/modules/AiSoulBridge/tests/soul-leases.test.cpp -o /tmp/soul-leases-test
#include "AiSoulLeases.h"

#include <cassert>
#include <iostream>
#include <stdexcept>

using namespace AiSoul;

namespace
{

struct World
{
    std::map<std::uint64_t, BodyState> bodies;
    std::vector<std::string> events;
    std::string snapshot = BodySnapshot(0, 0, 1, true, 12);
};

std::size_t Count(World const& w, std::string const& needle)
{
    std::size_t n = 0;
    for (std::string const& e : w.events)
        n += e.find(needle) != std::string::npos;
    return n;
}

std::size_t Terminals(World const& w, std::string const& id)
{
    std::size_t n = 0;
    for (std::string const& e : w.events)
        n += e.find("\"lease_id\":\"" + id + "\"") != std::string::npos && e.find("\"terminal\":true") != std::string::npos;
    return n;
}

struct Probe : NativeLease
{
    static inline int cancels = 0;
    static inline bool boom = false;
    AdmitResult Admit(LeaseCall const&, std::string const& params) override
    {
        if (params.find("throw") != std::string::npos)
            throw std::runtime_error("admit boom");
        AdmitResult r;
        r.admitted = params.find("deny") == std::string::npos;
        r.native_reason = r.admitted ? "ok" : "busy";
        r.phase = "running";
        if (params.find("instant") != std::string::npos)
        {
            r.immediate = true;
            r.outcome = LeaseOutcome{ "completed", true, {}, "{\"instant\":true}" };
        }
        return r;
    }
    StepResult Step(LeaseCall const&, std::string const&, std::string const&) override
    {
        StepResult r;
        r.outcome = LeaseOutcome{ "dispatched", false, {}, {} };
        return r;
    }
    std::optional<LeaseOutcome> Poll(LeaseCall const&) override
    {
        if (boom)
            throw std::runtime_error("poll boom");
        return std::nullopt;
    }
    void Cancel(LeaseCall const&, std::string const&) override { ++cancels; }
};

} // namespace

int main()
{
    World w;
    w.bodies[900] = BodyState{ nullptr, 2, 41 };
    SoulProtocol p("boot-a", SoulProtocol::Hooks{
        [&w](std::uint64_t guid) -> std::optional<BodyState> {
            auto it = w.bodies.find(guid);
            return it == w.bodies.end() ? std::nullopt : std::optional<BodyState>(it->second);
        },
        [&w](std::string ev) { w.events.push_back(std::move(ev)); },
        [](std::string const&) {},
    });
    p.RegisterReader("body", [&w](ReaderCall const& c) {
        ReaderResult r;
        r.snapshot = w.snapshot;
        r.json = "{\"observed_at_ms\":" + std::to_string(c.now_ms) + ",\"snapshot\":" + JsonQuote(r.snapshot) + "}";
        return r;
    });
    p.RegisterLeaseAdapter("wait", WaitLease::Spec());
    LeaseAdapterSpec probe;
    probe.reader = "body";
    probe.steps = { { "go", { "ready" } }, { "dispatch", { "running" } } };
    probe.make = [] { return std::make_unique<Probe>(); };
    p.RegisterLeaseAdapter("probe", std::move(probe));

    std::uint64_t now = 1'000'000;
    assert(BodySnapshot(0, 0, 1, true, 12) == "body|map=0|instance=0|phase=1|alive=1|level=12");
    assert(JsonQuote("a\"b\\\n") == "\"a\\\"b\\\\\\n\"");

    // observe
    auto o = p.Observe(900, 2, { "body" }, "{}", now);
    assert(o.ok && o.data_json.find("\"body\":{\"observed_at_ms\":1000000") != std::string::npos);
    assert(p.Observe(900, 2, { "body", "nope" }, "{}", now).error == "unknown_reader");
    assert(p.Observe(900, 1, { "body" }, "{}", now).error == "stale_generation");
    assert(p.Observe(7, 1, { "body" }, "{}", now).error == "actor_unavailable");

    auto start = [&](std::string id, std::string adapter = "wait", std::string params = "{\"ms\":1000}") {
        LeaseStart s;
        s.lease_id = std::move(id);
        s.adapter = std::move(adapter);
        s.boot_id = "boot-a";
        s.guid = 900;
        s.generation = 2;
        s.native_generation = 41;
        s.expires_at_ms = now + 10'000;
        s.params_json = std::move(params);
        return s;
    };

    // fences
    { auto s = start("f-boot"); s.boot_id = "boot-b"; assert(p.Start(s, now).error == "stale_boot"); }
    { auto s = start("f-gen"); s.generation = 1; assert(p.Start(s, now).error == "stale_generation"); }
    { auto s = start("f-native"); s.native_generation = 40; assert(p.Start(s, now).error == "stale_generation"); }
    { auto s = start("f-away"); s.guid = 7; assert(p.Start(s, now).error == "actor_unavailable"); }
    { auto s = start("f-snap"); s.snapshot = "other"; assert(p.Start(s, now).error == "snapshot_mismatch"); }
    { auto s = start("f-exp"); s.expires_at_ms = now; assert(p.Start(s, now).error == "expired"); }
    assert(p.Start(start("f-ad", "nope"), now).error == "unknown_adapter");
    assert(p.Start(start("f-gen"), now).error == "duplicate_lease");  // every attempt is tombstoned

    // admitted wait lease: step, completion, one terminal
    {
        auto s = start("w1");
        s.snapshot = w.snapshot;
        auto r = p.Start(s, now);
        assert(r.ok && r.data_json.find("\"admitted\":true") != std::string::npos && r.data_json.find("\"phase\":\"waiting\"") != std::string::npos);
        assert(p.Start(start("w1"), now).error == "duplicate_lease");
        auto st = p.Step("w1", "extend", "{\"ms\":500}", now + 1000, now);
        assert(st.ok && st.data_json.find("\"done_at_ms\":1001500") != std::string::npos);
        assert(p.Step("w1", "dispatch", "{}", now + 1000, now).error == "unknown_step");
        assert(p.Step("w1", "extend", "{}", now, now).error == "expired");
        p.FlushDeferred(now);
        p.Tick(now + 1000);
        assert(Terminals(w, "w1") == 0);
        p.Tick(now + 1500);
        assert(Terminals(w, "w1") == 1 && Count(w, "\"waited_ms\":1500") == 1);
        p.Tick(now + 3000);
        assert(Terminals(w, "w1") == 1);
        assert(p.Step("w1", "extend", "{}", now + 9000, now + 3000).error == "lease_terminal");
        assert(p.Cancel("w1", "late", now).ok && Terminals(w, "w1") == 1);
    }

    // probe: wrong phase, step phase change after flush, cancel once
    {
        assert(p.Start(start("p1", "probe", "{}"), now).ok);
        assert(p.Step("p1", "go", "{}", now + 1000, now).error == "wrong_phase");
        assert(p.Step("p1", "dispatch", "{}", now + 1000, now).ok);
        assert(Count(w, "\"phase\":\"dispatched\"") == 0);
        p.FlushDeferred(now);
        assert(Count(w, "\"phase\":\"dispatched\"") == 1);
        assert(p.Cancel("p1", "changed", now).ok && p.Cancel("p1", "again", now).ok);
        assert(Probe::cancels == 1 && Terminals(w, "p1") == 1 && Count(w, "\"phase\":\"cancelled\"") == 1);
        assert(p.Cancel("p-early", "x", now).ok);
        assert(p.Start(start("p-early", "probe", "{}"), now).error == "duplicate_lease");
    }

    // denial and admit exceptions: result first, then one terminal on flush
    {
        auto r = p.Start(start("p-deny", "probe", "{\"deny\":1}"), now);
        assert(!r.ok && r.error == "native_denied" && r.data_json.find("\"native_reason\":\"busy\"") != std::string::npos);
        assert(Terminals(w, "p-deny") == 0);
        p.FlushDeferred(now);
        assert(Terminals(w, "p-deny") == 1 && Count(w, "\"phase\":\"denied\"") == 1);
        assert(p.Start(start("p-throw", "probe", "{\"throw\":1}"), now).error == "engine_error");
        p.FlushDeferred(now);
        assert(Terminals(w, "p-throw") == 1);
        assert(p.Start(start("p-instant", "probe", "{\"instant\":1}"), now).ok);
        p.FlushDeferred(now);
        assert(Terminals(w, "p-instant") == 1 && Count(w, "\"instant\":true") == 1);
    }

    // expiry after grace, with native cancel; once
    {
        Probe::cancels = 0;
        auto s = start("p-exp", "probe", "{}");
        s.expires_at_ms = now + 1000;
        assert(p.Start(s, now).ok);
        p.Tick(now + 1000 + 4999);
        assert(Terminals(w, "p-exp") == 0);
        p.Tick(now + 1000 + 5000);
        assert(Terminals(w, "p-exp") == 1 && Probe::cancels == 1 && Count(w, "\"phase\":\"expired\"") == 1);
        p.Tick(now + 20000);
        assert(Terminals(w, "p-exp") == 1);
    }

    // relog revokes; poll exceptions fail
    {
        Probe::cancels = 0;
        assert(p.Start(start("p-rev", "probe", "{}"), now).ok);
        w.bodies[900].generation = 3;
        p.Tick(now + 10);
        assert(Terminals(w, "p-rev") == 1 && Probe::cancels == 1 && Count(w, "\"reason\":\"stale_generation\"") == 1);
        auto s = start("p-boom", "probe", "{}");
        s.generation = 3;
        assert(p.Start(s, now).ok);
        Probe::boom = true;
        p.Tick(now + 20);
        assert(Terminals(w, "p-boom") == 1 && p.Active() == 0);
    }

    // a far teleport of the same login (hearth, instance exit): the lease waits instead of being revoked
    {
        Probe::boom = false;
        Probe::cancels = 0;
        w.bodies[900] = BodyState{ nullptr, 3, 41 };
        auto s = start("p-transit", "probe", "{}");
        s.generation = 3;
        assert(p.Start(s, now).ok);
        w.bodies[900].in_transit = true;
        p.Tick(now + 10);
        assert(Terminals(w, "p-transit") == 0 && Probe::cancels == 0);
        assert(p.Step("p-transit", "dispatch", "{}", now + 9000, now + 20).error == "actor_in_transit");
        assert(p.Observe(900, 3, { "body" }, "{}", now).error == "actor_unavailable");
        auto other = start("p-transit-2", "probe", "{}");
        other.generation = 3;
        assert(p.Start(other, now).error == "actor_unavailable");
        w.bodies[900].in_transit = false;
        p.Tick(now + 30);
        assert(Terminals(w, "p-transit") == 0 && p.Active() == 1);
        w.bodies[900].in_transit = true;
        p.Tick(now + 10'000 + 5000);   // still in transit at expiry + grace: expired, cancelled once
        assert(Terminals(w, "p-transit") == 1 && Probe::cancels == 1);
        w.bodies[900].in_transit = false;
    }

    std::cout << "soul leases: ok\n";
    return 0;
}
