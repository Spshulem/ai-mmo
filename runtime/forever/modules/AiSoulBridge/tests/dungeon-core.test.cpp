// Standalone tests for the engine-free F7/F8 dungeon core (AiSoulDungeonCore.h):
//   - runtime/native/dungeon-progress.test.cpp, ported (catalog canonicalization, exact final mask, invalid data)
//   - the preparation ledger, the all-five gate and its proposal check, the value mailbox and the roster encoding
//     (the native halves of lua/tests/continuous_dungeon_test.lua and continuous_dungeon_coordination_test.lua)
//   - the durable one-shot markers (AiMmoDungeonReplay.h) and the soul finder queue (Forever's queued fact)
//   - the arrival retry lease (AiMmoLfgArrival.h) and the bot-only tank anchor (AiMmoDungeonFormation.h)
//
// Build (forever-dev container or any g++ >= 11):
//   g++ -std=c++20 -Wall -Wextra -Werror -I runtime/forever/modules/AiSoulBridge
//       runtime/forever/modules/AiSoulBridge/tests/dungeon-core.test.cpp -o /tmp/dungeon-core-test && /tmp/dungeon-core-test

#include "AiSoulDungeonCore.h"

#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <string>

using namespace AiMmoDungeonAuthority;

namespace
{

std::string Uuid(unsigned n)
{
    char buf[40];
    std::snprintf(buf, sizeof(buf), "00000000-0000-4000-8000-%012u", n);
    return buf;
}

bool Cohort(std::uint32_t body) { return body >= 101 && body <= 200; }

std::string const kBoot = Uuid(1);

Request RequestFor(std::uint32_t owner, std::uint64_t expires, unsigned serial = 1)
{
    Request r;
    r.run = Uuid(100 + serial);
    r.dispatch = Uuid(200 + serial);
    r.boot = kBoot;
    r.body = owner;
    r.dungeon = AiMmoDungeonContent::kDungeonId;
    r.map = AiMmoDungeonContent::kDungeonMap;
    r.team = 0;
    r.expires = expires;
    for (unsigned i = 0; i < 5; ++i)
        r.roster[i] = Member{ 101 + i, i == 0 ? 2u : i == 1 ? 4u : 8u, 21 + i, Uuid(10 + i + serial * 10) };
    return r;
}

std::string Encode(Request const& r)
{
    std::string out;
    for (unsigned i = 0; i < 5; ++i)
    {
        if (i) out += ';';
        out += std::to_string(r.roster[i].body) + ":" + std::to_string(r.roster[i].generation) + ":" +
               std::to_string(r.roster[i].role) + ":" + r.roster[i].lease;
    }
    return out;
}

void Progress()
{
    using namespace AiMmoDungeonProgress;
    std::uint32_t const D = AiMmoDungeonContent::kDungeonId;
    std::vector<Encounter> entries{ { 8, 3, 0, 100, D }, { 4, 0, 0, 200, 0 }, { 6, 1, 1, 300, 0 } };
    auto complete = Validate(entries, 11);
    assert(complete && complete->requiredMask == 11 && complete->finalMask == 8);
    assert(complete->encounters[0].id == 4 && complete->encounters[2].id == 8);
    assert(Validate(entries, 0) && Validate(entries, 3));
    assert(!Validate(entries, 4) && !Validate({}, 0));
    auto changed = entries; changed[0].index = 32; assert(!Validate(changed, 0));
    changed = entries; changed[0].index = 1; assert(!Validate(changed, 0));
    changed = entries; changed[0].id = 4; assert(!Validate(changed, 0));
    changed = entries; changed[0].creditType = 2; assert(!Validate(changed, 0));
    changed = entries; changed[0].creditEntry = 0; assert(!Validate(changed, 0));
    changed = entries; changed[0].lastDungeon = 0; assert(!Validate(changed, 0));
    changed = entries; changed[1].lastDungeon = D; assert(!Validate(changed, 0));
    changed = entries; changed[0].lastDungeon = D + 1; assert(!Validate(changed, 0));
    // The 3.3.5 id is not Forever's: a catalog naming LFGDungeons 6 has no final encounter here.
    changed = entries; changed[0].lastDungeon = 6; assert(!Validate(changed, 0));
    assert(Validate({ { 1, 31, 0, 1, D } }, 0x80000000)->requiredMask == 0x80000000);
    entries.clear();
    for (unsigned i = 0; i < 33; ++i) entries.push_back({ i + 1, i, 0, i + 1, i == 32 ? D : 0u });
    assert(!Validate(entries, 0));
    std::cout << "Native loaded catalog canonicalization, exact final mask and invalid data rejection PASS\n";
}

void Authority()
{
    std::uint64_t const now = 1000000, expires = now + 300000;
    Request r = RequestFor(101, expires);
    assert(Valid(r, now, Cohort));
    { Request x = r; x.dungeon = 6; assert(!Valid(x, now, Cohort)); }            // the 3.3.5 id is another dungeon here
    { Request x = r; x.expires = now + 300001; assert(!Valid(x, now, Cohort)); } // five-minute bound
    { Request x = r; x.roster[2].role = 2; assert(!Valid(x, now, Cohort)); }      // exactly 1 tank / 1 healer / 3 damage
    { Request x = r; x.roster[4].role = 12; assert(!Valid(x, now, Cohort)); }     // combined masks are not a role
    { Request x = r; std::swap(x.roster[0], x.roster[1]); assert(!Valid(x, now, Cohort)); } // canonical order
    { Request x = r; x.roster[4].body = 201; assert(!Valid(x, now, Cohort)); }    // outside the selected cohort
    { Request x = r; x.roster[3].lease = x.roster[2].lease; assert(!Valid(x, now, Cohort)); }
    { Request x = r; x.body = 150; assert(!Valid(x, now, Cohort)); }              // the owner is a member

    Gate gate(Cohort);
    assert(gate.BindBoot(kBoot));
    std::array<Ledger, 5> ledgers;
    for (unsigned i = 0; i < 5; ++i)
    {
        Request own = r; own.body = 101 + i;
        assert(ledgers[i].ObserveWith(gate));
        assert(!ledgers[i].Admit(own, now, own.body, 99, kBoot, true, Cohort));   // wrong native generation
        assert(ledgers[i].Admit(own, now, own.body, 21 + i, kBoot, true, Cohort));
        assert(!ledgers[i].Admit(own, now, own.body, 21 + i, kBoot, true, Cohort)); // one slot, never twice
        assert(gate.Allows(own, now) == (i == 4));                                  // all five, not four
    }
    std::array<std::uint32_t, 5> bodies{ { 105, 103, 101, 104, 102 } };
    assert(!gate.AllowsProposal(bodies, AiMmoDungeonContent::kDungeonId, now, kBoot)); // admitted is not queued
    unsigned reserved = 0;
    auto reserve = [&](Request const&, Member const&) { ++reserved; return true; };
    for (unsigned i = 0; i < 5; ++i)
    {
        Request own = r; own.body = 101 + i;
        assert(ledgers[i].Consume(own, now + 10, own.body, 21 + i, kBoot, true, reserve));
        assert(!ledgers[i].Consume(own, now + 10, own.body, 21 + i, kBoot, true, reserve)); // consumed once
        assert(ledgers[i].RefreshNative(now + 20, 21 + i, kBoot, true, true));
        assert(gate.AllowsProposal(bodies, AiMmoDungeonContent::kDungeonId, now + 20, kBoot) == (i == 4));
    }
    assert(reserved == 5);
    assert(!gate.AllowsProposal(bodies, 6, now + 20, kBoot));                       // exact content only
    assert(!gate.AllowsProposal(bodies, AiMmoDungeonContent::kDungeonId, now + 20, Uuid(2))); // restart
    assert(!gate.AllowsProposal(bodies, AiMmoDungeonContent::kDungeonId, now + 5021, kBoot)); // stale by 5 s
    assert(gate.RecordOf(103) && gate.RecordOf(103)->run == r.run);
    // One body's withdrawal (cancel, relog, readiness change) retires the whole run for every member.
    Request third = r; third.body = 103;
    assert(ledgers[2].Revoke(third.roster[2].lease, 23));
    assert(!gate.AllowsProposal(bodies, AiMmoDungeonContent::kDungeonId, now + 30, kBoot));
    Request first = r; first.body = 101;
    assert(!gate.Publish(first, now + 40, true));                                  // retired run never republishes
    // A failing durable reservation burns the slot without queuing.
    Gate other(Cohort);
    assert(other.BindBoot(kBoot));
    Ledger burn;
    Request x = RequestFor(101, expires, 2);
    assert(burn.ObserveWith(other) && burn.Admit(x, now, 101, 21, kBoot, true, Cohort));
    assert(!burn.Consume(x, now, 101, 21, kBoot, true, [](Request const&, Member const&) { return false; }));
    assert(!burn.Current(now, 21, kBoot) && !other.Allows(x, now));
    // Expiry ends authority; nothing renews it.
    Ledger late;
    Request y = RequestFor(101, now + 1000, 3);
    assert(late.Admit(y, now, 101, 21, kBoot, true, Cohort));
    assert(late.Current(now + 999, 21, kBoot) && !late.Current(now + 1000, 21, kBoot));
    std::cout << "Preparation ledger, all-five gate, proposal gate, retirement and expiry PASS\n";
}

void MailboxAndRoster()
{
    std::uint64_t const now = 1000000;
    Request r = RequestFor(102, now + 300000);
    std::array<Member, 5> roster{};
    assert(ParseRoster(Encode(r), roster) && roster == r.roster);
    assert(!ParseRoster(Encode(r) + ";", roster));
    assert(!ParseRoster("", roster));
    { std::string bad = Encode(r); bad.replace(0, 3, "0"); assert(!ParseRoster(bad, roster)); }
    { std::string bad = Encode(r); auto at = bad.find(":4:"); bad.replace(at, 3, ":6:"); assert(!ParseRoster(bad, roster)); }

    Mailbox mail;
    assert(!mail.Submit(r, now, 101, 22, kBoot, Cohort));        // another body's request
    assert(!mail.Submit(r, now, 102, 99, kBoot, Cohort));        // stale native generation
    assert(mail.Submit(r, now, 102, 22, kBoot, Cohort));
    assert(mail.Submit(r, now, 102, 22, kBoot, Cohort));         // the same request is acknowledged again
    assert(mail.Read()->phase == "submitted" && !mail.Read()->dispatch);
    assert(!mail.Command(r.roster[0].lease, 21, false));         // only the owner's own lease
    assert(mail.Command(r.roster[1].lease, 22, false) && mail.Read()->dispatch);
    unsigned withdrawn = 0;
    assert(mail.Command(r.roster[1].lease, 22, true, [&](Request const&) { ++withdrawn; }) && withdrawn == 1);
    assert(!mail.Command(r.roster[1].lease, 22, false));         // no dispatch after a cancel
    mail.Process([&](Mailbox::View& v) { v.phase = "cancelled"; v.reason = "native_cancelled"; v.observed = now; });
    assert(Mailbox::Terminal(mail.Read()->phase));
    bool ran = false;
    mail.Process([&](Mailbox::View&) { ran = true; });
    assert(!ran);                                                // a terminal view is never processed again
    assert(!mail.Submit(r, now, 102, 22, kBoot, Cohort));        // used run / lease never replays
    std::cout << "Value mailbox, owner commands and canonical roster encoding PASS\n";
}

void Replay()
{
    char tmpl[] = "/tmp/dungeon-core-XXXXXX";
    char* dir = mkdtemp(tmpl);
    assert(dir);
    int parent = open(dir, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    assert(parent >= 0);
    std::uint64_t const now = 1000000;
    Request r = RequestFor(101, now + 300000);
    Member const owner = r.roster[0];
    {
        ReplayDirectory replay(parent);
        assert(replay.Ready());
        assert(replay.Reserve(r, owner));
        assert(!replay.Reserve(r, owner));                        // markers survive: never a second execution
        Request otherRun = RequestFor(101, now + 300000, 2);
        otherRun.roster[0].lease = owner.lease;                   // a lease may never be reused
        assert(!replay.Reserve(otherRun, otherRun.roster[0]));
        Request foreign = r; foreign.dungeon = 6;
        assert(!replay.Reserve(foreign, owner));
        assert(!replay.Reserve(r, r.roster[1]));                  // the owner reserves only its own body
        int syncs = 0;
        assert(!replay.Reserve(RequestFor(101, now + 300000, 3), RequestFor(101, now + 300000, 3).roster[0],
                               [&](int) { return ++syncs > 1 ? -1 : 0; }));
        assert(!replay.GroupMarked(77) && replay.MarkGroup(77, r.run) && replay.GroupMarked(77));
        assert(!replay.MarkGroup(77, r.run));                     // one formation per group id
    }
    {
        ReplayDirectory again(parent);                            // a new process still rejects the old markers
        assert(again.Ready() && !again.Reserve(r, owner) && again.GroupMarked(77));
    }
    close(parent);
    std::string cleanup = std::string("rm -rf ") + dir;
    assert(std::system(cleanup.c_str()) == 0);
    std::cout << "Durable one-shot run/dispatch/lease markers and the formed-group marker PASS\n";
}

void Finder()
{
    Request r = RequestFor(101, 2000000);
    FinderQueue q;
    for (unsigned i = 0; i < 4; ++i)
        assert(q.Join(r.roster[i].body, r.run, r.roster[i].role, 10 + i));
    assert(!q.Complete(r));
    assert(!q.Join(r.roster[0].body, Uuid(999), 2, 20));         // one place per body
    assert(q.Join(r.roster[4].body, r.run, 4, 20));              // a place with the wrong role
    assert(!q.Complete(r));                                       // is not the exact roster
    assert(q.Leave(r.roster[4].body, r.run) && q.Join(r.roster[4].body, r.run, 8, 21));
    auto five = q.Complete(r);
    assert(five && (*five)[0] == 101 && (*five)[4] == 105);
    assert(!q.Leave(r.roster[2].body, Uuid(999)));               // never another run's place
    assert(q.Leave(r.roster[2].body, r.run) && !q.Complete(r));
    assert(q.Runs().size() == 1 && q.BodiesOf(r.run).size() == 4);
    std::cout << "Soul finder queue: one place per body, exact five with their roles, run-scoped leave PASS\n";
}

void Arrival()
{
    using namespace AiMmoLfgArrival;
    assert(LeaderReady(true, false, false, 0));
    assert(!LeaderReady(false, true, true, 0) && LeaderReady(false, true, true, 9));
    assert(!ArrivedTogether(false, 36, 9, 36, true, 10));         // the wrong copy of the dungeon is not arrival
    assert(ArrivedTogether(false, 36, 10, 36, true, 10) && ArrivedTogether(true, 36, 4, 36, false, 0));
    assert(!SafeToRequest(true, false, false, false, true, false) && SafeToRequest(true, false, false, false, false, false));
    Lease lease;
    assert(lease.Update(7, 100, true, false, true) && !lease.Update(7, 110, true, false, true));
    assert(lease.Update(7, 130, true, false, true) && lease.attempts == 2);
    for (std::uint64_t t = 160; lease.attempts < Lease::MaxAttempts; t += 30) assert(lease.Update(7, t, true, false, true));
    assert(!lease.Update(7, 100000, true, false, true));          // bounded
    assert(!lease.Update(7, 100000, true, true, true) && lease.attempts == 0); // arrival resets
    assert(lease.Update(8, 5, true, false, true));                // a new group starts over
    std::cout << "Arrival retry lease (leader instance, safety, 20 x 30 s) PASS\n";
}

void Formation()
{
    using namespace AiMmoDungeonFormation;
    std::vector<MemberFacts> m;
    for (unsigned i = 0; i < 5; ++i) m.push_back({ 101 + i, true, true, false, true, true, i == 0, true });
    assert(TankAnchor(m, 103, true, true, true) == 101);
    assert(!TankAnchor(m, 103, false, true, true) && !TankAnchor(m, 103, true, false, true) && !TankAnchor(m, 999, true, true, true));
    auto two = m; two[2].tank = true; assert(!TankAnchor(two, 103, true, true, true));   // ambiguous
    auto dead = m; dead[0].alive = false; assert(!TankAnchor(dead, 103, true, true, true));
    auto human = m; human[4].bot = false; assert(!TankAnchor(human, 103, true, true, true));
    std::cout << "Bot-only tank anchor PASS\n";
}

} // namespace

int main()
{
    Progress();
    Authority();
    MailboxAndRoster();
    Replay();
    Finder();
    Arrival();
    Formation();
    std::cout << "dungeon-core: all PASS\n";
}
