// SPDX-License-Identifier: GPL-2.0-or-later
// F7 dungeon preparation and F8 dungeon formation/cohesion on WoW Forever (see AiSoulDungeon.h).
//
// 3.3.5 source → here:
//   AiMmoDungeonReadiness.h      ReadyForPreparation / ReadyForQueue / ReadyWhileQueued
//   AiMmoDungeonRole.h           NativeRole (PlayerbotV2's own role instead of LfgJoinAction::GetRoles)
//   AiMmoDungeonProposal.h       NativeGate / NativeDungeonEnabled / AllFiveCurrent / the proposal gate (FormRuns)
//   AiMmoDungeonQueue.h          QueuePreparation: reserve once, then take the body's place in the soul finder queue
//   AiMmoDungeonMailboxNative.h  LeavePreparationQueue / Pulse
//   AiMmoDungeonMailboxLua.h     the dungeon_preparation lease (Submit, step dispatch / cancel, the Read receipt)
//   AiMmoDungeonObservationLua.h dungeon_readiness / dungeon_instance readers
//   AiMmoLfgArrival.h + mod-playerbots-lfg-arrival-retry.patch       TickArrivals
//   mod-playerbots-cohort-lfg-login-fence.patch                       OnLogin
//   mod-playerbots-dungeon-exact-join.patch + azerothcore-dungeon-proposal-gate.patch   FenceExtra (queue class)
//
// Classic substitutions: the Dungeon Finder queue / proposal / LFG teleport is PlayerbotV2's `.bot dungeon` finder
// (patch 0014: the exact five form the party, the tank leads it in, the members are brought after); the LFG catalog is
// LFGDungeons.db2 id 5 (map 36, normal) and the finder's own entry for that map (its level range and door); an LFG lock
// is the finder's door check (Map::PlayerCannotEnter).

#include "AiSoulDungeon.h"
#include "AiSoulAdapter.h"
#include "AiSoulChat.h"
#include "AiSoulLeaseGate.h"

#include "DB2Stores.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "Group.h"
#include "GroupMgr.h"
#include "LFGMgr.h"
#include "Log.h"
#include "Map.h"
#include "ObjectAccessor.h"
#include "Player.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Bot/BotCommandParser.h"
#include "Bot/BotRegistry.h"
#include "BotListedGroupPlan.h"
#include "DungeonFinderPlan.h"
#include "Fleet/OwnerRegistry.h"
#include "LfgBotFill.h"
#include "Services.h"
#include "Util/ConfigReader.h"
#endif

#include <rapidjson/document.h>
#include <rapidjson/stringbuffer.h>
#include <rapidjson/writer.h>

#include <cmath>
#include <cstdlib>
#include <memory>
#include <set>
#include <unordered_map>
#include <vector>

namespace AiSoul
{

namespace
{

using namespace AiMmoDungeonAuthority;
namespace Content = AiMmoDungeonContent;
using Writer = rapidjson::Writer<rapidjson::StringBuffer>;

constexpr std::uint64_t kFormTickMs = 250;
constexpr std::uint64_t kArrivalTickMs = 1000;

bool SelectedBody(std::uint32_t body) { return Chat::InChatCohort(body); }
std::uint64_t Now() { return Adapter::EpochMs(); }
std::string NativeBoot() { return Adapter::Instance().BootId(); }

// ---------- per-login native state (3.3.5: Player::soulDungeon / soulDungeonMail) ----------------------------------

struct LoginState
{
    std::uint64_t native = 0;   // the PlayerbotV2 BotAI instance this state belongs to (one login)
    Ledger ledger;
    Mailbox mail;
};
std::unordered_map<std::uint64_t, std::unique_ptr<LoginState>> g_bodies;
FinderQueue g_queue;

// Formed soul parties of this boot: group low guid -> the run that formed it (its roster ends the 3.3.5 LFG group data).
struct Formed
{
    Request run;
    std::uint64_t leader = 0;
};
std::unordered_map<std::uint64_t, Formed> g_formed;
// Arrival retry leases (3.3.5 PlayerbotAI::lfgArrival), scoped to one BotAI instance.
struct Arrival
{
    std::uint64_t native = 0;
    AiMmoLfgArrival::Lease lease;
};
std::unordered_map<std::uint64_t, Arrival> g_arrivals;
std::uint64_t g_nextFormMs = 0, g_nextArrivalMs = 0;
std::unordered_map<std::string, std::string> g_formRefusals;   // run -> last finder refusal (logged once)

std::uint64_t NativeOf(Player const* p)
{
    return Adapter::NativeGenerationOf(p);
}

/** The state of the body's current login; a replaced login's state is dropped first (its ledger withdraws). */
LoginState* StateOf(Player* p, bool create)
{
    if (!p)
        return nullptr;
    std::uint64_t const guid = p->GetGUID().GetCounter();
    std::uint64_t const native = NativeOf(p);
    auto it = g_bodies.find(guid);
    if (it != g_bodies.end() && it->second->native == native && native)
        return it->second.get();
    if (!create || !native)
        return nullptr;
    if (it != g_bodies.end())
        g_bodies.erase(it);
    auto state = std::make_unique<LoginState>();
    state->native = native;
    LoginState* raw = state.get();
    g_bodies[guid] = std::move(state);
    return raw;
}

bool BotSession(Player const* p)
{
    return p && p->GetSession() && p->GetSession()->IsBot();
}

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
/** A PlayerbotV2 world bot: registered BotAI and no owning player (3.3.5: !IsRealPlayer() && !HasRealPlayerMaster()). */
bool WorldBot(Player const* p)
{
    std::uint64_t const id = p->GetGUID().GetCounter();
    return BotSession(p) && Playerbot::Services::Initialized() && Playerbot::Services::Registry().ai(id) != nullptr &&
           Playerbot::Services::Owners().GetOwner(id).account_id == 0;
}
#else
bool WorldBot(Player const*) { return false; }
#endif

// ---------- the exact content (3.3.5: sLFGDungeonStore 6 / map 36 / Difficulty 0 / LFG_TYPE_DUNGEON) ---------------

struct ContentCatalog
{
    bool ok = false;
    std::uint32_t minLevel = 0, maxLevel = 0;
};

/** LFGDungeons.db2 id 5 must be the normal 5-player Deadmines on map 36, and the finder must have one dungeon there. */
ContentCatalog Catalog()
{
    ContentCatalog c;
    LFGDungeonsEntry const* dungeon = sLFGDungeonsStore.LookupEntry(Content::kDungeonId);
    if (!dungeon || std::uint32_t(dungeon->MapID) != Content::kDungeonMap || std::uint32_t(dungeon->DifficultyID) != Content::kDifficulty ||
        dungeon->TypeID != lfg::LFG_TYPE_DUNGEON)
        return c;
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (!Playerbot::Services::Initialized())
        return c;
    unsigned found = 0;
    for (Playerbot::V2::ListedActivity const& a : Playerbot::Services::Config().lfg_bot_groups_activities())
        if (a.map == Content::kDungeonMap && a.size <= 5 && Playerbot::V2::FinderDungeonFor(a.activity))
        {
            ++found;
            c.minLevel = a.levelMin;
            c.maxLevel = a.levelMax;
        }
    c.ok = found == 1 && c.minLevel && c.minLevel <= c.maxLevel;
#endif
    return c;
}

/** The finder's door refuses the body (Map::PlayerCannotEnter: access level, attunement, a save of another instance).
 *  Never call InstanceMap::CannotEnter while the body is already on that map (TrinityCore Map.cpp:2969 ABORTs). */
bool Locked(Player* p)
{
    if (!p || p->GetMapId() == Content::kDungeonMap || (p->GetMap() && p->GetMap()->GetId() == Content::kDungeonMap))
        return false;
    return bool(Map::PlayerCannotEnter(Content::kDungeonMap, p));
}

bool FinderIdle(Player const* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return Playerbot::V2::DungeonFinderStatusOf(p->GetGUID().GetCounter()).phase == "idle";
#else
    (void)p;
    return false;
#endif
}

/** No PlayerbotV2 finder run, no TrinityCore LFG state, no soul finder place (3.3.5: LFG_STATE_NONE, no selected dungeon). */
bool QueueFree(Player* p)
{
    return FinderIdle(p) && sLFGMgr->GetState(p->GetGUID()) == lfg::LFG_STATE_NONE &&
           sLFGMgr->GetSelectedDungeons(p->GetGUID()).empty() && !g_queue.Of(p->GetGUID().GetCounter());
}

/** Idle for the queue apart from the queue itself (the 3.3.5 idle_for_lfg / ReadyForPreparation body facts). */
bool IdleBody(Player* p, std::string const& holder)
{
    return p->IsAlive() && !p->IsInCombat() && !p->IsNonMeleeSpellCast(false) && !p->GetGroup() && !p->InBattleground() &&
           !p->InBattlegroundQueue() && !p->GetTradeData() && p->GetLootGUID().IsEmpty() && !p->IsInFlight() &&
           !p->IsBeingTeleported() && p->GetMap() && !p->GetMap()->IsDungeon() &&
           // 3.3.5: auction travel, rendezvous, reagent travel, soul duel, gathering, an owned quest commitment. On Forever
           // each of those holds the body's soul lease.
           !SoulHeldByOther(p->GetGUID().GetCounter(), holder);
}

bool ReadyForPreparation(Player* p, Request const& r, std::string const& holder)
{
    if (!Dungeon::NativeDungeonEnabled() || !p || !WorldBot(p) || !p->GetSession() || p->GetSession()->PlayerLogout() ||
        !p->IsInWorld() || p->IsDuringRemoveFromWorld() || p->GetGUID().GetCounter() != r.body || !SelectedBody(r.body) ||
        NativeBoot() != r.boot || std::uint32_t(p->GetTeamId()) != r.team || r.dungeon != Content::kDungeonId ||
        r.map != Content::kDungeonMap)
        return false;
    ContentCatalog const catalog = Catalog();
    if (!catalog.ok || p->GetLevel() < catalog.minLevel || p->GetLevel() > catalog.maxLevel || Locked(p))
        return false;
    Member const* owner = OwnerOf(r);
    if (!owner || NativeOf(p) != owner->generation || Dungeon::NativeRole(p) != owner->role || Dungeon::TalentPoints(p) == 0)
        return false;
    return IdleBody(p, holder);
}

bool ReadyForQueue(Player* p, Request const& r, std::string const& holder)
{
    return ReadyForPreparation(p, r, holder) && QueueFree(p);
}

bool ReadyWhileQueued(Player* p, Request const& r, std::string const& holder, std::uint64_t now, std::uint64_t queuedAt)
{
    if (!ReadyForPreparation(p, r, holder) || !queuedAt || now < queuedAt)
        return false;
    // 3.3.5 also accepted LFG_STATE_NONE for 5 s while the join packet was still in the session queue; the soul finder
    // place is taken synchronously, so only the exact place counts. ROLECHECK / PROPOSAL are the forming finder run.
    Member const* owner = OwnerOf(r);
    std::optional<FinderQueue::Entry> place = g_queue.Of(r.body);
    return owner && place && place->run == r.run && place->role == owner->role &&
           sLFGMgr->GetState(p->GetGUID()) == lfg::LFG_STATE_NONE;
}

bool AllFiveCurrent(Request const& r, std::uint64_t now)
{
    return Dungeon::NativeDungeonEnabled() && NativeBoot() == r.boot && Dungeon::NativeGate().Allows(r, now);
}

// ---------- AiMmoDungeonReplay.h ReserveDungeonOnce (Forever: <LogsDir>/ai-mmo-dungeon-once) -----------------------

int OpenLogsDir()
{
    std::string dir = sLog->GetLogsDir();
    if (dir.empty())
        dir = ".";
    return open(dir.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
}

bool ReserveDungeonOnce(Request const& request, Member const& owner)
{
    int parent = OpenLogsDir();
    if (parent < 0)
        return false;
    bool result;
    {
        ReplayDirectory replay(parent);
        result = replay.Reserve(request, owner);
    }
    if (close(parent) != 0)
        result = false;
    return result;
}

bool MarkFormedGroup(std::uint64_t group, std::string const& run)
{
    int parent = OpenLogsDir();
    if (parent < 0)
        return false;
    bool result;
    {
        ReplayDirectory replay(parent);
        result = replay.MarkGroup(group, run);
    }
    if (close(parent) != 0)
        result = false;
    return result;
}

bool FormedGroupMarked(std::uint64_t group)
{
    int parent = OpenLogsDir();
    if (parent < 0)
        return false;
    bool result;
    {
        ReplayDirectory replay(parent);
        result = replay.GroupMarked(group);
    }
    close(parent);
    return result;
}

// ---------- AiMmoDungeonQueue.h QueuePreparation --------------------------------------------------------------------

// Trusted native owner-thread step. The all-five callback validates the shared immutable lease set; readiness,
// candidates or model-authored consent cannot replace that gate. "queued" is one place in the soul finder queue,
// never entry or completion.
char const* QueuePreparation(Player* p, LoginState& st, Request const& r, std::string const& holder)
{
    std::uint64_t now = Now();
    std::uint64_t const generation = NativeOf(p);
    if (!ReadyForQueue(p, r, holder) || !st.ledger.Current(now, generation, r.boot) || !(st.ledger.Binding() == r) ||
        !AllFiveCurrent(r, now))
        return "native_dungeon_queue_denied";
    Member const* owner = OwnerOf(r);
    if (!owner)
        return "native_dungeon_queue_denied";
    if (!st.ledger.Consume(r, now, p->GetGUID().GetCounter(), generation, r.boot, true, ReserveDungeonOnce))
        return "native_dungeon_reservation_unavailable";
    // fsync can outlast a short lease. Recheck before taking the place; partial failure never rolls back replay marks.
    now = Now();
    if (!ReadyForQueue(p, r, holder) || !st.ledger.RefreshNative(now, generation, r.boot, true) || !AllFiveCurrent(r, now) ||
        !g_queue.Join(r.body, r.run, owner->role, now))
    {
        st.ledger.Revoke(owner->lease, owner->generation);
        return "native_dungeon_queue_denied";
    }
    if (!st.ledger.RefreshNative(Now(), generation, r.boot, true, true))
        return "native_dungeon_packet_queued_authority_withdrawn";
    return "native_dungeon_packet_queued";
}

// ---------- AiMmoDungeonMailboxNative.h -----------------------------------------------------------------------------

// Only this preparation's own finder place is removed. Never teleport, leave a formed group, evict an instance actor,
// or clear another activity's movement/combat state.
void LeavePreparationQueue(Mailbox::View const& v)
{
    if (v.queuedAt)
        g_queue.Leave(v.request.body, v.request.run);
}

void EndView(LoginState& st, Mailbox::View& v, char const* phase, char const* reason, std::uint64_t now)
{
    if (Member const* owner = OwnerOf(v.request))
        st.ledger.Revoke(owner->lease, owner->generation);
    Dungeon::NativeGate().Withdraw(v.request);
    LeavePreparationQueue(v);
    v.phase = phase;
    v.reason = reason;
    v.observed = now;
}

/** One owner pulse (3.3.5 AiMmoDungeonAuthority::Pulse on every PlayerbotAI::UpdateAI). */
void Pulse(Player* p, LoginState& st)
{
    if (!p || !SelectedBody(p->GetGUID().GetCounter()))
        return;
    st.mail.Process([&](Mailbox::View& v) {
        Request const& r = v.request;
        std::uint64_t const now = Now();
        std::uint64_t const generation = NativeOf(p);
        std::string const boot = NativeBoot();
        Member const* owner = OwnerOf(r);
        std::string const holder = owner ? owner->lease : std::string();
        auto end = [&](char const* phase, char const* reason) { EndView(st, v, phase, reason, now); };
        if (!owner || r.body != p->GetGUID().GetCounter() || owner->generation != generation || boot != r.boot)
        { end("failed", "native_owner_or_boot_changed"); return; }
        if (v.cancel) { end("cancelled", "native_cancelled"); return; }
        if (now >= r.expires) { end("expired", "preparation_lease_expired"); return; }
        if (!Dungeon::NativeDungeonEnabled()) { end("failed", "native_dungeon_disabled"); return; }
        // Group/instance entry ends preparation scope, not the dungeon run.
        if (v.queuedAt && (p->GetGroup() || (p->GetMap() && p->GetMap()->IsDungeon())))
        { end("preparation_ended", "formed_group_or_instance_observed"); return; }
        if (v.phase == "submitted")
        {
            if (!ReadyForQueue(p, r, holder) || !Dungeon::NativeGate().BindBoot(boot) || !st.ledger.ObserveWith(Dungeon::NativeGate()) ||
                !st.ledger.Admit(r, now, r.body, generation, boot, true, SelectedBody))
            { end("denied", "native_preparation_admission_denied"); return; }
            v.phase = "admitted";
            v.reason = "native_preparation_admitted";
        }
        bool const ready = v.queuedAt ? ReadyWhileQueued(p, r, holder, now, v.queuedAt) : ReadyForQueue(p, r, holder);
        if (!st.ledger.RefreshNative(now, generation, boot, ready, v.queuedAt != 0))
        { end("failed", "native_preparation_readiness_changed"); return; }
        v.observed = now;
        if (!v.dispatch || v.queuedAt)
            return;
        if (!AllFiveCurrent(r, now)) { v.reason = "waiting_for_exact_five_native_authorities"; return; }
        std::string const result = QueuePreparation(p, st, r, holder);
        if (result == "native_dungeon_packet_queued")
        {
            v.queuedAt = Now();
            v.phase = "queued";
            v.reason = result;
        }
        else
        {
            // The place can already be taken even if its post-join gate refresh failed. Preserve that fact for cleanup.
            if (result == "native_dungeon_packet_queued_authority_withdrawn")
                v.queuedAt = Now();
            end("failed", result.c_str());
        }
    });
}

/** ReadSoulDungeonAuthority: the receipt the 3.3.5 ledger validates, verbatim. "" when the lease is not the owner's. */
std::string AuthorityReceipt(Mailbox::View const& value, std::string const& lease, std::uint64_t generation)
{
    Request const& r = value.request;
    Member const* owner = nullptr;
    for (Member const& member : r.roster)
        if (member.body == r.body && member.lease == lease)
            owner = &member;
    if (!owner || owner->generation != generation)
        return {};
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("lease_id"); w.String(lease.c_str());
    w.Key("run_id"); w.String(r.run.c_str());
    w.Key("dispatch_id"); w.String(r.dispatch.c_str());
    w.Key("boot_id"); w.String(r.boot.c_str());
    w.Key("phase"); w.String(value.phase.c_str());
    w.Key("reason"); w.String(value.reason.c_str());
    w.Key("evidence_source"); w.String("native_dungeon_preparation");
    w.Key("character_guid"); w.Uint64(r.body);
    w.Key("native_generation"); w.Uint64(owner->generation);
    w.Key("expires_at_ms"); w.Uint64(r.expires);
    w.Key("observed_at_ms"); w.Uint64(value.observed);
    w.Key("queued_at_ms"); w.Uint64(value.queuedAt);
    w.Key("gameplay_completion_observed"); w.Bool(false);
    w.EndObject();
    return buf.GetString();
}

/** The protocol phase of a mailbox phase (the protocol's terminal vocabulary has no "preparation_ended"). */
std::string LeasePhase(std::string const& phase)
{
    return phase == "preparation_ended" ? std::string("completed") : phase;
}

// ---------- the dungeon_preparation lease (AiMmoDungeonMailboxLua.h) -----------------------------------------------

struct PrepParams
{
    bool ok = false;
    Request request;
};

PrepParams ParsePrep(std::string const& json, std::uint64_t body)
{
    PrepParams out;
    rapidjson::Document d;
    if (d.Parse(json.c_str()).HasParseError() || !d.IsObject())
        return out;
    auto str = [&](char const* key, std::string& v) {
        auto m = d.FindMember(key);
        if (m == d.MemberEnd() || !m->value.IsString())
            return false;
        v = m->value.GetString();
        return true;
    };
    Request& r = out.request;
    std::string roster;
    auto expires = d.FindMember("expires_at_ms");
    auto team = d.FindMember("team_id");
    if (!str("run_id", r.run) || !str("dispatch_id", r.dispatch) || !str("boot_id", r.boot) || !str("roster", roster) ||
        expires == d.MemberEnd() || !expires->value.IsNumber() || team == d.MemberEnd() || !team->value.IsUint())
        return out;
    double const e = expires->value.GetDouble();
    if (!std::isfinite(e) || std::floor(e) != e || e <= 0 || e > 9007199254740991.0 || !ParseRoster(roster, r.roster))
        return out;
    r.expires = std::uint64_t(e);
    r.team = team->value.GetUint();
    r.body = std::uint32_t(body);
    r.dungeon = Content::kDungeonId;
    r.map = Content::kDungeonMap;
    out.ok = body <= 0xffffffffULL;
    return out;
}

class PreparationLease : public SoulHeldLease
{
public:
    AdmitResult Admit(LeaseCall const& c, std::string const& params) override
    {
        AdmitResult deny;
        deny.admitted = false;
        deny.native_reason = "native_preparation_submit_rejected";
        PrepParams prep = ParsePrep(params, c.guid);
        Member const* owner = prep.ok ? OwnerOf(prep.request) : nullptr;
        // The lease is the owner's preparation lease, fenced to the run's expiry and the owner's native generation.
        if (!Dungeon::NativeDungeonEnabled() || !c.body || !owner || owner->lease != *c.lease_id ||
            owner->generation != c.native_generation || prep.request.expires != c.expires_at_ms)
            return deny;
        if (auto denied = TakeHold(c, SoulClass::kLeaseDefault))
            return *denied;
        LoginState* st = StateOf(c.body, true);
        if (!st || !st->mail.Submit(prep.request, Now(), prep.request.body, c.native_generation, NativeBoot(), SelectedBody))
        {
            DropHold();
            return deny;
        }
        request_ = prep.request;
        lease_ = *c.lease_id;
        native_ = c.native_generation;
        AdmitResult ok;
        ok.admitted = true;
        ok.native_reason = "owner_update_pending";   // an enqueue acknowledgment, not native admission
        ok.phase = "submitted";
        return ok;
    }

    StepResult Step(LeaseCall const& c, std::string const& step, std::string const&) override
    {
        StepResult r;
        LoginState* st = StateOf(c.body, false);
        bool done = false;
        if (step == "dispatch")
            done = st && Dungeon::NativeDungeonEnabled() && st->mail.Command(lease_, native_, false);
        else if (step == "cancel")
            done = st && st->mail.Command(lease_, native_, true, [](Request const& x) { Dungeon::NativeGate().Withdraw(x); });
        else
        {
            r.ok = false;
            r.error = "unknown_step";
            return r;
        }
        if (!done)
        {
            r.ok = false;
            r.error = step == "dispatch" ? "dispatch_rejected" : "cancel_rejected";
        }
        // World/queue cancellation awaits the owner pulse (the next Poll), as on 3.3.5.
        return r;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& c) override
    {
        LoginState* st = StateOf(c.body, false);
        if (!st)
            return Terminal("failed", "native_owner_or_boot_changed", "{}");
        Pulse(c.body, *st);
        std::optional<Mailbox::View> view = st->mail.Read();
        if (!view || !(view->request == request_))
            return Terminal("failed", "native_owner_or_boot_changed", "{}");
        std::string const receipt = AuthorityReceipt(*view, lease_, native_);
        if (Mailbox::Terminal(view->phase))
            return Terminal(LeasePhase(view->phase), view->reason, receipt);
        if (view->phase != reported_)
        {
            reported_ = view->phase;
            return LeaseOutcome{ view->phase, false, view->reason, receipt };
        }
        return std::nullopt;
    }

    void Cancel(LeaseCall const& c, std::string const&) override
    {
        // The engine ended the lease (soul.lease.cancel, a revoke or its expiry): end the native preparation at once,
        // as the next owner pulse would after CancelSoulDungeonAuthority.
        if (LoginState* st = c.body ? StateOf(c.body, false) : nullptr)
        {
            st->mail.Command(lease_, native_, true, [](Request const& x) { Dungeon::NativeGate().Withdraw(x); });
            st->mail.Process([&](Mailbox::View& v) {
                if (v.request == request_)
                    EndView(*st, v, "cancelled", "native_cancelled", Now());
            });
        }
        else
        {
            Dungeon::NativeGate().Withdraw(request_);
            g_queue.Leave(request_.body, request_.run);
        }
        DropHold();
    }

private:
    Request request_;
    std::string lease_;
    std::uint64_t native_ = 0;
    std::string reported_ = "submitted";
};

// ---------- the proposal gate and the finder (3.3.5 LFGQueue / LFGMgr proposal + teleport) ---------------------------

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
void FormRuns()
{
    if (!Dungeon::NativeDungeonEnabled() || !g_queue.Size())
        return;
    std::string const boot = NativeBoot();
    for (std::string const& run : g_queue.Runs())
    {
        std::vector<std::uint32_t> const bodies = g_queue.BodiesOf(run);
        if (bodies.size() != 5)
            continue;
        std::optional<Request> record = Dungeon::NativeGate().RecordOf(bodies.front());
        if (!record || record->run != run)
            continue;
        std::optional<std::array<std::uint32_t, 5>> five = g_queue.Complete(*record);
        // The exact native dungeon and the independently authorized five must agree (AllowProposal).
        if (!five || !Dungeon::NativeGate().AllowsProposal(*five, Content::kDungeonId, Now(), boot))
            continue;
        Player* leader = nullptr;
        std::vector<Player*> members;
        bool present = true;
        for (Member const& m : record->roster)
        {
            Player* p = Adapter::Instance().FindPlayer(m.body);
            if (!p || NativeOf(p) != m.generation || !WorldBot(p))
            {
                present = false;
                break;
            }
            // The tank leads the party in (F8 tank lead); the others are its members.
            if (m.role == Content::kRoleTank)
                leader = p;
            else
                members.push_back(p);
        }
        if (!present || !leader || members.size() != 4)
            continue;
        std::string msg;
        if (!Playerbot::V2::DungeonFinderQueueSouls(leader, members, Content::kDungeonMap, msg))
        {
            std::string& last = g_formRefusals[run];
            if (last != msg)
            {
                last = msg;
                TC_LOG_INFO("server.worldserver", "[ai-soul-dungeon] run {}: the finder refused the five: {}", run, msg);
            }
            continue;
        }
        g_formRefusals.erase(run);
        Group* group = leader->GetGroup();
        std::uint64_t const groupLow = group ? group->GetGUID().GetCounter() : 0;
        if (groupLow)
        {
            g_formed[groupLow] = Formed{ *record, leader->GetGUID().GetCounter() };
            if (!MarkFormedGroup(groupLow, run))
                TC_LOG_ERROR("server.worldserver", "[ai-soul-dungeon] run {}: the formed group {} marker was not written", run, groupLow);
        }
        // The places are spent: the five pulses now see the formed group and end preparation.
        for (Member const& m : record->roster)
            g_queue.Leave(m.body, run);
        TC_LOG_INFO("server.worldserver", "[ai-soul-dungeon] run {}: {} leads the five into {} (group {})", run, leader->GetName(), msg,
                    groupLow);
    }
}

// mod-playerbots-lfg-arrival-retry.patch on the soul finder party: a member the finder could not bring is brought again,
// every 30 s, at most 20 times, only once the leader stands in the instance and the member is safe to move.
void TickArrivals(std::uint64_t nowMs)
{
    for (auto it = g_formed.begin(); it != g_formed.end();)
    {
        auto const& store = sGroupMgr->GetGroupStore();
        auto found = store.find(it->first);
        if (found == store.end() || !found->second)
        {
            it = g_formed.erase(it);
            continue;
        }
        Group* group = found->second;
        Player* leader = ObjectAccessor::FindConnectedPlayer(group->GetLeaderGUID());
        std::uint32_t const leaderInstance = leader && leader->IsInWorld() ? leader->GetInstanceId() : 0;
        bool const leaderRunActive = leader && !FinderIdle(leader);   // the finder's own first bring has not happened yet
        for (Group::MemberSlot const& slot : group->GetMemberSlots())
        {
            Player* bot = ObjectAccessor::FindConnectedPlayer(slot.guid);
            std::uint64_t const id = slot.guid.GetCounter();
            if (!bot || !bot->IsInWorld())
            {
                g_arrivals.erase(id);
                continue;
            }
            Arrival& a = g_arrivals[id];
            if (a.native != NativeOf(bot))
                a = Arrival{ NativeOf(bot), {} };
            bool const self = group->GetLeaderGUID() == bot->GetGUID();
            bool const leaderReady = AiMmoLfgArrival::LeaderReady(self, leader != nullptr && leader->IsInWorld(),
                leader && leader->GetMapId() == Content::kDungeonMap, leaderInstance);
            bool const eligible = leaderReady && !leaderRunActive && WorldBot(bot) && SelectedBody(std::uint32_t(id)) &&
                !bot->InBattleground() && !group->isRaidGroup() && !group->isBGGroup() && !group->isBFGroup();
            bool const arrived = eligible && AiMmoLfgArrival::ArrivedTogether(self, bot->GetMapId(), bot->GetInstanceId(),
                Content::kDungeonMap, leaderReady, leaderInstance);
            bool const safe = AiMmoLfgArrival::SafeToRequest(bot->IsAlive(), bot->IsInCombat(), bot->IsBeingTeleported(),
                bot->IsDuringRemoveFromWorld(), bot->IsFalling(), bot->HasUnitState(UNIT_STATE_JUMPING));
            if (a.lease.Update(it->first, nowMs / 1000, eligible, arrived, safe))
            {
                std::string const why = Playerbot::V2::DungeonFinderBringSoul(leader, bot);
                TC_LOG_INFO("server.worldserver", "[ai-soul-dungeon] arrival retry requested bot={} group={} attempt={}{}{}", id,
                            it->first, a.lease.attempts, why.empty() ? "" : " refused: ", why);
            }
        }
        ++it;
    }
}
#endif

void Tick(std::uint64_t nowMs)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (!Playerbot::Services::Initialized())
        return;
    if (nowMs >= g_nextFormMs)
    {
        g_nextFormMs = nowMs + kFormTickMs;
        FormRuns();
    }
    if (nowMs >= g_nextArrivalMs)
    {
        g_nextArrivalMs = nowMs + kArrivalTickMs;
        TickArrivals(nowMs);
    }
#else
    (void)nowMs;
#endif
}

// ---------- readers (AiMmoDungeonObservationLua.h) -----------------------------------------------------------------

char const* RoleName(std::uint32_t role)
{
    return role == Content::kRoleTank ? "tank" : role == Content::kRoleHealer ? "healer" : role == Content::kRoleDamage ? "damage" : "unknown";
}

std::uint32_t PhaseOf(WorldObject const* o)
{
    auto const& phases = o->GetPhaseShift().GetPhases();
    return phases.empty() ? 1u : static_cast<std::uint32_t>(phases.begin()->Id);
}

ReaderResult Unavailable(std::uint64_t now)
{
    ReaderResult r;
    r.json = "{\"available\":false,\"observed_at_ms\":" + std::to_string(now) + "}";
    return r;
}

// GetRoles reads the existing native spec; never a queue join, which would initialize builds and submit packets.
ReaderResult ReadReadiness(ReaderCall const& c)
{
    Player* p = c.body;
    if (!p || !WorldBot(p) || !SelectedBody(std::uint32_t(c.guid)) || !BotSession(p) || !p->IsInWorld())
        return Unavailable(c.now_ms);
    ContentCatalog const catalog = Catalog();
    if (!catalog.ok)
        return Unavailable(c.now_ms);
    std::uint32_t const role = Dungeon::NativeRole(p);
    bool const inRange = p->GetLevel() >= catalog.minLevel && p->GetLevel() <= catalog.maxLevel;
    bool const idle = IdleBody(p, std::string()) && QueueFree(p);
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("available"); w.Bool(true);
    w.Key("observed_at_ms"); w.Uint64(c.now_ms);
    w.Key("character_guid"); w.Uint64(c.guid);
    w.Key("native_generation"); w.Uint64(NativeOf(p));
    w.Key("dungeon_id"); w.Uint(Content::kDungeonId);
    w.Key("dungeon_map_id"); w.Uint(Content::kDungeonMap);
    w.Key("level"); w.Uint(p->GetLevel());
    w.Key("minimum_level"); w.Uint(catalog.minLevel);
    w.Key("maximum_level"); w.Uint(catalog.maxLevel);
    w.Key("team_id"); w.Uint(std::uint32_t(p->GetTeamId()));
    w.Key("talent_points"); w.Uint(Dungeon::TalentPoints(p));
    w.Key("native_role"); w.String(RoleName(role));
    w.Key("level_in_catalog_range"); w.Bool(inRange);
    w.Key("native_lock_present"); w.Bool(Locked(p));
    w.Key("idle_for_lfg"); w.Bool(idle);
    w.Key("execution_available"); w.Bool(false);
    w.Key("evidence_source"); w.String("native_lfg_readiness");
    w.EndObject();
    ReaderResult r;
    r.json = buf.GetString();
    return r;
}

// Own native instance facts only. Group membership is not independent consent, peer co-location, encounter authority or a
// completed dungeon.
ReaderResult ReadInstance(ReaderCall const& c)
{
    Player* p = c.body;
    Group* group = p ? p->GetGroup() : nullptr;
    if (!p || !WorldBot(p) || !SelectedBody(std::uint32_t(c.guid)) || !BotSession(p) || !p->IsInWorld() ||
        p->IsDuringRemoveFromWorld() || p->IsBeingTeleported() || !p->GetMap() || !p->GetMap()->IsDungeon() ||
        p->GetMapId() != Content::kDungeonMap || !p->GetInstanceId() || !group || group->isRaidGroup() || group->isBGGroup() ||
        group->isBFGroup() || group->GetMembersCount() != 5 || !Dungeon::SoulFormedGroup(group->GetGUID().GetCounter()))
        return Unavailable(c.now_ms);
    std::set<std::uint32_t> roster;
    for (Group::MemberSlot const& member : group->GetMemberSlots())
        if (!member.guid.IsPlayer() || !SelectedBody(std::uint32_t(member.guid.GetCounter())) ||
            !roster.insert(std::uint32_t(member.guid.GetCounter())).second)
            return Unavailable(c.now_ms);
    if (roster.size() != 5 || !roster.count(std::uint32_t(c.guid)) || !NativeOf(p))
        return Unavailable(c.now_ms);
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("available"); w.Bool(true);
    w.Key("observed_at_ms"); w.Uint64(c.now_ms);
    w.Key("character_guid"); w.Uint64(c.guid);
    w.Key("native_generation"); w.Uint64(NativeOf(p));
    w.Key("dungeon_id"); w.Uint(Content::kDungeonId);
    w.Key("map_id"); w.Uint(Content::kDungeonMap);
    w.Key("instance_id"); w.Uint(p->GetInstanceId());
    w.Key("group_guid"); w.Uint64(group->GetGUID().GetCounter());
    w.Key("actor_phase_mask"); w.Uint(PhaseOf(p));
    w.Key("member_character_guids");
    w.StartArray();
    for (std::uint32_t body : roster)
        w.Uint(body);
    w.EndArray();
    w.Key("native_role"); w.String(RoleName(Dungeon::NativeRole(p)));
    w.Key("alive"); w.Bool(p->IsAlive());
    w.Key("in_combat"); w.Bool(p->IsInCombat());
    w.Key("encounter_authority_available"); w.Bool(false);
    w.Key("gameplay_completion_observed"); w.Bool(false);
    w.Key("evidence_source"); w.String("native_dungeon_instance_membership");
    // run_progress (the loaded encounter catalog and its completed mask) is not reported: Forever's Deadmines has no final
    // encounter (LFGDungeons.db2 id 5 FinalEncounterID = 0, no end-of-dungeon DungeonEncounter flag) and its encounters carry
    // no kill-credit entry outside the Classic instance script (AzerothCore instance_encounters creditType / creditEntry).
    w.EndObject();
    ReaderResult r;
    r.json = buf.GetString();
    return r;
}

} // namespace

// ---------- public ---------------------------------------------------------------------------------------------------

namespace Dungeon
{

bool NativeDungeonEnabled()
{
    char const* value = std::getenv("AI_MMO_SOUL_DUNGEON_ENABLED");
    return value && std::string(value) == "1";
}

AiMmoDungeonAuthority::Gate& NativeGate()
{
    // Body states can outlive other static destructors at shutdown.
    static AiMmoDungeonAuthority::Gate* gate = new AiMmoDungeonAuthority::Gate(SelectedBody);
    return *gate;
}

std::optional<AiMmoDungeonAuthority::Mailbox::View> PreparationOf(Player* body)
{
    LoginState* st = StateOf(body, false);
    return st ? st->mail.Read() : std::nullopt;
}

std::uint32_t NativeRole(Player* body)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    switch (Playerbot::BotCommandParser::BotRole(body))
    {
        case Playerbot::Role::Tank:   return Content::kRoleTank;
        case Playerbot::Role::Healer: return Content::kRoleHealer;
        case Playerbot::Role::Dps:    return Content::kRoleDamage;
        default:                      return 0;
    }
#else
    (void)body;
    return 0;
#endif
}

std::uint32_t TalentPoints(Player* body)
{
    if (!body)
        return 0;
    UF::TraitConfig const* cfg = body->GetTraitConfig(body->m_activePlayerData->ActiveCombatTraitConfigID);
    if (!cfg)
        return 0;
    std::uint32_t points = 0;
    for (auto const& e : cfg->Entries)
        points += std::uint32_t(std::max<std::int32_t>(0, e.Rank));
    return points;
}

bool SoulFormedGroup(std::uint64_t groupLow)
{
    return groupLow && (g_formed.count(groupLow) || FormedGroupMarked(groupLow));
}

std::uint32_t FenceExtra(std::uint64_t guidLow)
{
    return NativeDungeonEnabled() && guidLow <= 0xffffffffULL && SelectedBody(std::uint32_t(guidLow)) ? SoulClass::kQueue : 0u;
}

void OnLogin(Player* player)
{
    // mod-playerbots-cohort-lfg-login-fence: a selected cohort body that logs in inside a soul-formed party has no current
    // preparation authority (a login is a new ledger), so it leaves that party. Ordinary bot parties are kept
    // (PlayerbotV2.AiMmo.PreserveBotParties, the 3.3.5 preserve-party-login).
    if (!player || !BotSession(player) || !NativeDungeonEnabled() || !SelectedBody(std::uint32_t(player->GetGUID().GetCounter())))
        return;
    Group* group = player->GetGroup();
    if (!group || group->isRaidGroup() || group->isBGGroup() || group->isBFGroup() || !SoulFormedGroup(group->GetGUID().GetCounter()))
        return;
    TC_LOG_INFO("server.worldserver", "[ai-soul-dungeon] {} logged in inside soul dungeon party {} without a current preparation: leaves it",
                player->GetName(), group->GetGUID().GetCounter());
    player->RemoveFromGroup();
}

void OnLogout(Player* player)
{
    if (!player)
        return;
    std::uint64_t const guid = player->GetGUID().GetCounter();
    auto it = g_bodies.find(guid);
    if (it == g_bodies.end())
        return;
    if (std::optional<Mailbox::View> v = it->second->mail.Read())
        if (v->queuedAt)
            g_queue.Leave(v->request.body, v->request.run);
    g_bodies.erase(it);   // the ledger withdraws its gate record
    g_arrivals.erase(guid);
}

} // namespace Dungeon

void RegisterDungeonFamily(SoulProtocol& protocol)
{
    protocol.RegisterReader("dungeon_readiness", &ReadReadiness);
    protocol.RegisterReader("dungeon_instance", &ReadInstance);
    LeaseAdapterSpec prep;
    prep.steps = { { "dispatch", { "admitted" } }, { "cancel", {} } };
    prep.make = [] { return std::make_unique<PreparationLease>(); };
    protocol.RegisterLeaseAdapter("dungeon_preparation", std::move(prep));
    RegisterFenceClasses([](Player* body) { return body ? Dungeon::FenceExtra(body->GetGUID().GetCounter()) : 0u; });
    Adapter::Instance().RegisterTick(&Tick);
}

} // namespace AiSoul
