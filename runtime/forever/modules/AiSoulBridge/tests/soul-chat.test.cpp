// Standalone test for AiSoulChatCore.h (chat families F1-F3 engine core).
// Build: c++ -std=c++20 -Wall -Wextra -Werror -I runtime/forever/modules/AiSoulBridge
//        runtime/forever/modules/AiSoulBridge/tests/soul-chat.test.cpp -o /tmp/soul-chat-test
//
// Ports the native fence/receipt assertions of lua/tests/{soul_native_group,soul_authority,
// whisper_delivery,directed_say,playerbot_group}_test.lua and the 3.3.5 native headers'
// contracts (AiMmoSoulAuthority.h, AiMmoContinuousDuel.h, AiMmoChatDeliveryLua.h).
#include "AiSoulChatCore.h"

#include <cmath>
#include <iostream>
#include <limits>

using namespace AiSoul;
using namespace AiSoul::ChatCore;

namespace
{

int g_checks = 0;
int g_failures = 0;

void Check(bool ok, char const* what, int line)
{
    ++g_checks;
    if (!ok)
    {
        ++g_failures;
        std::cerr << "FAIL line " << line << ": " << what << "\n";
    }
}

#define CHECK(cond) Check((cond), #cond, __LINE__)

std::string const kId1 = "00000000-0000-4000-8000-000000000001";
std::string const kId2 = "00000000-0000-4000-8000-000000000002";

std::string Id(unsigned n)
{
    char buf[40];
    std::snprintf(buf, sizeof(buf), "00000000-0000-4000-8000-%012x", n);
    return buf;
}

void TestValidId()
{
    CHECK(ValidId(kId1));
    CHECK(ValidId("0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d"));
    CHECK(!ValidId("0A1B2C3D-4E5F-6A7B-8C9D-0E1F2A3B4C5D"));  // lower case only
    CHECK(!ValidId(""));
    CHECK(!ValidId(kId1 + "0"));
    CHECK(!ValidId("00000000_0000-4000-8000-000000000001"));
    CHECK(!ValidId("000000000-000-4000-8000-000000000001"));
    CHECK(!ValidId("0000000g-0000-4000-8000-000000000001"));
    CHECK(!ValidId("accept"));  // lua soul_authority test ids are not uuids natively
}

void TestCommands()
{
    CHECK(Command("invite") && Command("accept") && Command("follow") && Command("leave"));
    CHECK(!Command("lfg 5"));  // Forever: "accept"
    CHECK(!Command("lfg_fill") && !Command("setrole tank") && !Command("Invite") && !Command(""));
}

void TestAuthorityGuids()
{
    auto one = ParseAuthorityGuids("2");
    CHECK(one.size() == 1 && one.count(2));
    auto many = ParseAuthorityGuids("1,22,333");
    CHECK(many.size() == 3 && many.count(22) && many.count(333));
    CHECK(ParseAuthorityGuids("").empty());
    CHECK(ParseAuthorityGuids("1,,2").empty());
    CHECK(ParseAuthorityGuids("1,").empty());       // trailing comma is an empty item
    CHECK(ParseAuthorityGuids(" 1").empty());
    CHECK(ParseAuthorityGuids("1;2").empty());
    CHECK(ParseAuthorityGuids("0").empty());
    CHECK(ParseAuthorityGuids("4294967295").count(4294967295u));
    CHECK(ParseAuthorityGuids("4294967296").empty());
    CHECK(ParseAuthorityGuids(std::string(32769, '1')).empty());
    // Duplicates are fine here (a set), unlike the duel cohort.
    CHECK(ParseAuthorityGuids("5,5").size() == 1);
    // Gate decision: the command gate holds exactly the enrolled bodies.
    auto const gate = [&many](std::uint64_t guid) { return guid <= 0xffffffffULL && many.count(static_cast<std::uint32_t>(guid)); };
    CHECK(gate(22) && !gate(23) && !gate(0x100000016ULL));
}

void TestCohort()
{
    CHECK(FixedCohortSize(nullptr) == 100);
    CHECK(FixedCohortSize("") == 100);
    CHECK(FixedCohortSize("5") == 5);
    CHECK(FixedCohortSize("100") == 100);
    CHECK(FixedCohortSize("0") == 0);
    CHECK(FixedCohortSize("101") == 0);
    CHECK(FixedCohortSize("1000") == 0);
    CHECK(FixedCohortSize("5a") == 0);
    CHECK(FixedCohortSize("-5") == 0);

    auto c = ParseCohort("10,11,12", 3);
    CHECK(c.size() == 3 && c.count(11));
    CHECK(ParseCohort("10,11,12", 4).empty());   // exactly AI_MMO_FIXED_COHORT_SIZE ids
    CHECK(ParseCohort("10,11,11", 3).empty());   // duplicates invalidate
    CHECK(ParseCohort("10,11,12,", 3).empty());
    CHECK(ParseCohort("10,0,12", 3).empty());
    CHECK(ParseCohort(nullptr, 1).empty());
    CHECK(ParseCohort("", 0).empty());
    CHECK(ParseCohort("1", 0).empty());          // invalid size matches nothing
    CHECK(ParseCohort("4294967296", 1).empty());
    std::string longList;
    for (int i = 1; i <= 100; ++i)
        longList += (i > 1 ? "," : "") + std::to_string(100000000 + i);
    CHECK(longList.size() > 1000 && longList.size() > 1100 ? ParseCohort(longList.c_str(), 100).empty()
                                                          : ParseCohort(longList.c_str(), 100).size() == 100);
    CHECK(ParseCohort(std::string(1101, '1').c_str(), 1).empty());
}

void TestLedger()
{
    std::uint64_t const t = 1'000'000;
    {
        Ledger l;
        CHECK(l.Begin(kId1, 42, "invite", t, 3));
        CHECK(!l.Begin(kId2, 42, "invite", t, 3));                    // one offer at a time
        CHECK(l.Enqueue(43, "invite", t, 3).empty());                 // wrong peer
        CHECK(l.Enqueue(42, "leave", t, 3).empty());                  // wrong command
        CHECK(l.Enqueue(42, "invite", t, 4).empty());                 // peer relogged
        CHECK(l.Enqueue(42, "invite", t, 3) == kId1);
        CHECK(l.Enqueue(42, "invite", t, 3).empty());                 // queued once
        CHECK(l.End(kId1));
        CHECK(!l.End(kId1));
        CHECK(l.Consume(kId1, 42, "invite", t + 10, 3));
        CHECK(!l.Consume(kId1, 42, "invite", t + 10, 3));             // spent
        CHECK(!l.Begin(kId1, 42, "invite", t + 20, 3));               // tombstoned for the login
        CHECK(l.Status() == "chat_only=1 denied=5 consumed=1 queued=0 retained=1");
    }
    {
        Ledger l;  // End without the body receiving the command
        CHECK(l.Begin(kId1, 42, "follow", t));
        CHECK(!l.End(kId2));
        CHECK(!l.End(kId1));
        CHECK(l.Begin(kId2, 42, "follow", t));                         // offer slot released
        CHECK(!l.Begin(kId1, 42, "follow", t));
    }
    {
        Ledger l;  // rejected inputs never consume an id
        CHECK(!l.Begin("not-a-uuid", 42, "invite", t));
        CHECK(!l.Begin(kId1, 0, "invite", t));
        CHECK(!l.Begin(kId1, 42, "lfg 5", t));
        CHECK(l.Begin(kId1, 42, "invite", t));
    }
    {
        Ledger l;  // expiry: an interrupted adapter never calls End
        CHECK(l.Begin(kId1, 42, "invite", t));
        CHECK(!l.Begin(kId2, 42, "invite", t + Ledger::kPermitMs - 1));
        CHECK(l.Enqueue(42, "invite", t + Ledger::kPermitMs, 1).empty());   // deadline passed
        CHECK(l.Begin(kId2, 42, "invite", t + Ledger::kPermitMs));          // released, id kept
        CHECK(!l.Begin(kId1, 42, "invite", t + Ledger::kPermitMs + 1));        // still tombstoned
        CHECK(l.Enqueue(42, "invite", t + Ledger::kPermitMs, 1) == kId2);
        CHECK(l.End(kId2));
        CHECK(!l.Consume(kId2, 42, "invite", t + 2 * Ledger::kPermitMs, 1));  // queued but stale
        CHECK(l.Status().find("consumed=0") != std::string::npos);
    }
    {
        Ledger l;  // a peer relog between queue and consume
        CHECK(l.Begin(kId1, 42, "invite", t, 1));
        CHECK(l.Enqueue(42, "invite", t, 1) == kId1);
        CHECK(l.End(kId1));
        CHECK(!l.Consume(kId1, 42, "invite", t, 2));
        CHECK(!l.Consume({}, 42, "invite", t, 1));
    }
    {
        Ledger l;  // saturation blocks new commands, never evicts replay protection
        for (unsigned i = 0; i < Ledger::kRetained; ++i)
        {
            CHECK(l.Begin(Id(i + 1), 42, "invite", t + i * 10));
            l.End(Id(i + 1));
        }
        CHECK(!l.Begin(Id(5000), 42, "invite", t + 100000));
        CHECK(!l.Begin(Id(1), 42, "invite", t + 100000));
        CHECK(l.Status().find("retained=1024") != std::string::npos);
    }
    {
        Ledger a, b;  // process-wide generation per login
        CHECK(b.Generation() == a.Generation() + 1);
        LedgerBook book;
        auto first = book.Get(7);
        CHECK(book.Get(7) == first);                                   // lazily minted once
        auto relog = book.Login(7);
        CHECK(relog != first && relog->Generation() > first->Generation());
        CHECK(first->Begin(kId1, 1, "invite", t));                      // old login's ledger is not the new one
        CHECK(relog->Begin(kId1, 1, "invite", t));
        book.Logout(7);
        CHECK(book.Size() == 0);
        CHECK(book.Get(7)->Generation() > relog->Generation());
        auto human = book.Login(42);                                   // humans have one too
        CHECK(human->Generation() > 0);
    }
}

void TestRunPermitted()
{
    std::uint64_t const t = 2'000'000;
    int runs = 0;
    auto run = [&runs] { ++runs; return true; };
    {
        Ledger l;  // soul_native_group: unapproved chat uses no command path
        CHECK(!RunPermitted(l, "", 1, "invite", 1, true, true, run, t));
        CHECK(runs == 0);
        CHECK(RunPermitted(l, kId1, 1, "invite", 1, true, true, run, t));
        CHECK(runs == 1);
        CHECK(!RunPermitted(l, kId1, 1, "invite", 1, true, true, run, t + 1));  // one shot
        CHECK(runs == 1);
        CHECK(l.Status() == "chat_only=1 denied=0 consumed=1 queued=0 retained=1");
    }
    {
        Ledger l;  // IssueSoulGroupCommand's native checks run before Begin: the id stays fresh
        CHECK(!RunPermitted(l, kId1, 1, "invite", 1, false, true, run, t));
        CHECK(RunPermitted(l, kId1, 1, "invite", 1, true, true, run, t));
        CHECK(runs == 2);
    }
    {
        Ledger l;  // the security tier refuses: the id is spent, nothing runs, nothing queued
        CHECK(!RunPermitted(l, kId1, 1, "follow", 1, true, false, run, t));
        CHECK(runs == 2);
        CHECK(!RunPermitted(l, kId1, 1, "follow", 1, true, true, run, t));
        CHECK(l.Status() == "chat_only=1 denied=0 consumed=0 queued=0 retained=1");
        CHECK(RunPermitted(l, kId2, 1, "follow", 1, true, true, run, t));
        CHECK(runs == 3);
    }
    {
        Ledger l;  // a refused PlayerbotV2 command reports false after the permit was consumed
        CHECK(!RunPermitted(l, kId1, 1, "leave", 1, true, true, [] { return false; }, t));
        CHECK(l.Status().find("consumed=1") != std::string::npos);
    }
}

Scope S(std::uint32_t map = 1, std::uint32_t phase = 0, std::uint32_t zone = 12)
{
    Scope s;
    s.team = 0;
    s.map = map;
    s.instance = 2;
    s.phase = phase;
    s.zone = zone;
    return s;
}

void TestScope()
{
    CHECK(S().Str() == "0:1:2:0:12");
    CHECK(Near(S(), S(), 3.0, 25));
    CHECK(Near(S(), S(), 25.0, 25));
    CHECK(!Near(S(), S(), 26.0, 25));                 // directed_say: 26 yd is out
    CHECK(!Near(S(), S(1, 2), 3.0, 25));             // phase differs
    CHECK(!Near(S(), S(), std::nullopt, 25));

    ShareFacts f;
    f.in_world = true;
    f.a = S();
    f.b = S();
    f.channel_can_say = true;
    CHECK(Shares(f));
    f.a_ignores_b = true;
    CHECK(!Shares(f));
    f.a_ignores_b = false;
    f.b_ignores_a = true;
    CHECK(!Shares(f));
    f.b_ignores_a = false;
    f.b = S(1, 0, 13);                                // another zone's General
    CHECK(!Shares(f));
    f.b = S();
    f.channel_can_say = false;                        // muted / not joined / cannot speak
    CHECK(!Shares(f));
    f.channel_can_say = true;
    f.in_world = false;
    CHECK(!Shares(f));
}

AuthorityFacts Facts()
{
    AuthorityFacts f;
    f.peer_scope = S();
    f.body_scope = S();
    f.peer = 42;
    f.body = 7;
    f.peer_alive = f.body_alive = true;
    f.group = GroupFacts{ true, false, true, true, false, false, 2 };
    f.leader = 42;
    f.selected = 7;
    f.members = { 42, 7 };
    f.near15 = f.near25 = true;
    return f;
}

void TestAuthoritySnapshot()
{
    AuthorityFacts f = Facts();
    CHECK(AuthoritySnapshot(f) ==
          "0:1:2:0:12|0:1:2:0:12|42|7|true|true|false|false|true|false|true|true|42|7|7,42|true|true");
    AuthorityFacts solo;
    solo.peer_scope = S();
    solo.body_scope = S(1, 0, 13);
    solo.peer = 42;
    solo.body = 7;
    solo.peer_alive = true;
    solo.peer_in_combat = true;
    CHECK(AuthoritySnapshot(solo) ==
          "0:1:2:0:12|0:1:2:0:13|42|7|true|false|true|false|false|false|false|false|0|0||false|false");
    // any change in a fenced fact changes the snapshot (stale combat state never dispatches)
    AuthorityFacts combat = f;
    combat.peer_in_combat = true;
    CHECK(AuthoritySnapshot(combat) != AuthoritySnapshot(f));
    AuthorityFacts reselected = f;
    reselected.selected = 8;
    CHECK(AuthoritySnapshot(reselected) != AuthoritySnapshot(f));

    std::string const json = AuthorityJson(f, 123, true, std::string("chat_only=1 denied=0"), false, AuthoritySnapshot(f));
    CHECK(json.find("\"observed_at_ms\":123") != std::string::npos);
    CHECK(json.find("\"enrolled\":true,\"ledger\":\"chat_only=1 denied=0\"") != std::string::npos);
    CHECK(json.find("\"peer_selected_guid\":7") != std::string::npos);
    CHECK(json.find("\"group\":{\"grouped\":true,\"bot_in_other_group\":false,\"sender_is_leader\":true,"
                    "\"allow_all_proven\":true,\"in_lfg\":false,\"in_dungeon\":false,\"member_count\":2}") != std::string::npos);
    CHECK(AuthorityJson(f, 1, false, std::nullopt, true, "x").find("\"enrolled\":false,\"ledger\":null") != std::string::npos);
}

ReadyFacts ReadyAll()
{
    ReadyFacts f;
    f.distinct = f.sender_is_bot = f.sender_in_cohort = f.in_world = f.recipient_session = f.sender_can_speak = f.boot = true;
    f.accepts_whispers = true;
    f.same_team = f.same_map = f.same_instance = f.shared_phase = f.within25 = f.recipient_sees_sender = true;
    return f;
}

void TestReady()
{
    ReadyFacts f = ReadyAll();
    CHECK(Ready(f, "whisper") && Ready(f, "say"));
    CHECK(!Ready(f, "yell"));
    for (bool ReadyFacts::*field : { &ReadyFacts::distinct, &ReadyFacts::sender_is_bot, &ReadyFacts::sender_in_cohort,
                                    &ReadyFacts::in_world, &ReadyFacts::recipient_session, &ReadyFacts::sender_can_speak,
                                    &ReadyFacts::boot })
    {
        ReadyFacts g = ReadyAll();
        g.*field = false;
        CHECK(!Ready(g, "whisper") && !Ready(g, "say"));
    }
    ReadyFacts w = ReadyAll();
    w.accepts_whispers = false;
    CHECK(!Ready(w, "whisper") && Ready(w, "say"));
    w = ReadyAll();
    w.recipient_ignores_sender = true;
    CHECK(!Ready(w, "whisper") && Ready(w, "say"));
    for (bool ReadyFacts::*field : { &ReadyFacts::same_team, &ReadyFacts::same_map, &ReadyFacts::same_instance,
                                    &ReadyFacts::shared_phase, &ReadyFacts::within25, &ReadyFacts::recipient_sees_sender })
    {
        ReadyFacts g = ReadyAll();
        g.*field = false;
        CHECK(Ready(g, "whisper") && !Ready(g, "say"));
    }
}

ContextFacts Ctx(std::string const& channel)
{
    ContextFacts f;
    f.boot = "boot";
    f.channel = channel;
    f.sender = 2;
    f.sender_generation = 7;
    f.recipient = 1;
    f.recipient_generation = 8;
    f.map = 0;
    f.instance = 0;
    f.phase = 1;
    f.recipient_map = 0;
    f.recipient_instance = 0;
    f.recipient_phase = 1;
    return f;
}

void TestContext()
{
    CHECK(ContextSnapshot(Ctx("whisper")) == "boot:whisper:2:7:1:8:0:0:1:0:0:1");
    ContextFacts relog = Ctx("whisper");
    relog.sender_generation = 9;
    CHECK(ContextSnapshot(relog) == "boot:whisper:2:9:1:8:0:0:1:0:0:1");
    ContextFacts reboot = Ctx("whisper");
    reboot.boot = "new-boot";
    CHECK(ContextSnapshot(reboot) != ContextSnapshot(Ctx("whisper")));  // changed boot is stale

    std::string const ctx = ContextJson(Ctx("say"), 10000);
    CHECK(ctx.rfind("{\"ready\":true,\"format\":\"native-directed-chat-context-v1\",\"boot_id\":\"boot\",\"channel\":\"say\","
                    "\"snapshot\":\"boot:say:2:7:1:8:0:0:1:0:0:1\",\"character_guid\":2,\"native_generation\":7,"
                    "\"recipient_guid\":1,\"recipient_native_generation\":8,\"map_id\":0,\"instance_id\":0,\"phase_mask\":1,"
                    "\"recipient_map_id\":0,\"recipient_instance_id\":0,\"recipient_phase_mask\":1,\"observed_at_ms\":10000}", 0) == 0);
    CHECK(ctx.find("decision_id") == std::string::npos);

    std::string const whisper = ContextJson(Ctx("whisper"), 20000, kId1);
    CHECK(whisper.find("\"ready\"") == std::string::npos);
    CHECK(whisper.find("\"format\":\"native-directed-chat-delivery-v1\"") != std::string::npos);
    CHECK(whisper.find("\"decision_id\":\"" + kId1 + "\",\"evidence_source\":\"native_target_whisper_packet\","
                       "\"client_read_verified\":false}") != std::string::npos);
    CHECK(ContextJson(Ctx("say"), 1, kId1).find("native_public_say_dispatch") != std::string::npos);
    CHECK(NotReadyJson(5) == "{\"ready\":false,\"observed_at_ms\":5}");
}

DirectedChatFacts Directed()
{
    DirectedChatFacts f;
    f.decision_id = kId1;
    f.text_size = 12;
    f.observed_ms = 10000;
    f.now_ms = 10000 + 59999;
    f.ready = true;
    f.fence_snapshot = f.current_snapshot = "boot:whisper:2:7:1:8:0:0:1:0:0:1";
    return f;
}

void TestDirectedChat()
{
    CHECK(DirectedChatError(Directed()) == nullptr);
    auto expect = [](DirectedChatFacts const& f, std::string const& e) {
        char const* got = DirectedChatError(f);
        return got && e == got;
    };
    DirectedChatFacts f = Directed();
    f.decision_id = "speech-retry";
    CHECK(expect(f, "invalid_decision"));
    f = Directed();
    f.text_size = 0;
    CHECK(expect(f, "invalid_text"));
    f.text_size = kDirectedTextMax + 1;
    CHECK(expect(f, "invalid_text"));
    f.text_size = kDirectedTextMax;
    CHECK(DirectedChatError(f) == nullptr);
    f = Directed();
    f.now_ms = f.observed_ms + kObservationMaxAge;          // 60 s is too old
    CHECK(expect(f, "stale_observation"));
    f.now_ms = f.observed_ms - 1;                            // from the future
    CHECK(expect(f, "stale_observation"));
    f.observed_ms = 0;
    CHECK(expect(f, "stale_observation"));
    f = Directed();
    f.ready = false;
    CHECK(expect(f, "not_ready"));
    f = Directed();
    f.current_snapshot = "new-boot:whisper:2:9:1:8:0:0:1:0:0:1";  // changed native body or boot
    CHECK(expect(f, "snapshot_mismatch"));
    f = Directed();
    f.say = true;
    CHECK(expect(f, "not_selected"));                        // changed target cancels response
    f.selected_near = true;
    CHECK(DirectedChatError(f) == nullptr);
    f.authority_fence = "a";
    f.current_authority = "b";
    CHECK(expect(f, "authority_changed"));
    f.current_authority = "a";
    CHECK(DirectedChatError(f) == nullptr);

    CHECK(ObservedMs(10000.0) == 10000);
    CHECK(ObservedMs(std::nullopt) == 0);
    CHECK(ObservedMs(0.0) == 0);
    CHECK(ObservedMs(-5.0) == 0);
    CHECK(ObservedMs(10.5) == 0);
    CHECK(ObservedMs(std::numeric_limits<double>::quiet_NaN()) == 0);
    CHECK(ObservedMs(std::numeric_limits<double>::infinity()) == 0);
    CHECK(ObservedMs(9007199254740991.0) == 9007199254740991ULL);
    CHECK(ObservedMs(9007199254740992.0) == 0);
}

void TestPeer()
{
    PeerFacts f;
    f.distinct = f.both_bots = f.in_world = f.both_alive = f.neither_in_combat = true;
    f.same_team = f.same_map = f.same_instance = f.shared_phase = f.within25 = true;
    CHECK(PeerEligible(f));
    for (bool PeerFacts::*field : { &PeerFacts::distinct, &PeerFacts::both_bots, &PeerFacts::in_world, &PeerFacts::both_alive,
                                   &PeerFacts::neither_in_combat, &PeerFacts::same_team, &PeerFacts::same_map,
                                   &PeerFacts::same_instance, &PeerFacts::shared_phase, &PeerFacts::within25 })
    {
        PeerFacts g = f;
        g.*field = false;
        CHECK(!PeerEligible(g));
    }
}

GroupFacts Grouped(bool leader = true, bool proven = true, std::uint32_t members = 2)
{
    return GroupFacts{ true, false, leader, proven, false, false, members };
}

void TestCompletion()
{
    CHECK(ClampTimeout(100) == 500 && ClampTimeout(4000) == 4000 && ClampTimeout(9000) == 5000);
    CHECK(PollRepeats(4000) == 16 && PollRepeats(100) == 2 && PollRepeats(9000) == 20 && PollRepeats(1000) == 4);
    CHECK(PollRepeats(4100) == 17);

    std::uint64_t const t = 100;
    PendingGroup g = BeginPoll(1, 2, "invite", "grouped", 4000, 20.0, t);
    CHECK(g.polls_left == 16 && g.next_poll_ms == t + kPollMs && !g.follow_issued);
    CHECK(!ObserveCompletion(g, GroupFacts{}, 20.0).complete);
    CHECK(ObserveCompletion(g, Grouped(), 20.0).complete);

    PendingGroup u = BeginPoll(1, 2, "leave", "ungrouped", 4000, 20.0, t);
    CHECK(!ObserveCompletion(u, Grouped(), 3.0).complete);
    CHECK(ObserveCompletion(u, GroupFacts{}, std::nullopt).complete);

    PendingGroup fill = BeginPoll(1, 2, "lfg_fill", "party_filled", 5000, 20.0, t);
    CHECK(!ObserveCompletion(fill, Grouped(true, true, 4), 20.0).complete);
    CHECK(ObserveCompletion(fill, Grouped(true, true, 5), 20.0).complete);

    PendingGroup f = BeginPoll(1, 2, "follow", "following", 4000, 12.0, t);
    CHECK(f.follow_issued);
    CHECK(!ObserveCompletion(f, GroupFacts{}, 1.0).complete);            // not grouped
    CHECK(!ObserveCompletion(f, Grouped(false), 1.0).complete);          // sender does not lead
    CHECK(ObserveCompletion(f, Grouped(), 8.0).complete);
    CHECK(ObserveCompletion(f, Grouped(), 10.0).complete);               // 2 yd closer than 12
    CHECK(!ObserveCompletion(f, Grouped(), 10.5).complete);
    CHECK(!ObserveCompletion(f, Grouped(), std::nullopt).complete);
    PendingGroup far = BeginPoll(1, 2, "follow", "following", 4000, std::nullopt, t);
    CHECK(!ObserveCompletion(far, Grouped(), 9.0).complete && ObserveCompletion(far, Grouped(), 7.5).complete);

    // playerbot_group_test: a follow request joins first and issues follow only once grouped
    // under a proven leader, then waits for `following`.
    PendingGroup fag = BeginPoll(1, 2, "accept", "follow_after_group", 5000, 20.0, t);
    CHECK(!fag.follow_issued);
    CompletionTick tick = ObserveCompletion(fag, GroupFacts{}, 20.0);
    CHECK(!tick.complete && !tick.issue_follow);
    tick = ObserveCompletion(fag, Grouped(true, false), 20.0);           // unproven leader
    CHECK(!tick.complete && !tick.issue_follow);
    tick = ObserveCompletion(fag, Grouped(), 20.0);
    CHECK(!tick.complete && tick.issue_follow);
    FollowIssued(fag, true, 20.0);
    CHECK(fag.completion == "following" && fag.follow_issued && fag.initial_distance == 20.0);
    CHECK(!ObserveCompletion(fag, Grouped(), 20.0).issue_follow);
    CHECK(ObserveCompletion(fag, Grouped(), 17.0).complete);

    // An enrolled bot's follow carries no permit (rejected): the poll still waits for `following`.
    PendingGroup enrolled = BeginPoll(1, 2, "accept", "follow_after_group", 5000, 20.0, t);
    FollowIssued(enrolled, false, 20.0);
    CHECK(enrolled.completion == "following" && !enrolled.follow_issued);
    CHECK(!ObserveCompletion(enrolled, Grouped(), 19.0).complete && ObserveCompletion(enrolled, Grouped(), 6.0).complete);

    CHECK(std::string(GuidanceOutcome("grouped", false)) == "rejected");
    CHECK(std::string(GuidanceOutcome("grouped", true)) == "completed");
    CHECK(std::string(GuidanceOutcome("ungrouped", true)) == "rejected");
    CHECK(std::string(GuidanceOutcome("ungrouped", false)) == "completed");
    CHECK(std::string(GuidanceOutcome("guidance", false)) == "completed");
    CHECK(std::string(GuidanceOutcome("status", true)) == "completed");

    CHECK(CompleteLine(3, false, true) == "[Party] complete \xE2\x80\x94 3/5 members; Group Finder=no; dungeon=yes.");
    CHECK(TimeoutLine(5, true, false) == "[Party] timed out with observed state 5/5 members; Group Finder=yes; dungeon=no.");
    CHECK(RejectedLine() == "[Party] the bounded Playerbots command was rejected before dispatch.");
    CHECK(GroupStatusJson("dispatched", "") == "{\"status\":\"dispatched\"}");
    CHECK(GroupStatusJson("failed", "soul_native_permit_rejected") ==
          "{\"status\":\"failed\",\"reason\":\"soul_native_permit_rejected\"}");
}

// The bridge's poll loop over the pure predicates: complete on the poll that observes it, else
// time out on the last of PollRepeats(timeout) polls (begin_poll's `remaining == 1`).
void TestPollLoop()
{
    auto run = [](std::uint32_t timeout, int completeAtPoll) {
        PendingGroup p = BeginPoll(1, 2, "invite", "grouped", timeout, 10.0, 0);
        for (int poll = 1;; ++poll)
        {
            GroupFacts s = poll >= completeAtPoll ? Grouped() : GroupFacts{};
            if (ObserveCompletion(p, s, 10.0).complete)
                return std::make_pair(std::string("completed"), poll);
            if (p.polls_left <= 1)
                return std::make_pair(std::string("timeout"), poll);
            --p.polls_left;
        }
    };
    CHECK(run(4000, 3) == std::make_pair(std::string("completed"), 3));
    CHECK(run(4000, 16) == std::make_pair(std::string("completed"), 16));
    CHECK(run(4000, 17) == std::make_pair(std::string("timeout"), 16));
    CHECK(run(100, 99) == std::make_pair(std::string("timeout"), 2));
}

} // namespace

int main()
{
    TestValidId();
    TestCommands();
    TestAuthorityGuids();
    TestCohort();
    TestLedger();
    TestRunPermitted();
    TestScope();
    TestAuthoritySnapshot();
    TestReady();
    TestContext();
    TestDirectedChat();
    TestPeer();
    TestCompletion();
    TestPollLoop();
    if (g_failures)
    {
        std::cerr << "soul chat: " << g_failures << " of " << g_checks << " checks failed\n";
        return 1;
    }
    std::cout << "soul chat: ok (" << g_checks << " checks)\n";
    return 0;
}
