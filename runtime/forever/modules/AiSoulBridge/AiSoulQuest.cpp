// SPDX-License-Identifier: GPL-2.0-or-later
// F6 owned quest execution on WoW Forever. See AiSoulQuest.h.
//
//   reader quest_snapshot   E.available_quests (13_continuous_quest_execution.lua): acquirable soul quest hints
//   reader quest_pair       quest_pairing.inspect native facts (02_quest_pairing.lua) for the body and a peer
//   reader quest_counters   the per-member native facts of the pair trials (12/14/15_*.lua snapshot functions)
//   reader owned_quest      ReadOwnedQuestExecution (AiMmoQuestExecutionLua.h)
//   lease  quest_activity   `rpg do quest activity <lease> <quest> 0 <expires>` (PlayerbotAI questActivity admission)
//   lease  quest_acquire    `rpg do quest acquire ...`: the same plus one acceptance of the exact quest
//   lease  quest_pair_focus `nc +new rpg` + `rpg do quest <quest> @<commitment>` or the activity trial's grouped lease
//   lease  quest_cancel     `rpg do quest cancel ...` (AiMmoQuestControl::Ledger::Cancel)
//
// On 3.3.5 a mod-playerbots NewRpg DoQuest objective owned by a commitment executes the quest; on Forever the lease
// holds the body's soul lease slot and names the quest as its soul quest focus (patch 0006), so PlayerbotV2's own quest
// machinery works exactly that quest and nothing it would choose itself. Admission, retirement reasons, the
// acquisition trace and the completion observation are the 3.3.5 ledger (AiSoulQuestCore.h), one per BotAI instance.

#include "AiSoulQuest.h"
#include "AiSoulAdapter.h"
#include "AiSoulCoordination.h"
#include "AiSoulLeaseGate.h"
#include "AiSoulNativeTime.h"
#include "AiSoulQuestCore.h"
#include "AiSoulSnapshots.h"

#include "Config.h"
#include "Creature.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "GridNotifiers.h"
#include "GridNotifiersImpl.h"
#include "Group.h"
#include "LFGMgr.h"
#include "Map.h"
#include "MotionMaster.h"
#include "MoveSpline.h"
#include "ObjectAccessor.h"
#include "ObjectMgr.h"
#include "Player.h"
#include "QuestDef.h"
#include "Spell.h"
#include "Timer.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Api/PlayerbotAPI.h"
#include "Bot/BotAI.h"
#include "Bot/BotRegistry.h"
#include "Bot/BotSnapshot.h"
#include "Bot/SoulQuestFocus.h"
#include "Fleet/OwnerRegistry.h"
#include "Services.h"
#include "Threading/SnapshotPublisher.h"
#endif

#include <rapidjson/document.h>
#include <rapidjson/stringbuffer.h>
#include <rapidjson/writer.h>

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <list>
#include <unordered_map>
#include <vector>

namespace AiSoul
{

namespace
{

using Writer = rapidjson::Writer<rapidjson::StringBuffer>;
using QuestActivity::AcquisitionStage;
using QuestActivity::Request;

// A quest lease leaves PlayerbotV2 nothing it would choose itself (the 3.3.5 `-new rpg` fence plus the owned DoQuest).
// The hold suppresses errands, social play, queues, gathering and owner catch-up outright; the quest, grind, travel and
// wander classes stay open only for the rules that work the soul quest focus (SoulQuestFocus.h kFocusOpen, patch 0006).
// Looting (quest items drop from the kills) and death recovery run, as 3.3.5's mod-playerbots runs them outside rpg.
constexpr std::uint32_t kFocusOpen = SoulClass::kQuest | SoulClass::kGrind | SoulClass::kTravel | SoulClass::kWander;
constexpr std::uint32_t kQuestHold = SoulClass::kLeaseDefault & ~kFocusOpen & ~SoulClass::kLoot & ~SoulClass::kRecovery;
constexpr float kGiverRange = 80.0f;          // E.available_quests: GetCreaturesInRange(80)
constexpr std::size_t kMaxHints = 20;

// The body's owned objective (3.3.5 NewRpgInfo::DoQuest with a commitmentId).
struct Focus
{
    std::uint32_t quest = 0;
    std::string   commitment;
    std::string   holder;                  // the lease that owns it
    bool          ledger = false;          // admitted by the QuestActivity ledger (activity / acquire)
    std::optional<Request> request;
    std::vector<std::uint64_t> pair;       // the two selected bodies of a grouped activity (AI_MMO_QUEST_ACTIVITY_GUIDS)
};

// One per PlayerbotV2 BotAI instance (3.3.5: the PlayerbotAI members questActivity, questControl and rpgInfo).
struct Body
{
    std::uint64_t        native = 0;
    QuestActivity::Lease activity;
    QuestControl::Ledger control;
    Focus                focus;
};

std::unordered_map<std::uint64_t, Body> g_bodies;

std::uint64_t Now()
{
    return Adapter::EpochMs();
}

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
Playerbot::BotAI* AiOf(Player const* p)
{
    if (!p || !p->GetSession() || !p->GetSession()->IsBot() || !Playerbot::Services::Initialized())
        return nullptr;
    return Playerbot::Services::Registry().ai(p->GetGUID().GetCounter());
}
#endif

bool V2Bot(Player const* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return AiOf(p) != nullptr;
#else
    (void)p;
    return false;
#endif
}

/** mod-playerbots HasRealPlayerMaster / IsRealPlayer: a companion a player owns, or a player's own character. */
bool Owned(Player const* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return !V2Bot(p) || Playerbot::Services::Owners().GetOwner(p->GetGUID().GetCounter()).account_id != 0;
#else
    (void)p;
    return true;
#endif
}

std::uint64_t GroupId(Player const* p)
{
    Group const* g = p->GetGroup();
    return g ? g->GetGUID().GetCounter() : 0;
}

bool InLfg(ObjectGuid const& guid)
{
    return sLFGMgr->GetState(guid) != lfg::LFG_STATE_NONE;
}

/** WorldPosition::isOverworld: a continent, never an instance, dungeon or battleground. */
bool Overworld(Player const* p)
{
    return p->GetMap() && !p->GetMap()->Instanceable();
}

std::uint32_t PhaseIdOf(WorldObject const* o)
{
    auto const& phases = o->GetPhaseShift().GetPhases();
    return phases.empty() ? 0u : static_cast<std::uint32_t>(phases.begin()->Id);
}

Body& BodyOf(Player const* p)
{
    Body& b = g_bodies[p->GetGUID().GetCounter()];
    std::uint64_t const native = Adapter::NativeGenerationOf(p);
    if (b.native != native)
    {
        // A new BotAI is a new PlayerbotAI: fresh ledgers, no objective (a hold never outlives its body either).
        b = Body{};
        b.native = native;
    }
    return b;
}

Body* FindBody(Player const* p)
{
    auto it = g_bodies.find(p->GetGUID().GetCounter());
    return it != g_bodies.end() && it->second.native == Adapter::NativeGenerationOf(p) ? &it->second : nullptr;
}

/** The objective still stands: its lease holds the slot with this quest as the focus. */
bool FocusLive(Player const* p, Body const& b)
{
    if (!b.focus.quest)
        return false;
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    Playerbot::BotAI* ai = AiOf(p);
    return ai && ai->soul_focus_quest() == b.focus.quest;
#else
    (void)p;
    return false;
#endif
}

void SetFocus(Player* p, Body& b, Focus f, bool acquireOpen)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (Playerbot::BotAI* ai = AiOf(p))
    {
        // The soul's explicit choice: the bot's own earlier give-ups of this quest do not hide it.
        ai->soul_focus_forget(f.quest);
        ai->soul_quest_focus().set(f.quest, acquireOpen);
    }
#else
    (void)p;
    (void)acquireOpen;
#endif
    b.focus = std::move(f);
}

/** rpgInfo.ChangeToIdle(): the objective is gone (the hold may stay until the lease ends). */
void ClearFocus(Player* p, Body& b, std::string const& holder = {})
{
    if (!holder.empty() && b.focus.holder != holder)
        return;
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (Playerbot::BotAI* ai = p ? AiOf(p) : nullptr)
        if (b.focus.quest && ai->soul_quest_focus().quest() == b.focus.quest)
            ai->soul_quest_focus().clear();
#else
    (void)p;
#endif
    b.focus = Focus{};
}

bool PairSelected(std::vector<std::uint64_t> const& pair, std::uint64_t guid)
{
    // QuestActivity::Selected: exactly two distinct configured bodies.
    return pair.size() == 2 && pair[0] && pair[1] && pair[0] != pair[1] && (guid == pair[0] || guid == pair[1]);
}

/** PlayerbotAI::QuestActivityEligible. */
bool ActivityEligible(Player* p, std::vector<std::uint64_t> const& pair)
{
    if (!p->IsInWorld() || !p->IsAlive() || p->IsBeingTeleported() || p->InBattleground() || p->InBattlegroundQueue() ||
        Owned(p) || !Overworld(p))
        return false;
    Group* group = p->GetGroup();
    // A continuous-soul lease may temporarily activate one otherwise-idle solo bot.
    if (!group)
        return FamilyConfig().execution;
    if (group->GetMembersCount() != 2 || group->isRaidGroup() || group->isLFGGroup() || group->isBGGroup() ||
        group->isBFGroup() || InLfg(group->GetGUID()))
        return false;
    unsigned count = 0;
    for (GroupReference const& ref : group->GetMembers())
    {
        Player* member = ref.GetSource();
        if (!member || !member->IsInWorld() || !PairSelected(pair, member->GetGUID().GetCounter()) || Owned(member) ||
            InLfg(member->GetGUID()))
            return false;
        ++count;
    }
    return count == 2;
}

/** quest_pairing eligible(): an unoccupied open-world bot (the soul mapping is checked by the sidecar). */
bool PairEligible(Player* p)
{
    return V2Bot(p) && !Owned(p) && p->IsInWorld() && p->IsAlive() && !p->IsInCombat() && !p->GetGroup() &&
           !p->GetGroupInvite() && !p->InBattleground() && !p->InBattlegroundQueue() && !p->isUsingLfg() &&
           !(p->GetMap() && p->GetMap()->IsDungeon());
}

// ---------- JSON -------------------------------------------------------------

rapidjson::Document ParseObject(std::string const* json)
{
    rapidjson::Document d;
    if (!json || d.Parse(json->c_str()).HasParseError() || !d.IsObject())
        d.SetObject();
    return d;
}

std::optional<std::uint64_t> U64(rapidjson::Value const& o, char const* key, std::uint64_t max)
{
    auto it = o.FindMember(key);
    if (it == o.MemberEnd() || !it->value.IsUint64() || it->value.GetUint64() > max)
        return std::nullopt;
    return it->value.GetUint64();
}

std::string Text(rapidjson::Value const& o, char const* key)
{
    auto it = o.FindMember(key);
    return it != o.MemberEnd() && it->value.IsString() ? std::string(it->value.GetString(), it->value.GetStringLength()) : std::string();
}

std::optional<bool> Flag(rapidjson::Value const& o, char const* key)
{
    auto it = o.FindMember(key);
    if (it == o.MemberEnd() || !it->value.IsBool())
        return std::nullopt;
    return it->value.GetBool();
}

std::vector<std::uint64_t> GuidList(rapidjson::Value const& o, char const* key, std::size_t max)
{
    std::vector<std::uint64_t> out;
    auto it = o.FindMember(key);
    if (it == o.MemberEnd() || !it->value.IsArray() || it->value.Size() > max)
        return out;
    for (auto const& v : it->value.GetArray())
        if (v.IsUint64() && v.GetUint64() <= 0xFFFFFFFFull)
            out.push_back(v.GetUint64());
    return out;
}

void Str(Writer& w, char const* key, std::string const& value)
{
    w.Key(key);
    w.String(value.c_str(), static_cast<rapidjson::SizeType>(value.size()));
}

double Finite(float v)
{
    return std::isfinite(v) ? static_cast<double>(v) : 0.0;
}

std::string Done(rapidjson::StringBuffer const& buf)
{
    return std::string(buf.GetString(), buf.GetSize());
}

ReaderResult Fail(char const* error)
{
    ReaderResult r;
    r.ok = false;
    r.error = error;
    return r;
}

AdmitResult Denied(char const* reason)
{
    AdmitResult r;
    r.admitted = false;
    r.native_reason = reason;
    return r;
}

/** The ReadOwnedQuestExecution acquisition table. */
void WriteTrace(Writer& w, Request const& r, QuestActivity::AcquisitionTrace const& t)
{
    w.StartObject();
    Str(w, "lease_id", r.commitment);
    w.Key("quest_id");            w.Uint64(r.quest);
    w.Key("expires_at_ms");       w.Uint64(r.expires);
    w.Key("observed_at_ms");      w.Uint64(t.observed);
    w.Key("stage");               w.String(QuestActivity::AcquisitionStageName(t.stage));
    w.Key("giver_guid");          w.Uint(t.giver);
    w.Key("giver_entry");         w.Uint(t.entry);
    w.Key("distance_milliyards"); w.Int(t.distanceMilli);
    w.Key("counts");
    w.StartArray();
    for (std::uint32_t c : t.counts)
        w.Uint(c);
    w.EndArray();
    w.EndObject();
}

/** ReadOwnedQuestExecution's five values for `r`, as JSON members. */
void WriteObservation(Writer& w, Body const& b, Request const& r)
{
    w.Key("admission_status");          w.String(b.activity.Observe(r));
    w.Key("retirement_reason");         w.String(b.activity.ObserveRetirementReason(r));
    w.Key("objective_clear_at_ms");     w.Uint64(b.activity.ObserveObjectiveClearAt(r));
    w.Key("objective_complete_at_ms");  w.Uint64(b.activity.ObserveObjectiveCompleteAt(r));
    if (auto trace = b.activity.ObserveAcquisition(r))
    {
        w.Key("acquisition_trace");
        WriteTrace(w, r, *trace);
    }
}

std::string Receipt(Player* p, Body const& b, Request const& r)
{
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("quest_id"); w.Uint64(r.quest);
    Str(w, "request", QuestFamily::RequestText(r));
    Str(w, "commitment_id", r.commitment);
    w.Key("accept_quest"); w.Bool(r.acquire);
    WriteObservation(w, b, r);
    w.Key("quest_status");
    w.String(QuestFamily::QuestStatusName(p->GetQuestRewardStatus(static_cast<std::uint32_t>(r.quest)),
                                          static_cast<std::uint32_t>(p->GetQuestStatus(static_cast<std::uint32_t>(r.quest)))));
    w.EndObject();
    return Done(buf);
}

std::string FocusReceipt(Player* p, Focus const& f, std::uint32_t quest, char const* cause)
{
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("quest_id"); w.Uint(quest);
    Str(w, "commitment_id", f.commitment);
    w.Key("quest_status");
    w.String(QuestFamily::QuestStatusName(p->GetQuestRewardStatus(quest), static_cast<std::uint32_t>(p->GetQuestStatus(quest))));
    if (cause)
    {
        w.Key("focus_clear");
        w.String(cause);
    }
    w.EndObject();
    return Done(buf);
}

// ---------- readers --------------------------------------------------------

/** E.available_quests: hints are not eligibility. A live giver in sight, log space, prerequisites and no reward. */
std::vector<std::uint32_t> AvailableQuests(Player* p, rapidjson::Value const& params)
{
    std::vector<std::uint32_t> out;
    auto it = params.FindMember("quest_hints");
    if (it == params.MemberEnd() || !it->value.IsArray() || it->value.Size() > kMaxHints)
        return out;
    std::list<Creature*> creatures;
    p->GetCreatureListWithOptionsInGrid(creatures, kGiverRange, FindCreatureOptions());
    for (auto const& v : it->value.GetArray())
    {
        if (!v.IsUint64() || !v.GetUint64() || v.GetUint64() > 0xFFFFFFFFull)
            continue;
        std::uint32_t const id = static_cast<std::uint32_t>(v.GetUint64());
        if (p->GetQuestStatus(id) != QUEST_STATUS_NONE || p->GetQuestRewardStatus(id))
            continue;
        Quest const* quest = sObjectMgr->GetQuestTemplate(id);
        if (!quest || !p->CanTakeQuest(quest, false) || !p->CanAddQuest(quest, false))
            continue;
        for (Creature* npc : creatures)
            if (npc && npc->IsAlive() && npc->hasQuest(id) && p->IsWithinLOSInMap(npc))
            {
                out.push_back(id);
                break;
            }
    }
    return out;
}

std::string QuestSnapshotOf(Player* p, Body const* b)
{
    bool const live = b && FocusLive(p, *b);
    return QuestFamily::Snapshot(p->GetMapId(), p->GetInstanceId(), GroupId(p), Adapter::NativeGenerationOf(p), p->IsAlive(),
                                 p->IsInCombat(), live ? b->focus.commitment : std::string(), live ? b->focus.quest : 0);
}

ReaderResult ReadQuestSnapshot(ReaderCall const& call)
{
    Player* p = call.body;
    if (!V2Bot(p))
        return Fail("actor_unavailable");
    rapidjson::Document params = ParseObject(call.params);
    Body const* b = FindBody(p);
    bool const live = b && FocusLive(p, *b);
    ReaderResult r;
    r.snapshot = QuestSnapshotOf(p, b);
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("acquire_quest_ids");
    w.StartArray();
    for (std::uint32_t id : AvailableQuests(p, params))
        w.Uint(id);
    w.EndArray();
    w.Key("owned");
    if (live)
    {
        w.StartObject();
        w.Key("quest_id"); w.Uint(b->focus.quest);
        Str(w, "commitment_id", b->focus.commitment);
        Str(w, "lease_id", b->focus.holder);
        w.EndObject();
    }
    else
        w.Null();
    w.Key("observed_at_ms"); w.Uint64(call.now_ms);
    Str(w, "snapshot", r.snapshot);
    w.EndObject();
    r.json = Done(buf);
    return r;
}

void WriteActor(Writer& w, char const* key, Player* p)
{
    w.Key(key);
    w.StartObject();
    w.Key("guid");       w.Uint64(p->GetGUID().GetCounter());
    w.Key("eligible");   w.Bool(PairEligible(p));
    w.Key("level");      w.Uint(p->GetLevel());
    w.Key("team");       w.Uint(p->GetTeamId() == TEAM_HORDE ? 1u : 0u);
    w.Key("map");        w.Uint(p->GetMapId());
    w.Key("instance");   w.Uint(p->GetInstanceId());
    w.Key("phase");      w.Uint(PhaseIdOf(p));
    w.Key("x");          w.Double(Finite(p->GetPositionX()));
    w.Key("y");          w.Double(Finite(p->GetPositionY()));
    w.Key("z");          w.Double(Finite(p->GetPositionZ()));
    w.EndObject();
}

/** The incomplete, unrewarded quests of a body's log in slot order. */
std::vector<std::uint32_t> OpenQuests(Player* p)
{
    std::vector<std::uint32_t> out;
    for (std::uint16_t slot = 0; slot < MAX_QUEST_LOG_SIZE; ++slot)
    {
        std::uint32_t const id = p->GetQuestSlotQuestId(slot);
        if (id && p->GetQuestStatus(id) == QUEST_STATUS_INCOMPLETE && !p->GetQuestRewardStatus(id) &&
            std::find(out.begin(), out.end(), id) == out.end())
            out.push_back(id);
    }
    return out;
}

/** quest_pairing.inspect(a = body, b = peer): the native facts; the soul, opt-in, catalog and range gates are the sidecar's. */
ReaderResult ReadQuestPair(ReaderCall const& call)
{
    Player* a = call.body;
    if (!V2Bot(a))
        return Fail("actor_unavailable");
    rapidjson::Document params = ParseObject(call.params);
    auto peer = U64(params, "peer", 0xFFFFFFFFull);
    Player* b = peer ? Adapter::Instance().FindPlayer(*peer) : nullptr;
    if (!b || !b->IsInWorld() || b == a)
        return Fail("peer_unavailable");
    std::vector<std::uint32_t> const mine = OpenQuests(a);
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    WriteActor(w, "a", a);
    WriteActor(w, "b", b);
    bool const compatible = a->GetTeamId() == b->GetTeamId() && a->GetMapId() == b->GetMapId() &&
                            a->GetInstanceId() == b->GetInstanceId() && a->InSamePhase(b);
    w.Key("rendezvous_compatible"); w.Bool(compatible);
    w.Key("distance"); w.Double(a->GetMapId() == b->GetMapId() ? Finite(a->GetDistance(b)) : -1.0);
    // The first shared quest wins in the peer's slot order (02_quest_pairing.lua scans b's slots).
    w.Key("shared_quest_ids");
    w.StartArray();
    for (std::uint32_t id : OpenQuests(b))
        if (std::find(mine.begin(), mine.end(), id) != mine.end())
            w.Uint(id);
    w.EndArray();
    // AC_AI_PLAYERBOT_SUMMON_WHEN_GROUP: PlayerbotV2 sets a grouped bot down by its leader (CatchUpToOwner).
    w.Key("summon_on_group"); w.Bool(sConfigMgr->GetBoolDefault("Playerbot.Behavior.CatchUpToOwner", true));
    w.Key("observed_at_ms"); w.Uint64(call.now_ms);
    w.EndObject();
    ReaderResult r;
    r.json = Done(buf);
    return r;
}

/** The objective counters of 12_quest_execution.lua: RequiredNpcOrGo entries (game objects negative), distinct, ≤ 4. */
void WriteCounters(Writer& w, Player* p, Quest const* quest)
{
    w.Key("objective_counts");
    w.StartArray();
    std::uint16_t const slot = p->FindQuestSlot(quest->GetQuestId());
    std::vector<std::int32_t> seen;
    for (QuestObjective const& o : quest->GetObjectives())
    {
        if ((o.Type != QUEST_OBJECTIVE_MONSTER && o.Type != QUEST_OBJECTIVE_GAMEOBJECT) || o.ObjectID <= 0 || seen.size() >= 4)
            continue;
        std::int32_t const entry = o.Type == QUEST_OBJECTIVE_GAMEOBJECT ? -o.ObjectID : o.ObjectID;
        if (std::find(seen.begin(), seen.end(), entry) != seen.end())
            continue;
        seen.push_back(entry);
        w.StartObject();
        w.Key("entry"); w.Int(entry);
        w.Key("count"); w.Int(slot < MAX_QUEST_LOG_SIZE ? std::max<std::int32_t>(0, p->GetQuestSlotObjectiveData(slot, o)) : 0);
        w.EndObject();
    }
    w.EndArray();
}

ReaderResult ReadQuestCounters(ReaderCall const& call)
{
    Player* p = call.body;
    if (!p || !p->IsInWorld())
        return Fail("actor_unavailable");
    rapidjson::Document params = ParseObject(call.params);
    auto questId = U64(params, "quest_id", 0x7FFFFFFFull);
    Group* g = p->GetGroup();
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("character_guid");       w.Uint64(p->GetGUID().GetCounter());
    w.Key("is_playerbot");         w.Bool(V2Bot(p) && !Owned(p));
    w.Key("in_world");             w.Bool(true);
    w.Key("alive");                w.Bool(p->IsAlive());
    w.Key("in_combat");            w.Bool(p->IsInCombat());
    w.Key("team");                 w.Uint(p->GetTeamId() == TEAM_HORDE ? 1u : 0u);
    w.Key("level");                w.Uint(p->GetLevel());
    w.Key("map");                  w.Uint(p->GetMapId());
    w.Key("instance");             w.Uint(p->GetInstanceId());
    w.Key("phase");                w.Uint(PhaseIdOf(p));
    w.Key("x");                    w.Double(Finite(p->GetPositionX()));
    w.Key("y");                    w.Double(Finite(p->GetPositionY()));
    w.Key("z");                    w.Double(Finite(p->GetPositionZ()));
    w.Key("group_id");             w.Uint64(GroupId(p));
    w.Key("group_members");        w.Uint(g ? g->GetMembersCount() : 0u);
    w.Key("group_leader");         w.Uint64(g ? g->GetLeaderGUID().GetCounter() : 0);
    w.Key("pending_group_invite"); w.Bool(p->GetGroupInvite() != nullptr);
    w.Key("in_battleground");      w.Bool(p->InBattleground());
    w.Key("in_bg_queue");          w.Bool(p->InBattlegroundQueue());
    w.Key("using_lfg");            w.Bool(p->isUsingLfg());
    w.Key("in_dungeon");           w.Bool(p->GetMap() && p->GetMap()->IsDungeon());
    if (questId && *questId)
    {
        std::uint32_t const id = static_cast<std::uint32_t>(*questId);
        w.Key("quest_id"); w.Uint(id);
        w.Key("quest_status");
        w.String(QuestFamily::QuestStatusName(p->GetQuestRewardStatus(id), static_cast<std::uint32_t>(p->GetQuestStatus(id))));
        if (Quest const* quest = sObjectMgr->GetQuestTemplate(id))
            WriteCounters(w, p, quest);
    }
    w.Key("observed_at_ms"); w.Uint64(call.now_ms);
    w.EndObject();
    ReaderResult r;
    r.json = Done(buf);
    return r;
}

std::optional<Request> RequestFrom(rapidjson::Value const& params)
{
    std::string const lease = Text(params, "lease_id");
    auto quest = U64(params, "quest_id", 0xFFFFFFFFull);
    auto group = U64(params, "group_id", 0xFFFFFFFFull);
    auto expires = U64(params, "expires_at_ms", 9007199254740991ull);
    auto acquire = Flag(params, "accept_quest");
    if (!quest || !expires || !acquire)
        return std::nullopt;
    return QuestFamily::ActivityRequest(*acquire, lease, *quest, group.value_or(0), *expires);
}

/** ReadOwnedQuestExecution(command): never admits, retires, renews or replays. */
ReaderResult ReadOwnedQuest(ReaderCall const& call)
{
    Player* p = call.body;
    if (!V2Bot(p) || !p->IsInWorld())
        return Fail("actor_unavailable");
    rapidjson::Document params = ParseObject(call.params);
    std::optional<Request> request = RequestFrom(params);
    if (!request)
        return Fail("invalid_request");
    Body const* b = FindBody(p);
    Body const empty{};
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    Str(w, "request", QuestFamily::RequestText(*request));
    WriteObservation(w, b ? *b : empty, *request);
    w.Key("observed_at_ms"); w.Uint64(call.now_ms);
    w.EndObject();
    ReaderResult r;
    r.json = Done(buf);
    return r;
}

// ---------- leases ----------------------------------------------------------

/**
 * quest_activity / quest_acquire / quest_pair_focus. One owned objective: the 3.3.5 NewRpgAction `activity|acquire`
 * admission (ledger) or the trial's `@commitment` focus (no ledger), executed by PlayerbotV2 under the soul quest focus.
 */
class OwnedQuestLease : public SoulHeldLease
{
public:
    explicit OwnedQuestLease(bool acquire, bool pair) : acquire_(acquire), pair_(pair) {}

    ~OwnedQuestLease() override
    {
        // The lease is gone (terminal, cancel, shutdown): its objective goes with its hold.
        if (holdGuid_)
            if (auto it = g_bodies.find(holdGuid_); it != g_bodies.end() && it->second.focus.holder == holdId_)
                ClearFocus(Adapter::Instance().FindPlayer(holdGuid_), it->second);
    }

    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Player* p = call.body;
        if (!V2Bot(p) || Owned(p))
            return Denied("no_bot_ai");
        rapidjson::Document params;
        if (params.Parse(paramsJson.c_str()).HasParseError() || !params.IsObject())
            return Denied("invalid_request");
        auto quest = U64(params, "quest_id", 0xFFFFFFFFull);
        auto group = U64(params, "group_id", 0xFFFFFFFFull);
        commitment_ = pair_ ? Text(params, "commitment_id") : *call.lease_id;
        std::string const mode = pair_ ? Text(params, "mode") : std::string("activity");
        if (!quest || !*quest || !QuestControl::Uuid(commitment_) || (mode != "activity" && mode != "focus"))
            return Denied("invalid_request");
        quest_ = static_cast<std::uint32_t>(*quest);
        Body& b = BodyOf(p);
        if (b.control.Revoked(commitment_))
            return Denied("commitment_revoked");   // includes requests queued before a cancellation
        Quest const* q = sObjectMgr->GetQuestTemplate(quest_);
        if (!q)
            return Denied("quest_unavailable");
        if (SoulHeldByOther(call.guid, *call.lease_id))
            return Denied("soul_lease_held");
        if (mode == "focus")
            return AdmitFocus(call, p, b, group.value_or(0));
        return AdmitActivity(call, p, b, q, group.value_or(0), GuidList(params, "pair_guids", 2));
    }

    StepResult Step(LeaseCall const& call, std::string const& step, std::string const& /*paramsJson*/) override
    {
        StepResult r;
        if (step != "revoke" || !request_)
        {
            r.ok = false;
            r.error = "unknown_step";
            return r;
        }
        // RevokeOwnedQuestExecution: an unowned solo bot only; the exact request is tombstoned even when retired.
        Player* p = call.body;
        Body& b = BodyOf(p);
        if (!V2Bot(p) || Owned(p) || !p->IsInWorld() || request_->group != 0 || p->GetGroup() || !b.activity.Revoke(*request_))
        {
            r.data_json = "{\"revoked\":false}";
            return r;
        }
        if (b.focus.holder == *call.lease_id && b.focus.commitment == request_->commitment && b.focus.quest == request_->quest)
        {
            ClearFocus(p, b);
            // Combat survival remains native. Stop only the revoked outdoor route, never a transport, teleport or fight.
            if (!p->IsInCombat() && !p->IsInFlight() && !p->IsBeingTeleported())
            {
                p->StopMoving();
                p->GetMotionMaster()->Clear();
            }
        }
        r.data_json = "{\"revoked\":true}";
        r.outcome = Terminal("cancelled", "soul_plan_revoked", Receipt(p, b, *request_));
        return r;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& call) override
    {
        Player* p = call.body;
        Body& b = BodyOf(p);
        if (!request_)
            return PollFocus(call, p, b);
        return PollActivity(call, p, b);
    }

    void Cancel(LeaseCall const& call, std::string const& /*reason*/) override
    {
        // The engine's cancel, revoke or expiry: the request stays tombstoned, the objective ends with its hold.
        if (Player* p = call.body)
        {
            Body& b = BodyOf(p);
            if (request_)
                b.activity.Revoke(*request_);
            ClearFocus(p, b, *call.lease_id);
        }
        else if (auto it = g_bodies.find(call.guid); it != g_bodies.end() && it->second.focus.holder == *call.lease_id)
            it->second.focus = Focus{};
        DropHold();
    }

private:
    AdmitResult AdmitFocus(LeaseCall const& call, Player* p, Body& b, std::uint64_t group)
    {
        // `nc +new rpg` + `rpg do quest <quest> @<commitment>`: attribution of an ordinary objective, no ledger.
        if (b.focus.quest && FocusLive(p, b) && b.focus.holder != *call.lease_id)
            return Denied("commitment_held");
        if (std::optional<AdmitResult> denied = TakeHold(call, kQuestHold))
            return *denied;
        Focus f;
        f.quest = quest_;
        f.commitment = commitment_;
        f.holder = *call.lease_id;
        SetFocus(p, b, std::move(f), false);
        (void)group;
        AdmitResult r;
        r.admitted = true;
        r.native_reason = "focus_selected";
        return r;
    }

    AdmitResult AdmitActivity(LeaseCall const& call, Player* p, Body& b, Quest const* q, std::uint64_t group,
                              std::vector<std::uint64_t> pair)
    {
        std::uint64_t const now = Now();
        request_ = QuestFamily::ActivityRequest(acquire_, commitment_, quest_, group, call.expires_at_ms);
        if (!request_)
            return Denied("invalid_request");
        if (p->IsInCombat())
            return Denied("in_combat");
        // Retire only this actor's exact expired lease; never displace a live owner.
        if (b.focus.quest && b.focus.ledger && b.focus.request &&
            b.activity.RetireExpired(now, b.focus.quest, b.focus.request->group, b.focus.commitment))
            ClearFocus(p, b);
        else if (!b.focus.quest && b.activity.RetireAnyExpired(now))
            ClearFocus(p, b);
        if (b.focus.quest && FocusLive(p, b) && (b.focus.commitment != commitment_ || b.focus.quest != quest_))
            return Denied("commitment_held");
        // A new soul-approved lease may finish an unrewarded quest after an earlier attempt expired; acquisition needs a
        // takeable quest. Recheck the live log, not the snapshot.
        QuestStatus const status = p->GetQuestStatus(quest_);
        if (status != QUEST_STATUS_INCOMPLETE && status != QUEST_STATUS_COMPLETE &&
            !(acquire_ && status == QUEST_STATUS_NONE && !p->GetQuestRewardStatus(quest_) && p->CanTakeQuest(q, false) &&
              p->CanAddQuest(q, false)))
            return Denied("quest_unavailable");
        if (!b.activity.Admit(*request_, now, ActivityEligible(p, pair), quest_, GroupId(p), commitment_))
            return Denied("native_ineligible");
        if (std::optional<AdmitResult> denied = TakeHold(call, kQuestHold))
        {
            b.activity.Revoke(*request_);   // the admitted request never ran; it must not be replayed either
            return *denied;
        }
        Focus f;
        f.quest = quest_;
        f.commitment = commitment_;
        f.holder = *call.lease_id;
        f.ledger = true;
        f.request = request_;
        f.pair = std::move(pair);
        SetFocus(p, b, std::move(f), acquire_ && status == QUEST_STATUS_NONE);
        AdmitResult r;
        r.admitted = true;
        r.native_reason = "admitted";
        return r;
    }

    /** Copy PlayerbotV2's focus events (acquisition steps, an objective given up) into the 3.3.5 ledger. */
    void Observe(Player* p, Body& b, std::string const& lease)
    {
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
        Playerbot::BotAI* ai = AiOf(p);
        if (!ai || b.focus.holder != lease || ai->soul_focus_quest() != b.focus.quest)
            return;
        Request const& r = *request_;
        for (Playerbot::SoulLease::FocusStage const& s : ai->soul_quest_focus().take_stages())
        {
            if (s.stage < 1 || s.stage > 7)
                continue;
            bool const giver = s.giver != 0 && s.giver <= 0xFFFFFFFFull && s.entry != 0;
            bool const recorded = b.activity.RecordAcquisition(s.at_ms, quest_, r.group, commitment_,
                static_cast<AcquisitionStage>(s.stage), giver ? static_cast<std::uint32_t>(s.giver) : 0, giver ? s.entry : 0,
                giver ? s.distance_milli : -1);
            if (recorded && static_cast<AcquisitionStage>(s.stage) == AcquisitionStage::Accepted)
                b.activity.Accepted();
        }
        Playerbot::SoulLease::FocusCleared const cleared = ai->soul_quest_focus().cleared();
        if (cleared.cause != Playerbot::SoulLease::kFocusNone)
        {
            bool const rewardStage = p->GetQuestStatus(quest_) == QUEST_STATUS_COMPLETE;
            if (auto cause = QuestFamily::ClearCause(static_cast<QuestFamily::FocusClear>(cleared.cause), rewardStage))
                b.activity.RecordObjectiveClear(cleared.at_ms, quest_, r.group, commitment_, *cause);
            ClearFocus(p, b);
        }
#else
        (void)p;
        (void)b;
        (void)lease;
#endif
    }

    std::optional<LeaseOutcome> PollActivity(LeaseCall const& call, Player* p, Body& b)
    {
        Request const& r = *request_;
        std::uint64_t const now = Now();
        Observe(p, b, *call.lease_id);
        if (p->GetQuestRewardStatus(quest_))
        {
            std::string receipt = Receipt(p, b, r);
            b.activity.Complete(r);
            ClearFocus(p, b, *call.lease_id);
            return Terminal("completed", "quest_rewarded", std::move(receipt));
        }
        bool const owned = b.focus.holder == *call.lease_id && FocusLive(p, b);
        QuestStatus const status = p->GetQuestStatus(quest_);
        if (owned && status == QUEST_STATUS_NONE && !b.activity.AllowsAcceptance())
        {
            // The quest left the log (abandoned, failed): NewRpgDoQuestAction's default branch.
            b.activity.RecordObjectiveClear(now, quest_, r.group, commitment_, QuestActivity::ObjectiveClearCause::QuestStatusEnded);
            ClearFocus(p, b);
        }
        bool const live = b.focus.holder == *call.lease_id && FocusLive(p, b);
        bool const eligible = live &&
            (status == QUEST_STATUS_INCOMPLETE || status == QUEST_STATUS_COMPLETE ||
             (status == QUEST_STATUS_NONE && b.activity.AllowsAcceptance())) &&
            !b.control.Revoked(commitment_) && ActivityEligible(p, b.focus.pair);
        if (b.activity.Active(now, eligible, live ? quest_ : 0, GroupId(p), live ? commitment_ : std::string()))
            return std::nullopt;
        // Retired (the objective was given up, the body changed, or the deadline passed): one terminal with the frozen
        // first reason. Before the deadline it is a native retirement, at it the deadline.
        ClearFocus(p, b, *call.lease_id);
        bool const deadline = now >= call.expires_at_ms;
        return Terminal(deadline ? "expired" : "failed", b.activity.ObserveRetirementReason(r), Receipt(p, b, r));
    }

    std::optional<LeaseOutcome> PollFocus(LeaseCall const& call, Player* p, Body& b)
    {
        Focus const mine = b.focus.holder == *call.lease_id ? b.focus : Focus{};
        if (!mine.quest)
        {
            // Cleared by a cancellation (Ledger::Cancel clear) or replaced.
            Focus gone;
            gone.commitment = commitment_;
            return Terminal("cancelled", "quest_cancellation", FocusReceipt(p, gone, quest_, nullptr));
        }
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
        if (Playerbot::BotAI* ai = AiOf(p))
        {
            Playerbot::SoulLease::FocusCleared const cleared = ai->soul_quest_focus().cleared();
            if (cleared.cause != Playerbot::SoulLease::kFocusNone)
            {
                bool const rewardStage = p->GetQuestStatus(quest_) == QUEST_STATUS_COMPLETE;
                auto cause = QuestFamily::ClearCause(static_cast<QuestFamily::FocusClear>(cleared.cause), rewardStage);
                char const* name = cause ? QuestActivity::ObjectiveClearReason(*cause) : "objective_cleared";
                ClearFocus(p, b);
                return Terminal("failed", name, FocusReceipt(p, mine, quest_, name));
            }
        }
#endif
        if (p->GetQuestRewardStatus(quest_))
        {
            ClearFocus(p, b);
            return Terminal("completed", "quest_rewarded", FocusReceipt(p, mine, quest_, nullptr));
        }
        if (p->GetQuestStatus(quest_) == QUEST_STATUS_NONE)
        {
            ClearFocus(p, b);
            return Terminal("failed", "quest_status_ended", FocusReceipt(p, mine, quest_, "quest_status_ended"));
        }
        if (call.now_ms >= call.expires_at_ms)
        {
            ClearFocus(p, b);
            return Terminal("expired", "lease_expired", FocusReceipt(p, mine, quest_, nullptr));
        }
        return std::nullopt;
    }

    bool                   acquire_ = false;
    bool                   pair_ = false;
    std::uint32_t          quest_ = 0;
    std::string            commitment_;
    std::optional<Request> request_;
};

/** quest_cancel: `rpg do quest cancel ...` (AiMmoQuestControl::Ledger::Cancel); the receipt is the native result. */
class QuestCancelLease : public NativeLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Player* p = call.body;
        if (!V2Bot(p))
            return Denied("no_bot_ai");
        rapidjson::Document d;
        if (d.Parse(paramsJson.c_str()).HasParseError() || !d.IsObject())
            return Denied("invalid_intent");
        constexpr std::uint64_t safe = 9007199254740991ull, u32 = 0xFFFFFFFFull;
        auto version = U64(d, "expected_version", safe), soul = U64(d, "soul_id", u32), guid = U64(d, "character_guid", u32),
             generation = U64(d, "generation", safe), quest = U64(d, "quest_id", u32), group = U64(d, "group_id", u32),
             issued = U64(d, "issued_ms", safe), expires = U64(d, "expires_ms", safe);
        if (!version || !soul || !guid || !generation || !quest || !group || !issued || !expires)
            return Denied("invalid_intent");
        std::optional<QuestControl::Intent> intent = QuestFamily::CancelIntent(Text(d, "cancellation_id"),
            Text(d, "commitment_id"), Text(d, "boot_id"), *version, *soul, *guid, *generation, *quest, *group, *issued, *expires);
        if (!intent)
            return Denied("invalid_intent");
        Group* g = p->GetGroup();
        bool protectedActor = !p->IsInWorld() || !p->IsAlive() || p->IsInCombat() || p->InBattleground() ||
            p->IsBeingTeleported() || Owned(p) || !g || g->isRaidGroup() || g->isLFGGroup() || g->isBGGroup() || g->isBFGroup();
        if (g)
        {
            std::uint32_t members = 0;
            for (GroupReference const& ref : g->GetMembers())
            {
                Player* member = ref.GetSource();
                if (!member || !member->IsInWorld() || !V2Bot(member) || Owned(member))
                    protectedActor = true;
                ++members;
            }
            if (members != g->GetMembersCount())
                protectedActor = true;
        }
        Body& b = BodyOf(p);
        bool const live = FocusLive(p, b);
        b.control.Cancel(*intent, Now(), protectedActor, p->GetGUID().GetCounter(), GroupId(p), live ? b.focus.quest : 0,
            live ? b.focus.commitment : std::string(), [&] { ClearFocus(p, b); });
        QuestControl::Receipt const& receipt = *b.control.latest;
        rapidjson::StringBuffer buf;
        Writer w(buf);
        w.StartObject();
        Str(w, "result", receipt.result);
        w.Key("tagged_focus_revoked"); w.Bool(receipt.revoked);
        w.Key("observed_ms"); w.Uint64(receipt.observed);
        Str(w, "snapshot", b.control.Snapshot(FocusLive(p, b) ? b.focus.quest : 0));
        w.EndObject();
        AdmitResult r;
        r.admitted = true;
        r.native_reason = receipt.result;
        r.immediate = true;
        r.outcome = LeaseOutcome{ receipt.revoked ? "completed" : "failed", true, receipt.result, Done(buf) };
        return r;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const&) override { return std::nullopt; }
    void Cancel(LeaseCall const&, std::string const&) override {}
};

// ---------- native time (F5 contributors) --------------------------------------

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
/** AiMmoOwnedQuestTarget::Needed on Forever objectives: an unfinished kill, or the source of an unfinished drop. */
bool NeededTarget(Player* p, Quest const* quest, Creature const* target)
{
    std::uint16_t const slot = p->FindQuestSlot(quest->GetQuestId());
    if (slot >= MAX_QUEST_LOG_SIZE)
        return false;
    std::shared_ptr<Playerbot::BotSnapshot const> snap;
    for (QuestObjective const& o : quest->GetObjectives())
    {
        if (p->GetQuestSlotObjectiveData(slot, o) >= o.Amount)
            continue;
        if (o.Type == QUEST_OBJECTIVE_MONSTER && o.ObjectID > 0 && std::uint32_t(o.ObjectID) == target->GetEntry())
            return true;
        if (o.Type == QUEST_OBJECTIVE_ITEM)
        {
            if (!snap)
                snap = Playerbot::Services::Snapshots().latest(p->GetGUID().GetCounter());
            if (snap)
                for (Playerbot::ActionableObjective const& a : snap->quest_log.actionable_objectives)
                    if (a.quest_id == quest->GetQuestId() && a.type == QUEST_OBJECTIVE_ITEM && a.source_guid.IsCreature() &&
                        a.source_guid.GetEntry() == target->GetEntry())
                        return true;
        }
    }
    return false;
}

/** The owned, admitted solo lease the sample may attribute to (ObserveCurrent with group 0). */
std::optional<Request> CurrentSolo(Player* p, NativeTime::Sample const& s, Body const*& out)
{
    Body const* b = FindBody(p);
    if (!b || !b->focus.ledger || !b->focus.request || !FocusLive(p, *b) || b->control.Revoked(b->focus.commitment))
        return std::nullopt;
    out = b;
    return b->activity.ObserveCurrent(s.wall, b->focus.quest, 0, b->focus.commitment);
}

/** AiMmoNativeTime::CaptureQuestCombat: melee on a needed target of the owned quest. */
void CaptureQuestCombat(Player* p, NativeTime::Sample& s)
{
    if (!s.eligible || !s.lease.empty() || !p || p->GetGroup() || p->InBattleground() || p->duel || p->isMoving())
        return;
    Body const* b = nullptr;
    std::optional<Request> request = CurrentSolo(p, s, b);
    if (!request || p->GetQuestStatus(b->focus.quest) != QUEST_STATUS_INCOMPLETE ||
        !b->activity.ObserveAdmittedSteady(s.wall, b->focus.quest, 0, b->focus.commitment))
        return;
    Unit* victim = p->GetVictim();
    Creature* target = victim ? victim->ToCreature() : nullptr;
    if (!target || !target->IsInWorld() || !target->IsAlive() || !p->IsValidAttackTarget(target) ||
        p->GetMap() != target->GetMap() || !p->InSamePhase(target) || !p->IsWithinLOSInMap(target))
        return;
    Quest const* quest = sObjectMgr->GetQuestTemplate(b->focus.quest);
    if (!quest || !NeededTarget(p, quest, target))
        return;
    // A quest cast needs the spell completion identity (3.3.5 AiMmoSpellCompletion); casts earn no time here.
    if (p->GetCurrentSpell(CURRENT_GENERIC_SPELL) || p->IsNonMeleeSpellCast(false) ||
        !p->HasUnitState(UNIT_STATE_MELEE_ATTACKING) || !p->IsWithinMeleeRange(target))
        return;
    s.melee = true;
    s.lease = request->commitment;
    s.adapter = "quest";
    s.target = request->quest;
    s.expires = request->expires;
    s.enemy = Coordination::GuidToken(target);
}

/** AiMmoNativeTime::Capture's solo quest walk: moving toward the owned objective's destination. */
void CaptureQuestWalk(Player* p, NativeTime::Sample& s)
{
    if (!s.lease.empty() || p->IsNonMeleeSpellCast(false) || !p->movespline || p->movespline->Finalized())
        return;
    Body const* b = nullptr;
    std::optional<Request> request = CurrentSolo(p, s, b);
    if (!request)
        return;
    auto snap = Playerbot::Services::Snapshots().latest(p->GetGUID().GetCounter());
    if (!snap || snap->quest_log.current_quest_id != b->focus.quest)
        return;
    auto const& poi = snap->quest_log.current_objective_poi;
    if (!poi.valid || poi.map_id != s.map)
        return;
    s.lease = request->commitment;
    s.adapter = "quest";
    s.target = request->quest;
    s.expires = request->expires;
    s.dx = poi.x;
    s.dy = poi.y;
    s.dz = poi.z;
}
#endif

// ---------- group membership actions (the trials' native GroupInvite / RemoveFromGroup) ----------------------

std::optional<std::uint64_t> ActionGuid(rapidjson::Document const& a, char const* key)
{
    return U64(a, key, 0xFFFFFFFFull);
}

/** group.invite {leader, member}: Player:GroupInvite through PlayerbotV2's HandlePartyInviteOpcode mirror. */
Adapter::ActionOutcome GroupInvite(std::string const& json)
{
    Adapter::ActionOutcome out;
    rapidjson::Document a;
    a.Parse(json.c_str());
    if (a.HasParseError() || !a.IsObject())
    {
        out.error = "invalid_action";
        return out;
    }
    auto leaderGuid = ActionGuid(a, "leader"), memberGuid = ActionGuid(a, "member");
    Player* leader = leaderGuid ? Adapter::Instance().FindPlayer(*leaderGuid) : nullptr;
    Player* member = memberGuid ? Adapter::Instance().FindPlayer(*memberGuid) : nullptr;
    if (!leader || !member || leader == member || !leader->IsInWorld() || !member->IsInWorld())
    {
        out.error = "target_unavailable";
        return out;
    }
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    Playerbot::Result const r = Playerbot::API(leader).invite_to_group(member->GetGUID());
    out.data_json = "{\"result\":" + std::to_string(static_cast<int>(r)) + "}";
    if (r != Playerbot::Result::Ok)
        out.error = "invite_rejected";
#else
    out.error = "invite_rejected";
#endif
    return out;
}

/** group.remove {player}: Player:RemoveFromGroup through the normal leave handler. */
Adapter::ActionOutcome GroupRemove(std::string const& json)
{
    Adapter::ActionOutcome out;
    rapidjson::Document a;
    a.Parse(json.c_str());
    auto guid = !a.HasParseError() && a.IsObject() ? ActionGuid(a, "player") : std::nullopt;
    Player* p = guid ? Adapter::Instance().FindPlayer(*guid) : nullptr;
    if (!p || !p->IsInWorld())
    {
        out.error = "target_unavailable";
        return out;
    }
    if (!p->GetGroup())
    {
        out.error = "not_grouped";
        return out;
    }
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (V2Bot(p))
    {
        if (Playerbot::API(p).leave_group() != Playerbot::Result::Ok)
            out.error = "leave_rejected";
        return out;
    }
#endif
    p->RemoveFromGroup();
    return out;
}

} // namespace

std::optional<OwnedQuestReward> OwnedQuestRewarded(Player* player, std::uint32_t questId)
{
    if (!player)
        return std::nullopt;
    Body* b = FindBody(player);
    if (!b || !b->focus.ledger || !b->focus.request || b->focus.quest != questId)
        return std::nullopt;
    Request const& r = *b->focus.request;
    // Evidence only, at the native reward: the first observation is immutable and grants nothing.
    b->activity.RecordObjectiveComplete(Now(), questId, r.group, r.commitment, true);
    if (std::string(b->activity.Observe(r)) != "admitted")
        return std::nullopt;
    return OwnedQuestReward{ r.commitment, b->activity.ObserveObjectiveCompleteAt(r) };
}

void RegisterQuestFamily(Adapter& adapter)
{
    SoulProtocol& p = adapter.Protocol();
    p.RegisterReader("quest_snapshot", &ReadQuestSnapshot);
    p.RegisterReader("quest_pair", &ReadQuestPair);
    p.RegisterReader("quest_counters", &ReadQuestCounters);
    p.RegisterReader("owned_quest", &ReadOwnedQuest);
    adapter.RegisterAction("group.invite", &GroupInvite);
    adapter.RegisterAction("group.remove", &GroupRemove);
    auto owned = [&p](char const* name, bool acquire, bool pair) {
        LeaseAdapterSpec spec;
        spec.steps = { { "revoke", {} } };
        spec.make = [acquire, pair] { return std::make_unique<OwnedQuestLease>(acquire, pair); };
        p.RegisterLeaseAdapter(name, std::move(spec));
    };
    owned("quest_activity", false, false);
    owned("quest_acquire", true, false);
    owned("quest_pair_focus", false, true);
    {
        LeaseAdapterSpec spec;
        spec.make = [] { return std::make_unique<QuestCancelLease>(); };
        p.RegisterLeaseAdapter("quest_cancel", std::move(spec));
    }
    // The objective snapshot's ownership group (mod-playerbots-quest-ownership.patch): the owned objective's commitment.
    Snapshots::AddObjectiveFields([](Player* bot, std::string& line) {
        Body const* b = bot ? FindBody(bot) : nullptr;
        std::string id = "none";
        auto at = line.find(" quest_id=");
        std::uint32_t const quest = at == std::string::npos ? 0 : static_cast<std::uint32_t>(std::strtoul(line.c_str() + at + 10, nullptr, 10));
        if (b && quest && FocusLive(bot, *b) && b->focus.quest == quest && !b->focus.commitment.empty())
            id = b->focus.commitment;
        line += " commitment_id=" + id;
    });
    // The quest cancellation export (mod-playerbots-quest-cancellation.patch questcancellation).
    Snapshots::SetQuestCancellationSource([](Player* bot) -> std::optional<std::string> {
        Body const* b = bot ? FindBody(bot) : nullptr;
        if (!b || !b->control.latest)
            return std::nullopt;
        return b->control.Snapshot(FocusLive(bot, *b) ? b->focus.quest : 0) + " captured_ms=" + std::to_string(getMSTime());
    });
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    NativeTime::RegisterContributor(NativeTime::Stage::QuestCombat, &CaptureQuestCombat);
    NativeTime::RegisterContributor(NativeTime::Stage::SoloNavigation, &CaptureQuestWalk);
#endif
}

} // namespace AiSoul
