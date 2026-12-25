// SPDX-License-Identifier: GPL-2.0-or-later
// F20 party departure / absence on WoW Forever (docs/ADAPTER_PROTOCOL_V2.md).
//
//   reader  party_departure_opportunity   AiMmoPartyDepartureLua.h ReadSoulPartyDepartureObservation
//   lease   leave_party                   ExecuteSoulPartyDeparture + the native membership receipt
//   sweep   party absence                 mod-playerbots-party-absence.patch (AiMmoPartyAbsence.h)
//
// A live human's group is never abandoned: departure needs every member to be an
// online PlayerbotV2 world bot, and the absence sweep only leaves a party whose
// humans have all been offline for five minutes.

#include "AiSoulLeaseGate.h"
#include "AiSoulAdapter.h"
#include "AiSoulPartyCore.h"

#include "CharacterCache.h"
#include "Config.h"
#include "DB2Stores.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "Group.h"
#include "GroupMgr.h"
#include "LFGMgr.h"
#include "Log.h"
#include "Map.h"
#include "ObjectAccessor.h"
#include "PartyPackets.h"
#include "PhaseShift.h"
#include "Player.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Bot/BotRegistry.h"
#include "Fleet/BotIdentityRegistry.h"
#include "Fleet/OwnerRegistry.h"
#include "Services.h"
#endif

#include <rapidjson/document.h>
#include <rapidjson/stringbuffer.h>
#include <rapidjson/writer.h>

#include <chrono>
#include <cmath>
#include <unordered_map>
#include <vector>

namespace AiSoul
{

namespace
{

using Writer = rapidjson::Writer<rapidjson::StringBuffer>;

// One ledger per bot body, scoped to its native generation (the 3.3.5 ledger lived on the PlayerbotAI).
struct BodyLedger
{
    std::uint64_t native_generation = 0;
    Party::Ledger ledger;
};
std::unordered_map<std::uint64_t, BodyLedger> g_ledgers;
std::unordered_map<std::uint64_t, Party::Absence> g_absence;
std::uint64_t g_nextAbsenceMs = 0;

bool IsBotSession(Player const* p)
{
    return p && p->GetSession() && p->GetSession()->IsBot();
}

std::uint32_t PhaseOf(WorldObject const* o)
{
    auto const& phases = o->GetPhaseShift().GetPhases();
    return phases.empty() ? 0u : static_cast<std::uint32_t>(phases.begin()->Id);
}

bool Registered(Player const* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return IsBotSession(p) && Playerbot::Services::Initialized() &&
           Playerbot::Services::Registry().ai(p->GetGUID().GetCounter()) != nullptr;
#else
    (void)p;
    return false;
#endif
}

bool OwnedCompanion(Player const* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return Playerbot::Services::Owners().GetOwner(p->GetGUID().GetCounter()).account_id != 0;
#else
    (void)p;
    return true;
#endif
}

Party::Ledger& LedgerOf(Player const* p)
{
    BodyLedger& b = g_ledgers[p->GetGUID().GetCounter()];
    std::uint64_t const native = Adapter::NativeGenerationOf(p);
    if (b.native_generation != native)
        b = BodyLedger{ native, {} };
    return b.ledger;
}

bool Selected(std::uint64_t guid)
{
    SoulFamilyConfig const& cfg = FamilyConfig();
    return cfg.execution && cfg.party_departure && cfg.party_departure_guids.count(guid) != 0;
}

// Destination: a departure from a dungeon travels only through the LFG leave hook on 3.3.5 (ordinary grouped dungeon
// departure has delayed homebind evacuation and is not a scoped motor). Classic has no Dungeon Finder group, so a
// departure inside a dungeon is never offered here; outside one the body stays where it is.
bool Destination(Player* p, Party::Request& r)
{
    r.travel = p->GetMap()->IsDungeon();
    return !r.travel;
}

// AiMmoPartyDeparture::Ready.
bool Ready(Player* p)
{
    Group* group = p ? p->GetGroup() : nullptr;
    if (!p || !Selected(p->GetGUID().GetCounter()) || !Registered(p) || OwnedCompanion(p) || !p->IsInWorld() || !p->IsAlive() ||
        p->IsInCombat() || p->IsNonMeleeSpellCast(false) || p->isMoving() || p->duel || !p->GetLootGUID().IsEmpty() ||
        p->GetTradeData() || p->IsInFlight() || p->IsBeingTeleported() || p->InBattleground() || p->InBattlegroundQueue() ||
        !group || group->GetMembersCount() < 3 || group->GetMembersCount() > 40 || LedgerOf(p).phase == "admitted" ||
        // another native commitment (3.3.5: instance exit, auction travel, rendezvous, reagent travel, owned quest, soul
        // duel, gathering) holds the body's soul lease
        SoulHeldByOther(p->GetGUID().GetCounter()) || !WorldLoadReady())
        return false;
    Party::Request destination;
    if (!Destination(p, destination))
        return false;
    lfg::LfgState const state = sLFGMgr->GetState(p->GetGUID());
    if (state != lfg::LFG_STATE_NONE && state != lfg::LFG_STATE_DUNGEON && state != lfg::LFG_STATE_FINISHED_DUNGEON)
        return false;
    // Never abandon a live human's group or an ongoing fight. Offline members cannot be identified here and therefore
    // are not inferred to be bots.
    bool ownMember = false;
    for (Group::MemberSlot const& member : group->GetMemberSlots())
    {
        if (member.guid == p->GetGUID())
            ownMember = true;
        Player* peer = ObjectAccessor::FindPlayer(member.guid);
        if (!peer || !Registered(peer) || OwnedCompanion(peer) || !peer->IsInWorld() || peer->IsInCombat() || peer->IsBeingTeleported())
            return false;
    }
    return ownMember;
}

struct Observation
{
    std::uint32_t character = 0, group = 0, members = 0, map = 0, instance = 0, phase = 0;
    std::uint64_t native = 0;
    bool lfg = false;
};

Observation Observe(Player* p)
{
    Observation o;
    o.character = static_cast<std::uint32_t>(p->GetGUID().GetCounter());
    o.native = Adapter::NativeGenerationOf(p);
    o.group = static_cast<std::uint32_t>(p->GetGroup()->GetGUID().GetCounter());
    o.members = p->GetGroup()->GetMembersCount();
    o.map = p->GetMapId();
    o.instance = p->GetInstanceId();
    o.phase = PhaseOf(p);
    o.lfg = p->GetGroup()->isLFGGroup();
    return o;
}

std::string SnapshotOf(Observation const& o)
{
    return "party|group=" + std::to_string(o.group) + "|members=" + std::to_string(o.members) + "|map=" + std::to_string(o.map) +
           "|instance=" + std::to_string(o.instance) + "|phase=" + std::to_string(o.phase) + "|native=" + std::to_string(o.native) +
           "|lfg=" + (o.lfg ? "1" : "0") + "|deserter=" + (o.lfg ? "1" : "0") + "|travel=0";
}

ReaderResult ReadOpportunity(ReaderCall const& call)
{
    ReaderResult r;
    Player* p = call.body;
    if (!Ready(p))
    {
        // Not an error: the opportunity is simply absent (3.3.5 returns nil).
        r.json = "{\"observed_at_ms\":" + std::to_string(call.now_ms) + ",\"available\":false}";
        return r;
    }
    Observation const o = Observe(p);
    r.snapshot = SnapshotOf(o);
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("observed_at_ms");      w.Uint64(call.now_ms);
    w.Key("snapshot");            w.String(r.snapshot.c_str());
    w.Key("available");           w.Bool(true);
    w.Key("character_guid");      w.Uint(o.character);
    w.Key("native_generation");   w.Uint64(o.native);
    w.Key("group_guid");          w.Uint(o.group);
    w.Key("member_count");        w.Uint(o.members);
    w.Key("map_id");              w.Uint(o.map);
    w.Key("instance_id");         w.Uint(o.instance);
    w.Key("phase_mask");          w.Uint(o.phase);
    w.Key("execution_available"); w.Bool(true);
    w.Key("lfg_party");           w.Bool(o.lfg);
    w.Key("deserter_possible");   w.Bool(o.lfg);
    w.Key("evidence_source");     w.String("native_party_departure_opportunity");
    w.EndObject();
    r.json = std::string(buf.GetString(), buf.GetSize());
    return r;
}

std::string ReceiptJson(Party::Ledger const& ledger)
{
    Party::Request const& r = ledger.request;
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("lease_id");               w.String(r.lease.c_str());
    w.Key("boot_id");                w.String(r.boot.c_str());
    w.Key("character_guid");         w.Uint(r.body);
    w.Key("native_generation");      w.Uint64(r.generation);
    w.Key("group_guid");             w.Uint(r.group);
    w.Key("map_id");                 w.Uint(r.map);
    w.Key("instance_id");            w.Uint(r.instance);
    w.Key("phase_mask");             w.Uint(r.phase);
    w.Key("member_count_before");    w.Uint(r.members);
    w.Key("member_count_after");     w.Uint(ledger.membersAfter);
    w.Key("admitted_at_ms");         w.Uint64(ledger.admittedAt);
    w.Key("departed_at_ms");         w.Uint64(ledger.departedAt);
    w.Key("expires_at_ms");          w.Uint64(r.expires);
    w.Key("phase");                  w.String(ledger.phase.c_str());
    w.Key("reason");                 w.String(ledger.reason.c_str());
    w.Key("own_membership_removed"); w.Bool(ledger.ownRemoved);
    w.Key("peers_retained");         w.Bool(ledger.peersRetained);
    w.Key("deserter_applied");       w.Bool(ledger.deserterApplied);
    w.Key("arrival");
    w.StartObject();
    w.Key("map_id");      w.Uint(ledger.arrivedMap);
    w.Key("instance_id"); w.Uint(ledger.arrivedInstance);
    w.Key("x");           w.Double(std::isfinite(ledger.arrivedX) ? ledger.arrivedX : 0.0);
    w.Key("y");           w.Double(std::isfinite(ledger.arrivedY) ? ledger.arrivedY : 0.0);
    w.Key("z");           w.Double(std::isfinite(ledger.arrivedZ) ? ledger.arrivedZ : 0.0);
    w.EndObject();
    w.Key("evidence_source"); w.String("native_party_membership_transition");
    w.EndObject();
    return std::string(buf.GetString(), buf.GetSize());
}

AdmitResult Denied(char const* reason)
{
    AdmitResult r;
    r.admitted = false;
    r.native_reason = reason;
    return r;
}

// leave_party: one self-departure, executed once at admission through the normal leave-group opcode handler.
class LeavePartyLease : public NativeLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Player* p = call.body;
        rapidjson::Document d;
        if (d.Parse(paramsJson.c_str()).HasParseError() || !d.IsObject())
            return Denied("invalid_lease");
        auto u = [&](char const* key) -> std::uint64_t {
            auto it = d.FindMember(key);
            return it != d.MemberEnd() && it->value.IsUint64() ? it->value.GetUint64() : ~0ull;
        };
        Party::Request r;
        r.lease = *call.lease_id;
        r.boot = Adapter::Instance().BootId();
        r.body = static_cast<std::uint32_t>(call.guid);
        r.group = static_cast<std::uint32_t>(u("group_guid"));
        r.generation = u("native_generation");
        r.map = static_cast<std::uint32_t>(u("map_id"));
        r.instance = static_cast<std::uint32_t>(u("instance_id"));
        r.phase = static_cast<std::uint32_t>(u("phase_mask"));
        r.members = static_cast<std::uint32_t>(u("member_count"));
        r.expires = call.expires_at_ms;
        r.travel = false;
        std::uint64_t const now = call.now_ms;
        if (!Ready(p) || !(r.expires > now && r.expires - now <= Party::kDepartureMaxMs))
            return Denied("native_dispatch_rejected");
        Party::Ledger& ledger = LedgerOf(p);
        Group* group = p->GetGroup();
        Party::Request destination;
        if (!Destination(p, destination) || destination.travel != r.travel || !ledger.CanAdmit(r, now) ||
            group->GetGUID().GetCounter() != r.group || Adapter::NativeGenerationOf(p) != r.generation ||
            p->GetMapId() != r.map || p->GetInstanceId() != r.instance || PhaseOf(p) != r.phase || group->GetMembersCount() != r.members)
            return Denied("native_dispatch_rejected");
        // Consume before the native handler: a callback loss or ambiguous result cannot replay this irreversible
        // self-leave (the protocol also tombstones the lease id for the rest of the boot).
        if (!ledger.Admit(r, now))
            return Denied("native_dispatch_rejected");
        ObjectGuid const own = p->GetGUID();
        ObjectGuid const groupGuid = group->GetGUID();
        for (Group::MemberSlot const& member : group->GetMemberSlots())
            if (member.guid != own)
                ledger.retainedPeers.insert(static_cast<std::uint32_t>(member.guid.GetCounter()));
        // The normal self-leave opcode, not Group::Disband or a raw RemoveMember.
        WorldPackets::Party::LeaveGroup packet{ WorldPacket(CMSG_LEAVE_GROUP) };
        p->GetSession()->HandleLeaveGroupOpcode(packet);
        // Resolve the group afresh: no pre-dispatch Group pointer survives native hooks.
        Group* remaining = sGroupMgr->GetGroupByGUID(groupGuid);
        std::set<std::uint32_t> after;
        if (remaining)
            for (Group::MemberSlot const& member : remaining->GetMemberSlots())
                after.insert(static_cast<std::uint32_t>(member.guid.GetCounter()));
        bool const removed = !p->GetGroup() && !after.count(static_cast<std::uint32_t>(own.GetCounter()));
        bool const retained = remaining && after == ledger.retainedPeers;
        ledger.Finish(Adapter::EpochMs(), Adapter::NativeGenerationOf(p), p->GetMapId(), p->GetInstanceId(), PhaseOf(p), removed,
                      retained, static_cast<std::uint32_t>(after.size()), p->GetPositionX(), p->GetPositionY(), p->GetPositionZ(),
                      p->HasAura(lfg::LFG_SPELL_DUNGEON_DESERTER));
        TC_LOG_INFO("server.worldserver", "[ai-soul-party] {} left group {} ({} -> {} members): {}", p->GetName(), r.group, r.members,
                    after.size(), ledger.reason);
        AdmitResult a;
        a.admitted = true;
        a.native_reason = "self_departure_dispatched";
        a.phase = "dispatched";
        a.immediate = true;
        // Completion is the native membership receipt, not the dispatch.
        a.outcome = LeaseOutcome{ ledger.phase, true, ledger.reason, ReceiptJson(ledger) };
        return a;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& /*call*/) override { return std::nullopt; }
    void Cancel(LeaseCall const& /*call*/, std::string const& /*reason*/) override { }
};

std::uint64_t SteadySeconds()
{
    return static_cast<std::uint64_t>(
        std::chrono::duration_cast<std::chrono::seconds>(std::chrono::steady_clock::now().time_since_epoch()).count());
}

bool AbsenceEnabled()
{
    static bool const enabled = sConfigMgr->GetBoolDefault("AiSoulBridge.PartyAbsence.Enable", true, true);
    return enabled;
}

} // namespace

void RegisterPartyFamily(SoulProtocol& protocol)
{
    protocol.RegisterReader("party_departure_opportunity", &ReadOpportunity);
    LeaseAdapterSpec spec;
    spec.reader = "party_departure_opportunity";
    spec.make = [] { return std::make_unique<LeavePartyLease>(); };
    protocol.RegisterLeaseAdapter("leave_party", std::move(spec));
}

// mod-playerbots-party-absence.patch: a world bot in an ordinary 2-5 member party with a human member leaves it once
// every human has been offline for five minutes (retrying at most every 30 s), and never while any human is online.
void TickPartyAbsence(std::uint64_t nowMs)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (nowMs < g_nextAbsenceMs || !AbsenceEnabled() || !Playerbot::Services::Initialized())
        return;
    g_nextAbsenceMs = nowMs + 1000;
    std::vector<std::uint64_t> bots;
    Playerbot::Services::Registry().for_each([&](Playerbot::BotId id, auto const&) { bots.push_back(id); });
    std::unordered_map<std::uint64_t, Party::Absence> next;
    std::uint64_t const now = SteadySeconds();
    for (std::uint64_t id : bots)
    {
        Player* bot = Adapter::Instance().FindPlayer(id);
        if (!bot || !IsBotSession(bot))
            continue;
        Group* group = bot->GetGroup();
        bool eligible = group && !OwnedCompanion(bot) && !bot->InBattleground() && !group->isRaidGroup() && !group->isBGGroup() &&
                        !group->isBFGroup() && group->GetMembersCount() >= 2 && group->GetMembersCount() <= 5;
        bool hasHuman = false, humanOnline = false;
        bool safe = bot->IsAlive() && !bot->IsInCombat() && !bot->IsBeingTeleported() && !bot->IsDuringRemoveFromWorld();
        if (eligible)
            for (Group::MemberSlot const& slot : group->GetMemberSlots())
            {
                if (!sCharacterCache->GetCharacterAccountIdByGuid(slot.guid))
                {
                    eligible = false;
                    break;
                }
                Player* member = ObjectAccessor::FindPlayer(slot.guid);
                if (member && member->IsInWorld() && member->IsInCombat())
                    safe = false;
                if (!Playerbot::Services::Lifecycle().is_bot(slot.guid.GetCounter()))
                {
                    hasHuman = true;
                    if (member && member->IsInWorld() && !member->IsDuringRemoveFromWorld())
                        humanOnline = true;
                }
            }
        Party::Absence absence = g_absence.count(id) ? g_absence[id] : Party::Absence{};
        if (absence.Update(group ? group->GetGUID().GetCounter() : 0, now, eligible, hasHuman, humanOnline, safe))
        {
            // The ordinary session handler keeps membership persistence and instance removal native. This records a
            // request, not a claim that the character has already left.
            TC_LOG_INFO("server.worldserver", "[ai-soul-party] absence leave requested bot={} group={}", id, group->GetGUID().GetCounter());
            WorldPackets::Party::LeaveGroup packet{ WorldPacket(CMSG_LEAVE_GROUP) };
            bot->GetSession()->HandleLeaveGroupOpcode(packet);
        }
        if (absence.waiting)
            next[id] = absence;
    }
    g_absence.swap(next);
    // Ledgers of bodies that left the world go with them.
    for (auto it = g_ledgers.begin(); it != g_ledgers.end();)
        it = Adapter::Instance().FindPlayer(it->first) ? std::next(it) : g_ledgers.erase(it);
#else
    (void)nowMs;
#endif
}

} // namespace AiSoul
