// SPDX-License-Identifier: GPL-2.0-or-later
// Standalone engine-free unit test for F9 dungeon encounter motor & F10 dungeon loot custody
// (AiSoulDungeonEncounterCore.h).

#include "AiSoulDungeonEncounterCore.h"

#include <arpa/inet.h>
#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <netinet/in.h>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>

namespace
{

namespace Encounter = AiMmoDungeonEncounterAuthority;
namespace Transport = AiMmoDungeonEncounterTransport;
namespace LootSys   = AiMmoDungeonLoot;
namespace Content   = AiMmoDungeonContent;

constexpr char const* kBootId      = "11111111-1111-4111-8111-111111111111";
constexpr char const* kRunId       = "22222222-2222-4222-8222-222222222222";
constexpr char const* kDispatchId  = "33333333-3333-4333-8333-333333333333";
constexpr char const* kActionId1   = "44444444-4444-4444-8444-444444444441";
constexpr char const* kActionId2   = "44444444-4444-4444-8444-444444444442";
constexpr char const* kActionId3   = "44444444-4444-4444-8444-444444444443";
constexpr char const* kActionId4   = "44444444-4444-4444-8444-444444444444";
constexpr char const* kLootLeaseId = "55555555-5555-4555-8555-555555555555";
constexpr char const* kLootLease2  = "55555555-5555-4555-8555-555555555556";

constexpr std::array<char const*, 5> kMemberLeases = {
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5",
};

constexpr std::array<std::uint32_t, 5> kBodies = { 101, 102, 103, 104, 105 };
constexpr std::array<std::uint32_t, 5> kRoles  = {
    Content::kRoleTank,
    Content::kRoleHealer,
    Content::kRoleDamage,
    Content::kRoleDamage,
    Content::kRoleDamage,
};

bool SelectedCohort(std::uint32_t body)
{
    return body >= 101 && body <= 112;
}

Encounter::Request MakeEncounterRequest(std::size_t idx, std::uint64_t now)
{
    Encounter::Request r;
    r.boot        = kBootId;
    r.run         = kRunId;
    r.dispatch    = kDispatchId;
    r.body        = kBodies[idx];
    r.dungeon     = Content::kDungeonId;  // 5 on Forever
    r.map         = Content::kDungeonMap; // 36 on Forever
    r.instance    = 77;
    r.group       = 9001;
    r.phase       = 1;
    r.targetPhase = 1;
    r.targetEntry = 639; // Edwin VanCleef
    r.targetGuid  = 0x800027f000001234ULL;
    r.expires     = now + 60000;
    for (std::size_t i = 0; i < 5; ++i)
    {
        r.roster[i] = Encounter::Member{
            kBodies[i],
            kRoles[i],
            1000ULL + i,
            5ULL + i,
            kMemberLeases[i],
        };
    }
    return r;
}

Encounter::Snapshot MakeSnapshot(Encounter::Request const& r)
{
    Encounter::Snapshot s;
    auto const* own    = Encounter::Mailbox::Owner(r);
    assert(own != nullptr);
    s.body             = r.body;
    s.role             = own->role;
    s.map              = r.map;
    s.instance         = r.instance;
    s.group            = r.group;
    s.phase            = r.phase;
    s.targetPhase      = r.targetPhase;
    s.targetEntry      = r.targetEntry;
    s.targetGuid       = r.targetGuid;
    s.nativeGeneration = own->nativeGeneration;
    s.actorGeneration  = own->actorGeneration;
    s.boot             = r.boot;
    for (std::size_t i = 0; i < 5; ++i)
        s.roster[i] = r.roster[i].body;
    s.ready            = true;
    return s;
}

struct TempDir
{
    std::string path;
    int fd = -1;

    TempDir()
    {
        char tmpl[] = "/tmp/ai-soul-enc-test-XXXXXX";
        char* created = mkdtemp(tmpl);
        assert(created != nullptr);
        path = created;
        assert(chmod(path.c_str(), 0700) == 0);
        fd = open(path.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        assert(fd >= 0);
    }

    ~TempDir()
    {
        if (fd >= 0)
            close(fd);
        std::error_code ec;
        std::filesystem::remove_all(path, ec);
    }
};

void TestEncounterTransportAndDialect()
{
    std::uint64_t const now = 1700000000000ULL;
    Encounter::Request const req = MakeEncounterRequest(0, now);
    std::string const wire = Transport::Encode(req);

    Encounter::Request decoded;
    assert(Transport::Decode(wire, kBodies[0], now, &SelectedCohort, decoded));
    assert(Encounter::Exact(req, decoded));

    // Wrong owner body must reject.
    assert(!Transport::Decode(wire, kBodies[1], now, &SelectedCohort, decoded));

    // 3.3.5 Deadmines dungeon ID 6 must be rejected on Forever (Forever expects 5).
    Encounter::Request wrongDungeon = req;
    wrongDungeon.dungeon = 6;
    assert(!Transport::Decode(Transport::Encode(wrongDungeon), kBodies[0], now, &SelectedCohort, decoded));

    // Zero target GUID and uppercase hex must reject.
    std::uint64_t parsedHex = 0;
    assert(!Transport::HexGuid("0000000000000000", parsedHex));
    assert(!Transport::HexGuid("800027F000001234", parsedHex));
    assert(Transport::HexGuid("800027f000001234", parsedHex) && parsedHex == 0x800027f000001234ULL);
    assert(Transport::FormatHexGuid(0x65ULL) == "0000000000000065");

    // Leading zeros rejected except single '0' when allowZero=true.
    std::uint64_t dec = 99;
    assert(!Transport::Decimal("01", 100, dec, true));
    assert(!Transport::Decimal("0", 100, dec, false));
    assert(Transport::Decimal("0", 100, dec, true) && dec == 0);

    // Unsorted roster or invalid role composition must reject.
    Encounter::Request twoHealers = req;
    twoHealers.roster[2].role = Content::kRoleHealer;
    assert(!Encounter::Valid(twoHealers, now, &SelectedCohort));
}

void TestFiveMemberEncounterLifecycleAndDefeat()
{
    TempDir dir;
    Encounter::ReplayDirectory replay(dir.fd);
    assert(replay.Ready());

    Encounter::Gate gate(&SelectedCohort);
    assert(gate.BindBoot(kBootId));

    std::array<Encounter::Mailbox, 5> mail;
    std::uint64_t now = 1700000000000ULL;

    std::array<Encounter::Request, 5> reqs;
    std::array<Encounter::Snapshot, 5> snaps;
    for (std::size_t i = 0; i < 5; ++i)
    {
        reqs[i]  = MakeEncounterRequest(i, now);
        snaps[i] = MakeSnapshot(reqs[i]);
        auto const* own = Encounter::Mailbox::Owner(reqs[i]);
        assert(mail[i].BindActor({ kBootId, own->nativeGeneration, own->actorGeneration },
                                 [&](Encounter::Request const& r) { gate.Withdraw(r); }));
        assert(mail[i].Submit(reqs[i], now, kBodies[i], own->nativeGeneration, kBootId, &SelectedCohort));
        assert(mail[i].Read()->phase == "submitted");
    }

    // Submission alone never grants Gate permission.
    assert(!gate.Allows(reqs[0], now));

    // Advance all 5 -> native_reserved (durable replay markers written once per owner).
    for (std::size_t i = 0; i < 5; ++i)
    {
        mail[i].Advance(snaps[i], now, gate, &SelectedCohort,
                        [&](Encounter::Request const& r, Encounter::Member const& own) {
                            return replay.Reserve(r, own, now, &SelectedCohort);
                        });
        assert(mail[i].Read()->phase == "native_reserved");
    }

    // Re-reserving the same owner lease in a new ReplayDirectory on the same dir must fail (durable one-shot).
    {
        Encounter::ReplayDirectory replayAfterRestart(dir.fd);
        assert(replayAfterRestart.Ready());
        assert(!replayAfterRestart.Reserve(reqs[0], *Encounter::Mailbox::Owner(reqs[0]), now, &SelectedCohort));
    }

    // 4 consumed + 1 unacknowledged still denies Gate::Allows!
    for (std::size_t i = 0; i < 4; ++i)
    {
        auto const* own = Encounter::Mailbox::Owner(reqs[i]);
        assert(mail[i].Acknowledge(reqs[i], own->nativeGeneration, true,
                                   [&](Encounter::Request const& r) { gate.Withdraw(r); }));
        mail[i].Advance(snaps[i], now, gate, &SelectedCohort,
                        [](Encounter::Request const&, Encounter::Member const&) { return false; });
        assert(mail[i].Read()->phase == "consumed");
    }
    assert(!gate.Allows(reqs[0], now));

    // Acknowledge 5th member -> all 5 consumed -> Gate::Allows is true!
    {
        auto const* own4 = Encounter::Mailbox::Owner(reqs[4]);
        assert(mail[4].Acknowledge(reqs[4], own4->nativeGeneration, true,
                                   [&](Encounter::Request const& r) { gate.Withdraw(r); }));
        mail[4].Advance(snaps[4], now, gate, &SelectedCohort,
                        [](Encounter::Request const&, Encounter::Member const&) { return false; });
        assert(mail[4].Read()->phase == "consumed");
    }
    assert(gate.Allows(reqs[0], now));

    // Healer (idx 1, role 4) cannot submit melee or damage cast, but can submit heal cast on roster member (101).
    assert(!mail[1].SubmitMelee(reqs[1], kActionId1, now + 1500, now));
    assert(!mail[1].SubmitCast(reqs[1], kActionId1, 2050, reqs[1].targetGuid, false, now + 5000, now));
    assert(mail[1].SubmitCast(reqs[1], kActionId1, 2050, kBodies[0], true, now + 5000, now));
    assert(mail[1].BeginCast(reqs[1], snaps[1], now, gate, true));
    auto finishToken = std::make_shared<Encounter::SpellFinishToken>(0);
    assert(mail[1].AttachCastCompletion(kActionId1, finishToken));
    assert(mail[1].BeginCastImpact(reqs[1], kActionId1, 2050, kBodies[0], now, gate));
    assert(mail[1].CastEffectCurrent(reqs[1], 0, kBodies[0], true, now, gate));
    mail[1].EndCastImpact(kActionId1);
    finishToken->store(1, std::memory_order_release);
    mail[1].FinishCast(kActionId1);

    // Tank (idx 0, role 2) submits approach, fails path -> fails lease & withdraws from gate?
    // First test successful approach + melee + kill attribution on tank (idx 0), then cancellation on peers!
    assert(mail[0].SubmitApproach(reqs[0], kActionId2, now + 1500, now));
    // Reusing action ID is rejected.
    assert(!mail[0].SubmitApproach(reqs[0], kActionId2, now + 1500, now));
    assert(mail[0].BeginApproach(reqs[0], snaps[0], now, gate));
    assert(mail[0].ApproachCurrent(reqs[0], now, gate));
    mail[0].FinishApproach();

    // Tank submits one melee swing and kills the exact target during MeleeImpact.
    assert(mail[0].SubmitMelee(reqs[0], kActionId3, now + 1500, now));
    assert(mail[0].BeginMelee(reqs[0], snaps[0], now, gate));
    assert(mail[0].MeleeImpact(reqs[0], now, gate));
    // Peer without active swing cannot claim defeat.
    assert(!mail[2].RecordNativeDefeat(reqs[2], kActionId4, 0, true, now, gate));
    // Tank records attributed native defeat!
    assert(mail[0].RecordNativeDefeat(reqs[0], kActionId3, 0, true, now, gate));
    mail[0].FinishMelee();

    auto defeat = mail[0].ReadNativeDefeat();
    assert(defeat.has_value());
    assert(defeat->action == kActionId3);
    assert(defeat->spell == 0);
    assert(defeat->observed == now);

    // Cancelling all 5 after defeat boundary preserves killer's ReadNativeDefeat while transitioning phase to cancelled.
    for (std::size_t i = 0; i < 5; ++i)
    {
        auto const* own = Encounter::Mailbox::Owner(reqs[i]);
        assert(mail[i].Cancel(reqs[i], own->nativeGeneration, [&](Encounter::Request const& r) { gate.Withdraw(r); }));
        Encounter::Snapshot deadSnap;
        mail[i].Advance(deadSnap, now + 10, gate, &SelectedCohort,
                        [](Encounter::Request const&, Encounter::Member const&) { return false; });
        assert(mail[i].Read()->phase == "cancelled");
        assert(mail[i].Read()->reason == "native_cancelled");
    }
    assert(!gate.Allows(reqs[0], now + 10));
    assert(mail[0].ReadNativeDefeat().has_value());
    assert(!mail[1].ReadNativeDefeat().has_value());
}

void TestDungeonLootCustodyReplayAndConsent()
{
    TempDir dir;
    LootSys::ReplayDirectory replay(dir.fd);
    assert(replay.Ready());

    std::uint64_t const defeatAt = 1700000005000ULL;
    std::uint64_t const now      = defeatAt + 1000;

    LootSys::Request r;
    r.lease            = kLootLeaseId;
    r.boot             = kBootId;
    r.encounter        = kRunId;
    r.dispatch         = kDispatchId;
    r.defeatLease      = kMemberLeases[0];
    r.action           = kActionId3;
    r.body             = kBodies[0];
    r.map              = Content::kDungeonMap;
    r.instance         = 77;
    r.group            = 9001;
    r.phase            = 1;
    r.targetPhase      = 1;
    r.entry            = 639;
    r.item             = 5191; // Cruel Barb
    r.count            = 1;
    r.slot             = 0;
    r.method           = 3; // GROUP_LOOT
    r.nativeGeneration = 1000;
    r.actorGeneration  = 5;
    r.target           = 0x800027f000001234ULL;
    r.defeatAt         = defeatAt;
    r.expires          = defeatAt + 25000;
    r.roster           = kBodies;

    std::string const wire = LootSys::Wire(r);
    LootSys::Request decoded;
    assert(LootSys::Decode(wire, r.body, now, &SelectedCohort, decoded));
    assert(decoded == r);

    // Expiry > defeatAt + 30000 must fail closed.
    LootSys::Request stretched = r;
    stretched.expires = defeatAt + 30001;
    assert(!LootSys::Valid(stretched, now, &SelectedCohort));

    // PersistedCurrent fails closed when env vars are unset.
    unsetenv("AI_MMO_SOUL_NATIVE_CONSENT_IPV4");
    unsetenv("AI_MMO_SIDECAR_TOKEN");
    unsetenv("AI_MMO_SOUL_NATIVE_CONSENT_PORT");
    assert(!LootSys::PersistedCurrent(r));

    // Start an ephemeral local TCP listener to test PersistedCurrent's exact HTTP 200 contract.
    int serverFd = ::socket(AF_INET, SOCK_STREAM, 0);
    assert(serverFd >= 0);
    sockaddr_in addr{};
    addr.sin_family      = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port        = 0;
    assert(::bind(serverFd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0);
    socklen_t addrLen = sizeof(addr);
    assert(::getsockname(serverFd, reinterpret_cast<sockaddr*>(&addr), &addrLen) == 0);
    std::uint16_t const port = ntohs(addr.sin_port);
    assert(::listen(serverFd, 2) == 0);

    std::thread serverThread([serverFd]() {
        int client = ::accept(serverFd, nullptr, nullptr);
        if (client >= 0)
        {
            char buf[2048];
            (void)::recv(client, buf, sizeof(buf), 0);
            constexpr char kResp[] =
                "HTTP/1.1 200 OK\r\n"
                "Content-Type: application/json\r\n"
                "Connection: close\r\n\r\n"
                "{\"current\":true,\"native_execution_observed\":false}";
            (void)::send(client, kResp, sizeof(kResp) - 1, 0);
            ::close(client);
        }
    });

    setenv("AI_MMO_SOUL_NATIVE_CONSENT_IPV4", "127.0.0.1", 1);
    setenv("AI_MMO_SIDECAR_TOKEN", "0123456789abcdef0123456789abcdef", 1);
    std::string const portStr = std::to_string(port);
    setenv("AI_MMO_SOUL_NATIVE_CONSENT_PORT", portStr.c_str(), 1);

    assert(LootSys::PersistedCurrent(r));
    serverThread.join();
    ::close(serverFd);

    // Public IPv4 address must fail closed without connecting.
    setenv("AI_MMO_SOUL_NATIVE_CONSENT_IPV4", "8.8.8.8", 1);
    assert(!LootSys::PersistedCurrent(r));
    unsetenv("AI_MMO_SOUL_NATIVE_CONSENT_IPV4");
    unsetenv("AI_MMO_SIDECAR_TOKEN");
    unsetenv("AI_MMO_SOUL_NATIVE_CONSENT_PORT");

    // Mailbox Submit -> Begin (burns durable marker) -> Acquired -> Finish is no-op after completed.
    LootSys::Mailbox box;
    assert(box.Submit(r, now, &SelectedCohort));
    assert(!box.Submit(r, now, &SelectedCohort)); // duplicate lease rejected
    assert(box.Begin(r, now + 10, true, [&](LootSys::Request const& exact) {
        return replay.Reserve(exact, now + 10, &SelectedCohort);
    }));
    // Durable marker is one-shot across restarts.
    {
        LootSys::ReplayDirectory replay2(dir.fd);
        assert(!replay2.Reserve(r, now + 10, &SelectedCohort));
    }
    assert(box.Acquired(now + 20, r.nativeGeneration, r.body, r.map, r.instance, r.phase,
                        r.target, r.slot, r.item, r.count, 777888999ULL));
    box.Finish(r, now + 30, "native_slot_attempt_without_custody"); // must NOT overwrite completed!
    auto receipt = box.Read();
    assert(receipt.has_value());
    assert(receipt->phase == "completed");
    assert(receipt->reason == "native_corpse_inventory_acquisition");
    assert(receipt->itemGuid == 777888999ULL);

    // Second loot lease cancelled before opening -> "failed"; after opening without custody -> "indeterminate".
    LootSys::Request r2 = r;
    r2.lease = kLootLease2;
    r2.slot  = 1;
    assert(box.Submit(r2, now + 40, &SelectedCohort));
    box.Cancel(r2.lease, now + 50);
    assert(box.Read()->phase == "failed");
    assert(box.Read()->reason == "native_loot_cancelled");
}

} // namespace

int main()
{
    TestEncounterTransportAndDialect();
    TestFiveMemberEncounterLifecycleAndDefeat();
    TestDungeonLootCustodyReplayAndConsent();
    std::puts("dungeon-encounter.test: ALL PASSED");
    return 0;
}
