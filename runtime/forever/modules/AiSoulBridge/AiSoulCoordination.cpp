// SPDX-License-Identifier: GPL-2.0-or-later
// See AiSoulCoordination.h. Ported from runtime/native/AiMmoCoordination*.h and
// the reflexes of lua/scripts/06_playerbot_coordination.lua.

#include "AiSoulCoordination.h"
#include "AiSoulAdapter.h"
#include "AiSoulBridge.h"
#include "AiSoulCoordinationCore.h"
#include "AiSoulHttpClient.h"
#include "AiSoulNativeTime.h"

#include "Chat.h"
#include "ChatPackets.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "GameTime.h"
#include "Group.h"
#include "Log.h"
#include "Map.h"
#include "MotionMaster.h"
#include "MoveSpline.h"
#include "MovementGenerators/FollowMovementGenerator.h"
#include "ObjectAccessor.h"
#include "Player.h"
#include "SharedDefines.h"
#include "Spell.h"
#include "SpellInfo.h"
#include "Unit.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Bot/Battleground/BgTeamCoordinator.h"
#include "Bot/BotAI.h"
#include "Bot/BotCommandParser.h"
#include "Bot/BotRegistry.h"
#include "Bot/BotSnapshot.h"
#include "Services.h"
#include "Threading/SnapshotPublisher.h"
#endif

#include <rapidjson/document.h>
#include <rapidjson/stringbuffer.h>
#include <rapidjson/writer.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <map>
#include <mutex>
#include <optional>
#include <sstream>
#include <unordered_set>

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
namespace Playerbot
{
// Defined by runtime/forever/patches/0004-playerbot-v2-soul-coordination-time.patch.
void AiMmoSetGroupChatObserver(void (*observer)(Player* bot, Group* group, uint32 chat_type, std::string const& text));
}
#endif

namespace AiSoul::Coordination
{

namespace
{

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
/** A bot's own PlayerbotV2 party/raid line reaches the group-chat event like a player's. */
void OnBotGroupChat(Player* bot, Group* group, uint32 chatType, std::string const& text)
{
    Adapter::Instance().OnPartyChat(bot, text, group, chatType);
}
#endif

using Writer = rapidjson::Writer<rapidjson::StringBuffer>;

constexpr std::uint64_t kPollMs = 500;
constexpr int kCompletionPolls = 12;   // POLLS in 06_playerbot_coordination.lua
constexpr int kWitnessPolls = 94;      // watch_native_action
constexpr std::uint32_t kArathiBasin = 529;
constexpr std::uint32_t kSoulBgOrderMs = 60000;
constexpr std::size_t kMaxPolls = 512;

// ---------- small helpers ----------------------------------------------------

std::uint64_t Now() { return Adapter::EpochMs(); }

std::string Finish(rapidjson::StringBuffer const& buf) { return std::string(buf.GetString(), buf.GetSize()); }

std::string StringField(rapidjson::Value const& v, char const* key)
{
    auto it = v.FindMember(key);
    return (it != v.MemberEnd() && it->value.IsString()) ? std::string(it->value.GetString()) : std::string{};
}

std::uint64_t UintField(rapidjson::Value const& v, char const* key)
{
    auto it = v.FindMember(key);
    if (it == v.MemberEnd())
        return 0;
    if (it->value.IsUint64())
        return it->value.GetUint64();
    if (it->value.IsDouble() && it->value.GetDouble() > 0 && it->value.GetDouble() <= 9007199254740991.0 &&
        std::floor(it->value.GetDouble()) == it->value.GetDouble())
        return static_cast<std::uint64_t>(it->value.GetDouble());
    return 0;
}

bool BoolField(rapidjson::Value const& v, char const* key)
{
    auto it = v.FindMember(key);
    return it != v.MemberEnd() && it->value.IsBool() && it->value.GetBool();
}

void Str(Writer& w, char const* key, std::string const& value)
{
    w.Key(key);
    w.String(value.c_str(), static_cast<rapidjson::SizeType>(value.size()));
}

double Finite(float v) { return std::isfinite(v) ? static_cast<double>(v) : 0.0; }

std::uint64_t Token(ObjectGuid const& g)
{
    if (g.IsEmpty())
        return 0;
    // Fold the 128-bit guid (high word: type/realm/map/entry, low word:
    // server/counter) into one 64-bit identity, never 0.
    std::uint64_t const t = g.GetRawValue(0) ^ (g.GetRawValue(1) * 0x9E3779B97F4A7C15ULL);
    return t ? t : 1;
}

/** 3.3.5 phase masks overlap iff bodies share a phase; Forever: lowest phase id, odd so it is never 0. */
std::uint32_t PhaseToken(WorldObject const* o)
{
    auto const& phases = o->GetPhaseShift().GetPhases();
    std::uint32_t const id = phases.empty() ? 0u : static_cast<std::uint32_t>(phases.begin()->Id);
    return (id << 1) | 1u;
}

bool IsBotSession(Player const* p) { return p && p->GetSession() && p->GetSession()->IsBot(); }

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
Playerbot::BotAI* BotAiOf(Player const* p)
{
    if (!IsBotSession(p) || !Playerbot::Services::Initialized())
        return nullptr;
    return Playerbot::Services::Registry().ai(p->GetGUID().GetCounter());
}
#endif

/** soulChatAuthority.Generation(): the body epoch. Bots: BotAI instance serial; humans: login epoch. */
std::uint64_t BodyEpoch(Player const* p)
{
    if (!p)
        return 0;
    if (IsBotSession(p))
        return Adapter::NativeGenerationOf(p);
    return Adapter::Instance().GenerationOf(p->GetGUID().GetCounter());
}

bool Selected(Player const* p) { return p && Adapter::Instance().InCohort(p->GetGUID().GetCounter()); }

/** "tank" | "healer" | "damage": PlayerbotV2's own role (owner-set or read from spec). */
char const* RoleName(Player* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    switch (Playerbot::BotCommandParser::BotRole(p))
    {
        case Playerbot::Role::Tank:   return "tank";
        case Playerbot::Role::Healer: return "healer";
        default:                      return "damage";
    }
#else
    (void)p;
    return "damage";
#endif
}

std::uint64_t SelectionOf(Player const* p)
{
    ObjectGuid const t = p->GetTarget();
    return t.IsEmpty() ? 0 : t.GetCounter();
}

// ---------- Capture (AiMmoCoordinationNative::Capture) -----------------------

std::string ScopeString(CoordinationBinding::Request const& r, Player const* bot, Player const* peer)
{
    std::ostringstream s;
    s << r.boot << ':' << r.body << ':' << r.generation << ':' << r.peer << ':' << r.peerGeneration << ':'
      << bot->GetMapId() << ':' << bot->GetInstanceId() << ':' << PhaseToken(bot) << ':' << PhaseToken(peer) << ':'
      << Token(bot->GetGroup()->GetGUID()) << ':' << r.target << ':' << r.command;
    return s.str();
}

bool PairScope(Player* bot, Player* peer)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return bot && peer && bot != peer && BotAiOf(bot) && Selected(bot) &&
        bot->IsInWorld() && peer->IsInWorld() && IsBotSession(bot) && peer->GetSession() &&
        !bot->IsBeingTeleported() && !peer->IsBeingTeleported() && !bot->IsInFlight() && !peer->IsInFlight() &&
        !bot->GetTransport() && !peer->GetTransport() && !bot->GetTradeData() && !peer->GetTradeData() &&
        bot->GetGroup() && bot->GetGroup() == peer->GetGroup() && bot->GetGroup()->GetLeaderGUID() == peer->GetGUID() &&
        bot->GetTeamId() == peer->GetTeamId() && bot->GetMapId() == peer->GetMapId() &&
        bot->GetInstanceId() == peer->GetInstanceId() && bot->InSamePhase(peer);
#else
    (void)bot; (void)peer;
    return false;
#endif
}

std::optional<CoordinationBinding::Request> Capture(Player* bot, Player* peer, std::string const& command)
{
    if (!CoordinationBinding::Supported(command) || !PairScope(bot, peer) || !bot->IsAlive() || !peer->IsAlive())
        return std::nullopt;
    CoordinationBinding::Request r;
    r.boot = Adapter::Instance().BootId();
    if (!ValidId(r.boot))
        return std::nullopt;
    r.body = static_cast<std::uint32_t>(bot->GetGUID().GetCounter());
    r.peer = static_cast<std::uint32_t>(peer->GetGUID().GetCounter());
    r.generation = BodyEpoch(bot);
    r.peerGeneration = BodyEpoch(peer);
    r.command = command;
    r.observed = Now();
    r.target = command == "do follow" ? Token(peer->GetGUID()) : Token(peer->GetTarget());
    if (!r.target || !r.generation || !r.peerGeneration)
        return std::nullopt;
    if (command == "do attack my target")
    {
        Unit* target = ObjectAccessor::GetUnit(*bot, peer->GetTarget());
        if (!target || !target->IsInWorld() || !target->IsAlive() || !bot->IsValidAttackTarget(target) ||
            target->GetMapId() != bot->GetMapId() || target->GetInstanceId() != bot->GetInstanceId() ||
            !target->InSamePhase(bot))
            return std::nullopt;
    }
    r.snapshot = ScopeString(r, bot, peer);
    return r;
}

/** AiMmoCoordinationAttack::ActorScope: the original pair, epochs and scope still hold. */
bool ActorScope(Player* bot, Player* peer, CoordinationBinding::Request const& r)
{
    if (!bot || !peer || Adapter::Instance().BootId() != r.boot || bot->GetGUID().GetCounter() != r.body ||
        peer->GetGUID().GetCounter() != r.peer || BodyEpoch(bot) != r.generation || BodyEpoch(peer) != r.peerGeneration ||
        bot->IsDuringRemoveFromWorld() || peer->IsDuringRemoveFromWorld() || !PairScope(bot, peer) ||
        bot->GetSession()->isLogingOut() || peer->GetSession()->isLogingOut())
        return false;
    return ScopeString(r, bot, peer) == r.snapshot;
}

bool DamageScope(Player* bot, Player* peer, Unit* target, CoordinationBinding::Request const& r, bool terminal)
{
    if (!ActorScope(bot, peer, r) || !bot->IsAlive() || !peer->IsAlive() || !target || !target->IsInWorld() ||
        Token(target->GetGUID()) != r.target || target->GetMapId() != bot->GetMapId() ||
        target->GetInstanceId() != bot->GetInstanceId() || !target->InSamePhase(bot))
        return false;
    // A lethal hit can clear selection/victim before Kill returns; the pre-impact
    // token already bound the original target.
    if (terminal && !target->IsAlive() && target->GetHealth() == 0)
        return true;
    return target->IsAlive() && bot->IsValidAttackTarget(target) && bot->GetVictim() == target &&
        Token(peer->GetTarget()) == r.target;
}

Player* GroupLeader(Player* bot)
{
    return bot && bot->GetGroup() ? ObjectAccessor::FindConnectedPlayer(bot->GetGroup()->GetLeaderGUID()) : nullptr;
}

// ---------- follow sampling (AiMmoCoordinationFollowLua.h) -------------------

CoordinationFollow::Sample SampleBody(Player* bot, Player* peer, CoordinationBinding::Request const& r)
{
    CoordinationFollow::Sample s;
    s.wall = Now();
    s.steady = NativeTime::SteadyMs();
    auto current = Capture(bot, peer, "do follow");
    s.scope = current && current->snapshot == r.snapshot;
    if (!s.scope)
        return s;
    s.x = bot->GetPositionX(); s.y = bot->GetPositionY(); s.z = bot->GetPositionZ();
    s.px = peer->GetPositionX(); s.py = peer->GetPositionY(); s.pz = peer->GetPositionZ();
    MovementGenerator const* generator = bot->GetMotionMaster()->GetCurrentMovementGenerator();
    Unit const* target = generator && generator->GetMovementGeneratorType() == FOLLOW_MOTION_TYPE
        ? static_cast<FollowMovementGenerator const*>(generator)->GetTarget() : nullptr;
    s.following = target && target->GetGUID() == peer->GetGUID();
    if (bot->movespline)
    {
        s.motion = bot->movespline->GetId();
        s.progress = static_cast<std::uint32_t>(std::max<int32>(0, bot->movespline->timePassed()));
        s.finalized = bot->movespline->Finalized();
    }
    return s;
}

// ---------- native dispatch --------------------------------------------------

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
/** The PlayerbotV2 owner order for a 3.3.5 relative command, dispatched as `sender`. */
bool DispatchOrder(Player* sender, Player* bot, std::string const& command)
{
    char const* order = command == "do follow" ? "follow"
        : command == "do stay" ? "stay"
        : command == "do flee" ? "flee"
        : command == "do attack my target" ? "attack"
        : command == "do pull my target" ? "pull"
        : nullptr;
    if (!order || !sender)
        return false;
    // PlayerbotV2 healers keep healing on Attack and take no engage order;
    // mod-playerbots' Attack() would have engaged, so report no native attack.
    if (command == "do attack my target" && Playerbot::BotCommandParser::BotRole(bot) == Playerbot::Role::Healer)
        return false;
    // "my target" is the speaker's selection. PlayerbotV2's attack/pull fall back
    // to the group's current fight when nothing is selected; mod-playerbots fails.
    if ((command == "do attack my target" || command == "do pull my target") && !sender->GetSelectedUnit())
        return false;
    return Playerbot::BotCommandParser::DispatchSingle(sender, bot, order, "soul");
}

Playerbot::BgState const* BgOf(Player* bot, std::shared_ptr<Playerbot::BotSnapshot const>& hold)
{
    hold = Playerbot::Services::Snapshots().latest(bot->GetGUID().GetCounter());
    return hold ? &hold->bg : nullptr;
}

struct SoulBgOrder
{
    std::uint64_t bot = 0;
    std::uint8_t  kind = 0;
    ObjectGuid    focus;
    float x = 0, y = 0, z = 0;
    std::uint32_t until = 0;
};
std::map<std::uint64_t, SoulBgOrder> g_bgOrders;

bool SetBgOrder(Player* bot, std::uint8_t kind, ObjectGuid focus, float x, float y, float z)
{
    Playerbot::BgState::BgOrder order;
    order.kind = kind;
    order.focus = focus;
    order.x = x; order.y = y; order.z = z;
    std::uint64_t const id = bot->GetGUID().GetCounter();
    Playerbot::Services::BgCoordinator().SetSoulOrder(id, order);
    g_bgOrders[id] = SoulBgOrder{ id, kind, focus, x, y, z, GameTime::GetGameTimeMS() + kSoulBgOrderMs };
    return true;
}

void ClearBgOrder(std::uint64_t id)
{
    if (g_bgOrders.erase(id))
        Playerbot::Services::BgCoordinator().ClearSoulOrder(id);
}

bool ParseGo(std::string const& command, float& x, float& y, float& z)
{
    if (command.rfind("go ", 0) != 0)
        return false;
    return std::sscanf(command.c_str() + 3, "%f;%f;%f", &x, &y, &z) == 3;
}
#endif

bool KnownCommand(std::string const& c)
{
    static char const* const known[] = {
        "do attack enemy flag carrier", "do bg protect fc", "do bg tactics", "do attack my target",
        "do pull my target", "do follow", "do stay", "do flee",
        "go 857.674;1146.16;11.529", "go 1144.9;850.049;-110.522", "go 978.269;1043.84;-44.4588",
        "go 1167.98;1202.9;-56.4743", "go 803.826;874.909;-55.2547",
    };
    for (char const* k : known)
        if (c == k)
            return true;
    return false;
}

/** The self-command path (3.3.5: bot:Whisper(command, 0, bot)). */
bool ExecuteUnbound(Player* bot, Player* speaker, std::string const& command)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    std::uint64_t const id = bot->GetGUID().GetCounter();
    if (command == "do bg tactics")
    {
        Playerbot::BotAI* ai = BotAiOf(bot);
        if (!ai || !bot->InBattleground())
            return false;
        ClearBgOrder(id);
        ai->set_bg_run_mode(Playerbot::BotAI::BgRunMode::Active);
        return true;
    }
    if (command == "do attack enemy flag carrier" || command == "do bg protect fc")
    {
        std::shared_ptr<Playerbot::BotSnapshot const> hold;
        Playerbot::BgState const* bg = bot->InBattleground() ? BgOf(bot, hold) : nullptr;
        bool const hunt = command == "do attack enemy flag carrier";
        ObjectGuid const carrier = bg ? (hunt ? bg->enemy_flag_carrier : bg->friendly_flag_carrier) : ObjectGuid::Empty;
        Unit* unit = carrier.IsEmpty() ? nullptr : ObjectAccessor::GetUnit(*bot, carrier);
        if (!unit || !unit->IsAlive() || unit->GetMapId() != bot->GetMapId() || unit->GetInstanceId() != bot->GetInstanceId() ||
            (hunt && !bot->IsValidAttackTarget(unit)) || (!hunt && unit == bot))
            return false;
        return SetBgOrder(bot, hunt ? Playerbot::BgState::BgOrder::HuntEFC : Playerbot::BgState::BgOrder::EscortFC, carrier,
                          unit->GetPositionX(), unit->GetPositionY(), unit->GetPositionZ());
    }
    float x = 0, y = 0, z = 0;
    if (ParseGo(command, x, y, z))
    {
        if (bot->GetMapId() != kArathiBasin || !bot->InBattleground())
            return false;
        return SetBgOrder(bot, Playerbot::BgState::BgOrder::Regroup, ObjectGuid::Empty, x, y, z);
    }
    return DispatchOrder(speaker, bot, command);
#else
    (void)bot; (void)speaker; (void)command;
    return false;
#endif
}

/** IssueSoulCoordinationCommand (AiMmoCoordinationLua.h) on Forever. */
bool IssueBound(Player* bot, Player* peer, std::string const& command, std::string const& id, std::string const& snapshot,
                std::uint64_t observed, std::uint64_t expires)
{
    auto r = Capture(bot, peer, command);
    if (!r || r->snapshot != snapshot)
        return false;
    r->decision = id;
    r->observed = observed;
    r->expires = expires;
    CoordinationBinding::Dispatch dispatch(*r, Now(), true);
    if (!dispatch.Admitted())
        return false;
    // Follow / attack evidence starts before the native action.
    if (command == "do follow")
    {
        CoordinationFollow::Sample s = SampleBody(bot, peer, *r);
        std::lock_guard<std::mutex> lock(CoordinationFollow::mutex);
        CoordinationFollow::ledger.Begin(*r, s);
    }
    {
        Unit* prior = bot->GetVictim();
        bool const scope = ActorScope(bot, peer, *r);
        std::lock_guard<std::mutex> lock(CoordinationAttack::mutex);
        CoordinationAttack::ledger.Begin(*r, Now(), NativeTime::SteadyMs(), prior ? Token(prior->GetGUID()) : 0, scope);
    }
    std::uint64_t const originalMotion = bot->movespline ? bot->movespline->GetId() : 0;
    {
        std::lock_guard<std::mutex> lock(CoordinationTime::mutex);
        CoordinationTime::ledger.Begin(*r, Now());
    }
    // The bound action (mod-playerbots FollowAction / AttackMyTargetAction with
    // a binding): re-capture the exact leader, consume the one attempt, act.
    if (auto* binding = CoordinationBinding::Current(r->body, BodyEpoch(bot), command))
    {
        Player* leader = GroupLeader(bot);
        auto again = Capture(bot, leader, command);
        bool const current = again && again->snapshot == binding->request.snapshot &&
            CoordinationBinding::Valid(binding->request, Now());
        bool succeeded = false;
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
        if (CoordinationBinding::Attempt(*binding, Now(), current))
            succeeded = DispatchOrder(leader, bot, command);
#else
        (void)current;
#endif
        CoordinationBinding::Returned(*binding, succeeded);
    }
    {
        std::lock_guard<std::mutex> lock(CoordinationTime::mutex);
        CoordinationTime::ledger.Returned(*r, originalMotion, Now(), dispatch.Succeeded());
    }
    {
        std::lock_guard<std::mutex> lock(CoordinationFollow::mutex);
        if (auto* track = CoordinationFollow::ledger.Get(r->body, r->generation, r->decision))
            track->Dispatched(dispatch.Succeeded());
    }
    {
        std::lock_guard<std::mutex> lock(CoordinationAttack::mutex);
        if (auto* track = CoordinationAttack::ledger.Get(r->body, r->generation, r->decision))
            track->Dispatched(dispatch.Succeeded());
    }
    // A native action return only, NOT physical completion evidence.
    return dispatch.Succeeded();
}

// ---------- completion polling (issue() in 06_playerbot_coordination.lua) ----

using CoordinationCompletion::State;
using CoordinationCompletion::Moved;
using CoordinationCompletion::ActionComplete;

State PositionOf(Player* p)
{
    State s;
    s.x = p->GetPositionX(); s.y = p->GetPositionY(); s.z = p->GetPositionZ();
    s.map = p->GetMapId(); s.instance = p->GetInstanceId();
    s.combat = p->IsInCombat(); s.moving = p->isMoving();
    s.target = SelectionOf(p);
    return s;
}

struct Pending
{
    std::string correlation, intent, command;
    std::uint64_t bot = 0, speaker = 0;
    std::uint32_t botGeneration = 0, speakerGeneration = 0;
    std::uint64_t group = 0;
    std::string speakerRef;
    State before;
    int remaining = kCompletionPolls;
    std::uint64_t next = 0;
};
std::vector<Pending> g_pending;

struct Watch
{
    std::string decision, kind;
    std::uint64_t bot = 0, peer = 0;
    std::uint32_t botGeneration = 0, peerGeneration = 0;
    int attempts = 0;
    std::uint64_t next = 0;
};
std::vector<Watch> g_watches;

Player* Live(std::uint64_t guid, std::uint32_t generation)
{
    Player* p = Adapter::Instance().FindPlayer(guid);
    if (!p || !p->IsInWorld() || Adapter::Instance().GenerationOf(guid) != generation)
        return nullptr;
    return p;
}

void EmitOutcome(Player* bot, std::string const& speakerRef, std::string const& correlation, std::string const& intent,
                 std::string const& command, char const* outcome, State const& before, State const* after)
{
    State const& s = after ? *after : before;
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("kind"); w.String("coordination.outcome");
    w.Key("bot"); { std::string const ref = Adapter::PlayerRefJson(bot); w.RawValue(ref.c_str(), ref.size(), rapidjson::kObjectType); }
    w.Key("speaker"); w.RawValue(speakerRef.c_str(), speakerRef.size(), rapidjson::kObjectType);
    Str(w, "correlation_id", correlation);
    Str(w, "intent", intent);
    Str(w, "command", command);
    w.Key("outcome"); w.String(outcome);
    w.Key("moved"); w.Bool(after ? Moved(before, *after) : false);
    w.Key("in_combat"); w.Bool(s.combat);
    if (s.target)
    {
        w.Key("target_guid"); w.Uint64(s.target);
    }
    w.Key("map"); w.Uint(s.map);
    w.Key("instance"); w.Uint(s.instance);
    w.EndObject();
    Adapter::Instance().EmitEvent(Finish(buf));
}

void PollCompletions(std::uint64_t now)
{
    for (auto it = g_pending.begin(); it != g_pending.end();)
    {
        Pending& p = *it;
        if (now < p.next)
        {
            ++it;
            continue;
        }
        p.next = now + kPollMs;
        --p.remaining;
        Player* bot = Live(p.bot, p.botGeneration);
        if (!bot)
        {
            it = g_pending.erase(it);
            continue;
        }
        Player* speaker = Live(p.speaker, p.speakerGeneration);
        State after = PositionOf(bot);
        if (after.map != p.before.map || after.instance != p.before.instance ||
            Token(bot->GetGroup() ? bot->GetGroup()->GetGUID() : ObjectGuid::Empty) != p.group || !speaker ||
            Token(speaker->GetGroup() ? speaker->GetGroup()->GetGUID() : ObjectGuid::Empty) != p.group ||
            speaker->GetMapId() != p.before.map || speaker->GetInstanceId() != p.before.instance)
        {
            EmitOutcome(bot, p.speakerRef, p.correlation, p.intent, p.command, "timeout", p.before, nullptr);
            it = g_pending.erase(it);
            continue;
        }
        after.leader_distance = bot->GetDistance(speaker);
        if (ActionComplete(p.intent, p.command, p.before, after))
        {
            EmitOutcome(bot, Adapter::PlayerRefJson(speaker), p.correlation, p.intent, p.command, "completed", p.before, &after);
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
            if (p.command.rfind("go ", 0) == 0)
                ClearBgOrder(p.bot);  // arrived: the node order has done what plain `go` did
#endif
            it = g_pending.erase(it);
            continue;
        }
        if (p.remaining <= 0)
        {
            EmitOutcome(bot, p.speakerRef, p.correlation, p.intent, p.command, "timeout", p.before, &after);
            it = g_pending.erase(it);
            continue;
        }
        ++it;
    }
}

// ---------- native witnesses (watch_native_action) ---------------------------

std::string AttackWitness(Player* bot, Player* peer, std::string const& decision, std::uint32_t actorGeneration)
{
    std::optional<CoordinationAttack::Receipt> receipt;
    {
        std::lock_guard<std::mutex> lock(CoordinationAttack::mutex);
        if (auto* track = CoordinationAttack::ledger.Get(static_cast<std::uint32_t>(bot->GetGUID().GetCounter()), BodyEpoch(bot), decision))
            receipt = track->Read();
    }
    if (!receipt || !ActorScope(bot, peer, receipt->request) || Now() > receipt->impact.wall + 300000)
        return {};
    auto const& wr = *receipt;
    auto const& r = wr.request;
    auto const& hit = wr.impact;
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    Str(w, "format", "native-consented-target-damage-v1");
    Str(w, "decision_id", r.decision);
    Str(w, "boot_id", r.boot);
    Str(w, "snapshot", r.snapshot);
    w.Key("character_guid"); w.Uint(r.body);
    w.Key("player_guid"); w.Uint(r.peer);
    w.Key("native_generation"); w.Uint64(r.generation);
    w.Key("peer_native_generation"); w.Uint64(r.peerGeneration);
    Str(w, "target_guid", std::to_string(r.target));
    w.Key("observed_at_ms"); w.Uint64(r.observed);
    w.Key("expires_at_ms"); w.Uint64(r.expires);
    w.Key("started_at_ms"); w.Uint64(wr.started);
    w.Key("damage_at_ms"); w.Uint64(hit.wall);
    w.Key("impact_elapsed_ms"); w.Uint64(wr.elapsed);
    w.Key("health_before"); w.Uint(hit.healthBefore);
    w.Key("health_after"); w.Uint(hit.healthAfter);
    w.Key("damage"); w.Uint(hit.damage);
    Str(w, "source", hit.weapon ? "native_weapon_health_loss" : "native_new_spell_health_loss");
    w.Key("spell_id"); w.Uint(hit.spell);
    w.Key("cast_after_dispatch_ms"); w.Uint64(wr.castAfterDispatch);
    w.Key("actor_generation"); w.Uint(actorGeneration);
    w.EndObject();
    return Finish(buf);
}

std::string FollowWitness(Player* bot, Player* peer, std::string const& decision, std::uint32_t actorGeneration)
{
    std::optional<CoordinationFollow::Receipt> receipt;
    {
        std::lock_guard<std::mutex> lock(CoordinationFollow::mutex);
        auto* track = CoordinationFollow::ledger.Get(static_cast<std::uint32_t>(bot->GetGUID().GetCounter()), BodyEpoch(bot), decision);
        if (track)
        {
            CoordinationFollow::Sample s = SampleBody(bot, peer, track->Request());
            track->Observe(s);
            if (s.scope)
                receipt = track->Read();
        }
    }
    if (!receipt)
        return {};
    auto const& wr = *receipt;
    auto const& r = wr.request;
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    Str(w, "format", "native-consented-follow-arrival-v1");
    Str(w, "decision_id", r.decision);
    Str(w, "boot_id", r.boot);
    Str(w, "snapshot", r.snapshot);
    w.Key("character_guid"); w.Uint(r.body);
    w.Key("player_guid"); w.Uint(r.peer);
    w.Key("native_generation"); w.Uint64(r.generation);
    w.Key("peer_native_generation"); w.Uint64(r.peerGeneration);
    Str(w, "target_guid", std::to_string(r.target));
    w.Key("observed_at_ms"); w.Uint64(r.observed);
    w.Key("expires_at_ms"); w.Uint64(r.expires);
    w.Key("started_at_ms"); w.Uint64(wr.start.wall);
    w.Key("arrived_at_ms"); w.Uint64(wr.finish.wall);
    w.Key("initial_distance"); w.Double(CoordinationFollow::Gap(wr.start));
    w.Key("final_distance"); w.Double(CoordinationFollow::Gap(wr.finish));
    w.Key("actor_displacement"); w.Double(wr.displacement);
    w.Key("spline_id"); w.Uint(wr.finish.motion);
    w.Key("actor_generation"); w.Uint(actorGeneration);
    w.EndObject();
    return Finish(buf);
}

void PollWitnesses(std::uint64_t now)
{
    for (auto it = g_watches.begin(); it != g_watches.end();)
    {
        Watch& wt = *it;
        if (now < wt.next)
        {
            ++it;
            continue;
        }
        wt.next = now + kPollMs;
        ++wt.attempts;
        Player* bot = Live(wt.bot, wt.botGeneration);
        Player* peer = Live(wt.peer, wt.peerGeneration);
        if (!bot || !peer)
        {
            it = g_watches.erase(it);
            continue;
        }
        // Freeze the original native witness: transport retries (sidecar) never
        // dispatch again, renew consent, or observe a replacement body.
        std::string const witness = wt.kind == "attack" ? AttackWitness(bot, peer, wt.decision, wt.botGeneration)
                                                       : FollowWitness(bot, peer, wt.decision, wt.botGeneration);
        if (!witness.empty())
        {
            rapidjson::StringBuffer buf;
            Writer w(buf);
            w.StartObject();
            w.Key("kind"); w.String("coordination.witness");
            Str(w, "decision_id", wt.decision);
            w.Key("bot"); { std::string const ref = Adapter::PlayerRefJson(bot); w.RawValue(ref.c_str(), ref.size(), rapidjson::kObjectType); }
            w.Key("peer"); { std::string const ref = Adapter::PlayerRefJson(peer); w.RawValue(ref.c_str(), ref.size(), rapidjson::kObjectType); }
            Str(w, "witness_kind", wt.kind);
            w.Key("native_witness"); w.RawValue(witness.c_str(), witness.size(), rapidjson::kObjectType);
            w.EndObject();
            Adapter::Instance().EmitEvent(Finish(buf));
            it = g_watches.erase(it);
            continue;
        }
        if (wt.attempts >= kWitnessPolls)
        {
            it = g_watches.erase(it);
            continue;
        }
        ++it;
    }
}

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
/** Soul BG orders end when they expire, the bot leaves the match, or the carrier is gone. */
void SweepBgOrders()
{
    std::uint32_t const now = GameTime::GetGameTimeMS();
    for (auto it = g_bgOrders.begin(); it != g_bgOrders.end();)
    {
        SoulBgOrder const& o = it->second;
        Player* bot = Adapter::Instance().FindPlayer(o.bot);
        bool keep = bot && bot->IsInWorld() && bot->InBattleground() && now < o.until;
        if (keep && !o.focus.IsEmpty())
        {
            std::shared_ptr<Playerbot::BotSnapshot const> hold;
            Playerbot::BgState const* bg = BgOf(bot, hold);
            ObjectGuid const carrier = !bg ? ObjectGuid::Empty
                : o.kind == Playerbot::BgState::BgOrder::HuntEFC ? bg->enemy_flag_carrier : bg->friendly_flag_carrier;
            keep = carrier == o.focus;
        }
        if (keep)
        {
            ++it;
            continue;
        }
        Playerbot::Services::BgCoordinator().ClearSoulOrder(o.bot);
        it = g_bgOrders.erase(it);
    }
}
#endif

// ---------- actions ----------------------------------------------------------

Adapter::ActionOutcome Fail(char const* error)
{
    Adapter::ActionOutcome r;
    r.error = error;
    return r;
}

Adapter::ActionOutcome BotCoordinate(std::string const& json)
{
    rapidjson::Document a;
    if (a.Parse(json.c_str()).HasParseError() || !a.IsObject())
        return Fail("invalid_action");
    Adapter& adapter = Adapter::Instance();
    Player* bot = adapter.FindPlayer(UintField(a, "bot"));
    Player* speaker = adapter.FindPlayer(UintField(a, "speaker"));
    std::string command = StringField(a, "command");
    std::string const intent = StringField(a, "intent");
    std::string const objective = StringField(a, "objective");
    std::string const decision = StringField(a, "decision_id");
    std::string correlation = StringField(a, "correlation_id");
    if (correlation.empty())
        correlation = decision;
    if (!bot || !speaker || !bot->IsInWorld() || !speaker->IsInWorld())
        return Fail("actor_unavailable");
    if (g_pending.size() >= kMaxPolls)
        return Fail("busy");
    State before = PositionOf(bot);
    before.leader_distance = bot->GetDistance(speaker);
    std::string const speakerRef = Adapter::PlayerRefJson(speaker);
    // An Arathi Basin node is a destination only inside Arathi Basin (command_for).
    if (!KnownCommand(command) || (!objective.empty() && bot->GetMapId() != kArathiBasin))
    {
        EmitOutcome(bot, speakerRef, correlation, intent, "", "rejected", before, nullptr);
        return Fail("no_command");
    }
    bool invoked = false;
    bool const bindingRequired = BoolField(a, "binding_required");
    if (bindingRequired)
    {
        // A claimed relative callout keeps its original native scope and the
        // database deadline. Never fall back to the AI's unrelated master.
        auto b = a.FindMember("binding");
        std::uint64_t const expires = UintField(a, "expires_at_ms");
        if (b != a.MemberEnd() && b->value.IsObject() && expires && ValidId(decision))
            invoked = IssueBound(bot, speaker, command, decision, StringField(b->value, "snapshot"),
                                 UintField(b->value, "observed_at_ms"), expires);
    }
    else
        invoked = ExecuteUnbound(bot, speaker, command);
    EmitOutcome(bot, speakerRef, correlation, intent, command, invoked ? "issued" : "rejected", before, nullptr);
    if (!invoked)
        return Fail("native_denied");
    std::uint64_t const now = Now();
    if (bindingRequired && (intent == "follow_leader" || intent == "attack_leader_target"))
    {
        Watch wt;
        wt.decision = decision;
        wt.kind = intent == "attack_leader_target" ? "attack" : "follow";
        wt.bot = bot->GetGUID().GetCounter();
        wt.peer = speaker->GetGUID().GetCounter();
        wt.botGeneration = adapter.GenerationOf(wt.bot);
        wt.peerGeneration = adapter.GenerationOf(wt.peer);
        wt.next = now + kPollMs;
        g_watches.push_back(std::move(wt));
    }
    Pending p;
    p.correlation = correlation;
    p.intent = intent;
    p.command = command;
    p.bot = bot->GetGUID().GetCounter();
    p.speaker = speaker->GetGUID().GetCounter();
    p.botGeneration = adapter.GenerationOf(p.bot);
    p.speakerGeneration = adapter.GenerationOf(p.speaker);
    p.group = Token(bot->GetGroup() ? bot->GetGroup()->GetGUID() : ObjectGuid::Empty);
    p.speakerRef = speakerRef;
    p.before = before;
    p.next = now + kPollMs;
    g_pending.push_back(std::move(p));
    return {};
}

std::string StateJson(Player* p)
{
    State const s = PositionOf(p);
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("map"); w.Uint(s.map);
    w.Key("instance"); w.Uint(s.instance);
    w.Key("in_combat"); w.Bool(s.combat);
    if (s.target)
    {
        w.Key("selection"); w.Uint64(s.target);
    }
    w.Key("x"); w.Double(Finite(s.x));
    w.Key("y"); w.Double(Finite(s.y));
    w.Key("z"); w.Double(Finite(s.z));
    w.EndObject();
    return Finish(buf);
}

/** transfer_tank_lead's native half: recheck every precondition, change leader, observe it. */
Adapter::ActionOutcome GroupSetLeader(std::string const& json)
{
    rapidjson::Document a;
    if (a.Parse(json.c_str()).HasParseError() || !a.IsObject())
        return Fail("invalid_action");
    Adapter& adapter = Adapter::Instance();
    Player* speaker = adapter.FindPlayer(UintField(a, "group_of"));
    Player* tank = adapter.FindPlayer(UintField(a, "leader"));
    Group* group = speaker ? speaker->GetGroup() : nullptr;
    if (!speaker || !tank || !group || tank->GetGroup() != group)
        return Fail("target_unavailable");
    auto req = a.FindMember("require");
    if (req == a.MemberEnd() || !req->value.IsObject())
        return Fail("invalid_action");
    rapidjson::Value const& r = req->value;
    std::string const before = StateJson(tank);
    auto reject = [&](char const* why) {
        Adapter::ActionOutcome o;
        o.error = why;
        o.data_json = "{\"changed\":false,\"observed\":false,\"before\":" + before + ",\"after\":" + before + "}";
        return o;
    };
    if (!group->IsLeader(speaker->GetGUID()) || UintField(r, "speaker_leader") != speaker->GetGUID().GetCounter())
        return reject("not_leader");
    std::uint32_t const count = group->GetMembersCount();
    std::vector<std::uint64_t> online;
    std::uint32_t const map = speaker->GetMapId(), instance = speaker->GetInstanceId();
    bool together = true;
    for (GroupReference const& ref : group->GetMembers())
        if (Player* m = ref.GetSource())
        {
            online.push_back(m->GetGUID().GetCounter());
            together = together && m->IsInWorld() && m->GetMapId() == map && m->GetInstanceId() == instance && !m->IsInCombat();
        }
    std::sort(online.begin(), online.end());
    std::vector<std::uint64_t> expected;
    if (auto it = r.FindMember("members"); it != r.MemberEnd() && it->value.IsArray())
        for (auto const& g : it->value.GetArray())
            if (g.IsUint64())
                expected.push_back(g.GetUint64());
    std::sort(expected.begin(), expected.end());
    Map const* m = speaker->GetMap();
    if (count < 2 || count > std::min<std::uint64_t>(5, UintField(r, "max_members")) || online.size() != count ||
        online != expected || group->isRaidGroup() || group->isBGGroup() || group->isBFGroup() ||
        !m || !m->IsDungeon() || map != UintField(r, "map") || instance != UintField(r, "instance") || !together ||
        !IsBotSession(tank) || std::string(RoleName(tank)) != "tank")
        return reject("precondition_changed");
    group->ChangeLeader(tank->GetGUID());
    bool const observed = group->IsLeader(tank->GetGUID());
    Adapter::ActionOutcome o;
    if (!observed)
        o.error = "not_observed";
    o.data_json = std::string("{\"changed\":true,\"observed\":") + (observed ? "true" : "false") + ",\"before\":" + before +
        ",\"after\":" + StateJson(tank) + "}";
    return o;
}

/** send_group_line: one line to the live group members, as party, raid or battleground chat. */
Adapter::ActionOutcome BotGroupChat(std::string const& json)
{
    rapidjson::Document a;
    if (a.Parse(json.c_str()).HasParseError() || !a.IsObject())
        return Fail("invalid_action");
    Player* bot = Adapter::Instance().FindPlayer(UintField(a, "bot"));
    Group* group = bot ? bot->GetGroup() : nullptr;
    std::string const channel = StringField(a, "channel");
    std::string const text = SanitizeWoWChatLine(StringField(a, "text"));
    if (!bot || !group || text.empty())
        return Fail("target_unavailable");
    ChatMsg const type = channel == "battleground" ? CHAT_MSG_INSTANCE_CHAT : channel == "raid" ? CHAT_MSG_RAID : CHAT_MSG_PARTY;
    std::unordered_set<std::uint64_t> allowed;
    bool const restricted = a.HasMember("members") && a["members"].IsArray();
    if (restricted)
        for (auto const& g : a["members"].GetArray())
            if (g.IsUint64())
                allowed.insert(g.GetUint64());
    WorldPackets::Chat::Chat packet;
    packet.Initialize(type, LANG_UNIVERSAL, bot, nullptr, text);
    WorldPacket const* raw = packet.Write();
    std::size_t sent = 0;
    for (GroupReference const& ref : group->GetMembers())
    {
        Player* member = ref.GetSource();
        if (!member || !member->IsInWorld() || !member->GetSession() || (restricted && !allowed.count(member->GetGUID().GetCounter())))
            continue;
        member->SendDirectMessage(raw);
        ++sent;
    }
    if (!sent)
        return Fail("target_unavailable");
    return {};
}

// ---------- reader -----------------------------------------------------------

ReaderResult ReadContext(ReaderCall const& call)
{
    ReaderResult r;
    Player* bot = call.body;
    rapidjson::Document params;
    params.Parse(call.params ? call.params->c_str() : "{}");
    if (!bot || params.HasParseError() || !params.IsObject())
    {
        r.ok = false;
        r.error = bot ? "invalid_params" : "actor_unavailable";
        return r;
    }
    Player* speaker = Adapter::Instance().FindPlayer(UintField(params, "speaker"));
    std::string const command = StringField(params, "command");
    std::uint32_t const quest = static_cast<std::uint32_t>(UintField(params, "quest_id"));
    Group* group = bot->GetGroup();

    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("observed_at_ms"); w.Uint64(call.now_ms);
    w.Key("scoped"); w.Bool(Selected(bot));
    if (!command.empty() && speaker)
    {
        if (auto b = Capture(bot, speaker, command))
        {
            r.snapshot = b->snapshot;
            Str(w, "snapshot", b->snapshot);
            w.Key("binding");
            w.StartObject();
            Str(w, "snapshot", b->snapshot);
            w.Key("observed_at_ms"); w.Uint64(b->observed);
            w.EndObject();
        }
    }
    w.Key("bot");
    w.StartObject();
    w.Key("guid"); w.Uint64(bot->GetGUID().GetCounter());
    Str(w, "name", bot->GetName());
    w.Key("race"); w.Uint(bot->GetRace());
    w.Key("class"); w.Uint(bot->GetClass());
    w.Key("level"); w.Uint(bot->GetLevel());
    w.Key("map"); w.Uint(bot->GetMapId());
    w.Key("instance"); w.Uint(bot->GetInstanceId());
    w.Key("team"); w.Uint(bot->GetTeamId() == TEAM_HORDE ? 1u : 0u);
    w.Key("alive"); w.Bool(bot->IsAlive());
    w.Key("in_combat"); w.Bool(bot->IsInCombat());
    w.Key("moving"); w.Bool(bot->isMoving());
    w.Key("x"); w.Double(Finite(bot->GetPositionX()));
    w.Key("y"); w.Double(Finite(bot->GetPositionY()));
    w.Key("z"); w.Double(Finite(bot->GetPositionZ()));
    w.Key("selection");
    if (std::uint64_t const s = SelectionOf(bot)) w.Uint64(s); else w.Null();
    char const* role = RoleName(bot);
    w.Key("role"); w.String(role);
    w.Key("tank"); w.Bool(std::string(role) == "tank");
    w.Key("in_battleground"); w.Bool(bot->InBattleground());
    if (quest)
    {
        w.Key("quest_status"); w.Uint(static_cast<std::uint32_t>(bot->GetQuestStatus(quest)));
    }
    w.EndObject();

    w.Key("speaker");
    w.StartObject();
    w.Key("guid"); w.Uint64(UintField(params, "speaker"));
    bool const speakerLive = speaker && speaker->IsInWorld();
    w.Key("online"); w.Bool(speakerLive);
    w.Key("map"); w.Uint(speakerLive ? speaker->GetMapId() : 0);
    w.Key("instance"); w.Uint(speakerLive ? speaker->GetInstanceId() : 0);
    w.Key("in_combat"); w.Bool(speakerLive && speaker->IsInCombat());
    w.Key("selection");
    if (speakerLive && SelectionOf(speaker)) w.Uint64(SelectionOf(speaker)); else w.Null();
    w.Key("distance");
    if (speakerLive && speaker->GetMap() == bot->GetMap()) w.Double(Finite(bot->GetDistance(speaker))); else w.Null();
    w.Key("is_leader"); w.Bool(speakerLive && group && group->IsLeader(speaker->GetGUID()));
    w.Key("same_group"); w.Bool(speakerLive && group && speaker->GetGroup() == group);
    w.EndObject();

    w.Key("group");
    if (!group)
        w.Null();
    else
    {
        w.StartObject();
        w.Key("leader"); w.Uint64(group->GetLeaderGUID().GetCounter());
        w.Key("member_count"); w.Uint(group->GetMembersCount());
        w.Key("raid"); w.Bool(group->isRaidGroup());
        w.Key("battleground"); w.Bool(group->isBGGroup() || group->isBFGroup());
        Map const* sm = speakerLive ? speaker->GetMap() : nullptr;
        w.Key("speaker_in_dungeon"); w.Bool(sm && sm->IsDungeon());
        w.Key("members");
        w.StartArray();
        for (GroupReference const& ref : group->GetMembers())
        {
            Player* m = ref.GetSource();
            if (!m)
                continue;
            w.StartObject();
            w.Key("guid"); w.Uint64(m->GetGUID().GetCounter());
            Str(w, "name", m->GetName());
            w.Key("online"); w.Bool(m->IsInWorld());
            w.Key("map"); w.Uint(m->GetMapId());
            w.Key("instance"); w.Uint(m->GetInstanceId());
            w.Key("in_combat"); w.Bool(m->IsInCombat());
            bool const isBot = IsBotSession(m);
            w.Key("is_bot"); w.Bool(isBot);
            w.Key("tank"); w.Bool(isBot && std::string(RoleName(m)) == "tank");
            w.EndObject();
        }
        w.EndArray();
        w.EndObject();
    }
    w.EndObject();
    r.json = Finish(buf);
    return r;
}

// ---------- native time: coordination follow stage ---------------------------

/** AiMmoNativeTime::CaptureCoordinationFollow. */
void CaptureCoordinationFollow(Player* p, NativeTime::Sample& s)
{
    if (!p || !s.eligible || !s.lease.empty() || p->duel || p->IsInCombat() || p->IsNonMeleeSpellCast(false) ||
        !p->GetGroup() || !p->movespline || p->movespline->Finalized())
        return;
    std::optional<CoordinationTime::Binding> binding;
    {
        std::lock_guard<std::mutex> lock(CoordinationTime::mutex);
        binding = CoordinationTime::ledger.Read(s.body, s.generation, s.wall);
    }
    if (!binding || binding->request.boot != s.boot || s.wall < binding->dispatched)
        return;
    auto const& r = binding->request;
    Player* peer = GroupLeader(p);
    auto current = Capture(p, peer, "do follow");
    if (!current || current->snapshot != r.snapshot || p->movespline->GetId() == binding->initialMotion)
        return;
    MovementGenerator const* generator = p->GetMotionMaster()->GetCurrentMovementGenerator();
    Unit const* target = generator && generator->GetMovementGeneratorType() == FOLLOW_MOTION_TYPE
        ? static_cast<FollowMovementGenerator const*>(generator)->GetTarget() : nullptr;
    if (!target || target->GetGUID() != peer->GetGUID())
        return;
    {
        std::lock_guard<std::mutex> lock(CoordinationTime::mutex);
        if (!CoordinationTime::ledger.ObserveMotion(s.body, s.generation, r.decision, s.wall, p->movespline->GetId()))
            return;
    }
    s.decision = r.decision; s.snapshot = r.snapshot; s.observed = r.observed; s.dispatched = binding->dispatched;
    s.adapter = "coordination"; s.target = r.peer; s.expires = r.expires; s.peerGeneration = r.peerGeneration;
    s.dx = peer->GetPositionX(); s.dy = peer->GetPositionY(); s.dz = peer->GetPositionZ();
    s.distance = std::sqrt(std::pow(s.x - s.dx, 2) + std::pow(s.y - s.dy, 2) + std::pow(s.z - s.dz, 2));
    s.motion = p->movespline->GetId();
    s.progress = static_cast<std::uint64_t>(std::max<int32>(0, p->movespline->timePassed()));
    s.moving = true;
}

// ---------- damage observer (runtime/forever/patches/0004) -------------------

struct AttackToken
{
    CoordinationBinding::Request request;
    CoordinationAttack::Impact impact;
};

struct HitTokens
{
    std::optional<AttackToken> attack;
    std::optional<NativeTime::MeleeImpactToken> melee;
};

/** AiMmoCoordinationAttack::BeforeDamage. */
std::optional<AttackToken> BeforeAttackDamage(Unit* attacker, Unit* victim, DamageEffectType type, CleanDamage const* clean,
                                              SpellInfo const* info, Spell const* spell)
{
    Player* bot = attacker ? attacker->ToPlayer() : nullptr;
    if (!bot || !victim || !Selected(bot))
        return std::nullopt;
    std::optional<CoordinationBinding::Request> r;
    {
        std::lock_guard<std::mutex> lock(CoordinationAttack::mutex);
        r = CoordinationAttack::ledger.Current(static_cast<std::uint32_t>(bot->GetGUID().GetCounter()), BodyEpoch(bot), Now());
    }
    if (!r)
        return std::nullopt;
    Player* peer = GroupLeader(bot);
    if (!DamageScope(bot, peer, victim, *r, false))
        return std::nullopt;
    CoordinationAttack::Impact hit;
    hit.target = Token(victim->GetGUID());
    hit.healthBefore = static_cast<std::uint32_t>(victim->GetHealth());
    hit.weapon = type == DIRECT_DAMAGE && clean && !info && !spell;
    if (!hit.weapon)
    {
        // No old projectile, pet/proxy, periodic aura, reflected or triggered
        // proc can borrow a newly accepted callout's attribution.
        if (type != SPELL_DIRECT_DAMAGE || !info || !spell || spell->GetSpellInfo() != info ||
            spell->GetCaster() != bot || spell->GetOriginalCaster() != bot || spell->IsTriggered() ||
            Token(spell->m_targets.GetUnitTargetGUID()) != r->target)
            return std::nullopt;
        hit.spell = info->Id;
        hit.castCreated = spell->AiSoulCreatedSteadyMs();
    }
    return AttackToken{ *r, hit };
}

/** AiMmoCoordinationAttack::AfterDamage. */
void AfterAttackDamage(AttackToken const& token, Unit* attacker, Unit* victim)
{
    Player* bot = attacker ? attacker->ToPlayer() : nullptr;
    auto const& r = token.request;
    Player* peer = GroupLeader(bot);
    auto hit = token.impact;
    hit.healthAfter = static_cast<std::uint32_t>(victim->GetHealth());
    hit.damage = hit.healthBefore > hit.healthAfter ? hit.healthBefore - hit.healthAfter : 0;
    hit.wall = Now();
    hit.steady = NativeTime::SteadyMs();
    hit.scope = DamageScope(bot, peer, victim, r, true);
    std::lock_guard<std::mutex> lock(CoordinationAttack::mutex);
    if (auto* track = CoordinationAttack::ledger.Get(r.body, r.generation, r.decision))
        track->Record(hit);
}

class DamageObserver final : public AiSoulDamageObserver
{
public:
    uint64 Before(Unit* attacker, Unit* victim, DamageEffectType type, CleanDamage const* clean, SpellInfo const* info,
                  Spell const* spell) override
    {
        if (!attacker || !victim || attacker->GetTypeId() != TYPEID_PLAYER || !IsBotSession(attacker->ToPlayer()))
            return 0;
        HitTokens tokens;
        tokens.attack = BeforeAttackDamage(attacker, victim, type, clean, info, spell);
        tokens.melee = NativeTime::BeforeMeleeDamage(attacker, victim, type == DIRECT_DAMAGE && clean && !info && !spell);
        if (!tokens.attack && !tokens.melee)
            return 0;
        // Hits nest (shared damage); each keeps its own token on this map thread.
        stack_.push_back(std::move(tokens));
        return stack_.size();
    }

    void After(uint64 hit, Unit* attacker, Unit* victim) override
    {
        if (!hit || hit != stack_.size())
            return;
        HitTokens tokens = std::move(stack_.back());
        stack_.pop_back();
        if (!attacker || !victim)
            return;
        if (tokens.attack)
            AfterAttackDamage(*tokens.attack, attacker, victim);  // lethal or nonlethal native impact
        if (tokens.melee)
            NativeTime::AfterMeleeDamage(*tokens.melee, attacker, victim);  // timing witness
    }

private:
    static thread_local std::vector<HitTokens> stack_;
};
thread_local std::vector<HitTokens> DamageObserver::stack_;

DamageObserver g_damageObserver;

} // namespace

std::uint64_t GuidToken(Unit const* unit)
{
    return unit ? Token(unit->GetGUID()) : 0;
}

char const* GroupChannel(std::uint32_t chatType)
{
    switch (chatType)
    {
        case CHAT_MSG_PARTY:
        case CHAT_MSG_PARTY_LEADER:
            return "party";
        case CHAT_MSG_RAID:
        case CHAT_MSG_RAID_LEADER:
        case CHAT_MSG_RAID_WARNING:
            return "raid";
        case CHAT_MSG_INSTANCE_CHAT:
        case CHAT_MSG_INSTANCE_CHAT_LEADER:
            return "battleground";
        default:
            return nullptr;
    }
}

GroupChatFacts ObserveGroupChat(Player* speaker, Group const* group, std::uint32_t chatType)
{
    GroupChatFacts f;
    if (!speaker || !group)
        return f;
    std::uint32_t const team = speaker->GetTeamId() == TEAM_HORDE ? 1u : 0u;
    std::uint32_t const map = speaker->GetMapId(), instance = speaker->GetInstanceId();
    std::uint64_t const leader = group->GetLeaderGUID().GetCounter();
    f.scope = std::to_string(map) + ":" + std::to_string(instance) + ":" + std::to_string(leader);
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("team"); w.Uint(team);
    w.Key("leader"); w.Uint64(leader);
    w.Key("leader_chat"); w.Bool(chatType == CHAT_MSG_PARTY_LEADER || chatType == CHAT_MSG_RAID_LEADER ||
                                 chatType == CHAT_MSG_RAID_WARNING || chatType == CHAT_MSG_INSTANCE_CHAT_LEADER);
    w.Key("bots");
    w.StartArray();
    for (GroupReference const& ref : group->GetMembers())
    {
        Player* m = ref.GetSource();
        if (!m || !m->IsInWorld())
            continue;
        std::uint32_t const mteam = m->GetTeamId() == TEAM_HORDE ? 1u : 0u;
        if (mteam == team && m->GetMapId() == map && m->GetInstanceId() == instance)
            f.audience.push_back(m->GetGUID().GetCounter());
        if (!IsBotSession(m))
            continue;
        w.StartObject();
        w.Key("guid"); w.Uint64(m->GetGUID().GetCounter());
        Str(w, "name", m->GetName());
        w.Key("generation"); w.Uint(Adapter::Instance().GenerationOf(m->GetGUID().GetCounter()));
        w.Key("battleground"); w.Bool(m->InBattleground() && m->GetMapId() == map && m->GetInstanceId() == instance);
        w.EndObject();
    }
    w.EndArray();
    w.EndObject();
    f.observation_json = Finish(buf);
    return f;
}

void Register(Adapter& adapter)
{
    adapter.Protocol().RegisterReader("coordination_context", &ReadContext);
    adapter.RegisterAction("bot.coordinate", &BotCoordinate);
    adapter.RegisterAction("group.set_leader", &GroupSetLeader);
    adapter.RegisterAction("bot.group_chat", &BotGroupChat);
    adapter.RegisterTick([](std::uint64_t now) {
        PollCompletions(now);
        PollWitnesses(now);
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
        static std::uint64_t nextSweep = 0;
        if (now >= nextSweep)
        {
            nextSweep = now + kPollMs;
            SweepBgOrders();
        }
#endif
    });
    NativeTime::RegisterContributor(NativeTime::Stage::CoordinationFollow, &CaptureCoordinationFollow);
    SetAiSoulDamageObserver(&g_damageObserver);
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    Playerbot::AiMmoSetGroupChatObserver(&OnBotGroupChat);
#endif
}

} // namespace AiSoul::Coordination
