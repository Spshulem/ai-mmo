// SPDX-License-Identifier: GPL-2.0-or-later
// F9 dungeon encounter motor & F10 dungeon loot custody on WoW Forever (see AiSoulDungeonEncounter.h).
//
// 3.3.5 source -> here:
//   AiMmoDungeonEncounterGate.h          NativeGate / Enabled / NativeBoot
//   AiMmoDungeonEncounterImpact.h        CurrentEncounterScope / ApproachReached / UpdateApproachMovement /
//                                        GuardedOwner / AllowsMeleeImpact
//   AiMmoDungeonEncounterSpell.h         DirectLearnedSpell / CastRecipient / EncounterSpellOwner /
//                                        AllowsSpellCast / AllowsEncounterDamage / AllowsEncounterHeal
//   AiMmoDungeonEncounterCastNative.h    BoundOwnedCast / UpdateCastAction / ObserveCastOffer / DriveCast
//   AiMmoDungeonEncounterDefeatNative.h  BeforeKill / AfterKill attributed kill witness
//   AiMmoDungeonEncounterNative.h        OwnSnapshot / EncounterPulse
//   AiMmoDungeonEncounterLua.h           dungeon_encounter reader + dungeon_encounter lease
//   AiMmoDungeonObservationLua.h         ReadSoulDungeonEncounterObservation (instance + hostile target)
//   AiMmoDungeonLootNative.h             LootScope / LootPulse + OnLootItem custody witness
//   AiMmoDungeonLootLua.h                dungeon_loot reader + dungeon_loot lease

#include "AiSoulDungeonEncounter.h"
#include "AiSoulAdapter.h"
#include "AiSoulChat.h"
#include "AiSoulDungeon.h"
#include "AiSoulLeaseGate.h"

#include "CellImpl.h"
#include "Creature.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "GridNotifiers.h"
#include "GridNotifiersImpl.h"
#include "Group.h"
#include "Item.h"
#include "Log.h"
#include "Loot.h"
#include "LootPackets.h"
#include "Map.h"
#include "MotionMaster.h"
#include "MoveSpline.h"
#include "MoveSplineInit.h"
#include "ObjectAccessor.h"
#include "Opcodes.h"
#include "PathGenerator.h"
#include "Player.h"
#include "Spell.h"
#include "SpellHistory.h"
#include "SpellInfo.h"
#include "SpellMgr.h"
#include "Unit.h"
#include "WorldPacket.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Api/PlayerbotAPI.h"
#include "Bot/BotAI.h"
#include "Bot/BotRegistry.h"
#include "Bot/SoulLease.h"
#include "Fleet/OwnerRegistry.h"
#include "Services.h"
#endif

#include <rapidjson/document.h>
#include <rapidjson/stringbuffer.h>
#include <rapidjson/writer.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdlib>
#include <memory>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <unordered_map>
#include <vector>

namespace AiSoul
{

namespace
{

namespace Encounter = AiMmoDungeonEncounterAuthority;
namespace Transport = AiMmoDungeonEncounterTransport;
namespace LootSys   = AiMmoDungeonLoot;
namespace Content   = AiMmoDungeonContent;
using Writer        = rapidjson::Writer<rapidjson::StringBuffer>;

constexpr float         kObserveRangeYards      = 60.0f;
constexpr float         kHealerApproachYards    = 20.0f;
constexpr float         kLootRangeYards         = 5.0f;
constexpr std::size_t   kMaxObserveProbes       = 20;
constexpr std::size_t   kMaxObserveCandidates   = 4;
constexpr std::uint64_t kMaxSafeInt             = 9007199254740991ULL;

bool SelectedBody(std::uint32_t body)
{
    return Chat::InChatCohort(body);
}

std::uint64_t Now()
{
    return Adapter::EpochMs();
}

std::string NativeBoot()
{
    return Adapter::Instance().BootId();
}

bool EncounterEnabled()
{
    return Dungeon::NativeDungeonEnabled();
}

bool MotorEnabled()
{
    char const* v = std::getenv("AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED");
    return v && std::string(v) == "1";
}

bool LootEnabled()
{
    return EncounterEnabled() && MotorEnabled();
}

Encounter::Gate& NativeGate()
{
    // Body states may outlive other static shutdown objects.
    static Encounter::Gate* gate = new Encounter::Gate(&SelectedBody);
    return *gate;
}

std::uint64_t NativeOf(Player const* p)
{
    return Adapter::NativeGenerationOf(p);
}

bool BotSession(Player const* p)
{
    return p && p->GetSession() && p->GetSession()->IsBot() && !p->GetSession()->PlayerLogout();
}

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
bool WorldBot(Player const* p)
{
    if (!BotSession(p) || !Playerbot::Services::Initialized())
        return false;
    std::uint64_t const id = p->GetGUID().GetCounter();
    return Playerbot::Services::Registry().ai(id) != nullptr &&
           Playerbot::Services::Owners().GetOwner(id).account_id == 0;
}
#else
bool WorldBot(Player const*)
{
    return false;
}
#endif

std::uint32_t PhaseOf(WorldObject const* o)
{
    if (!o)
        return 0;
    auto const& phases = o->GetPhaseShift().GetPhases();
    return phases.empty() ? 1u : std::max<std::uint32_t>(1u, static_cast<std::uint32_t>(phases.begin()->Id));
}

char const* RoleName(std::uint32_t role)
{
    return role == Content::kRoleTank   ? "tank"
         : role == Content::kRoleHealer ? "healer"
         : role == Content::kRoleDamage ? "damage"
                                        : "unknown";
}

bool ValidSoulDungeonGroup(Group const* group)
{
    return group && !group->isRaidGroup() && !group->isBGGroup() && !group->isBFGroup() &&
           group->GetMembersCount() == 5 &&
           (Dungeon::SoulFormedGroup(group->GetGUID().GetCounter()) || group->isLFGGroup());
}

// ---------- lossless 64-bit wire GUID bijection for 128-bit Creature/Vehicle ObjectGuids ----------
// Creature.cpp creates creatures exclusively as HighGuid::Creature or HighGuid::Vehicle with
// 23-bit entry (GetEntry() <= 0x7FFFFF) and 40-bit spawn/map counter (GetCounter() <= 0xFFFFFFFFFF).
// Bit 63: 1 = HighGuid::Creature, 0 = HighGuid::Vehicle; bits [62:40] = entry; bits [39:0] = counter.

std::optional<std::uint64_t> PackCreatureObjectGuid(ObjectGuid const& g)
{
    bool isCreature = false;
    if (g.GetHigh() == HighGuid::Creature)
        isCreature = true;
    else if (g.GetHigh() == HighGuid::Vehicle)
        isCreature = false;
    else
        return std::nullopt;
    std::uint32_t const entry = g.GetEntry();
    std::uint64_t const counter = g.GetCounter();
    if (!entry || entry > 0x7FFFFFu || !counter || counter > 0xFFFFFFFFFFULL)
        return std::nullopt;
    std::uint64_t const wire = ((isCreature ? 1ULL : 0ULL) << 63) |
                               (std::uint64_t(entry) << 40) |
                               counter;
    return wire ? std::optional<std::uint64_t>(wire) : std::nullopt;
}

std::optional<std::uint64_t> CreatureWireGuid(Creature const* c)
{
    return c ? PackCreatureObjectGuid(c->GetGUID()) : std::nullopt;
}

ObjectGuid CreatureGuidFromWire(std::uint32_t mapId, std::uint64_t wire)
{
    if (!wire || mapId > 0xFFFFu)
        return ObjectGuid::Empty;
    bool const isCreature = ((wire >> 63) & 1ULL) != 0;
    std::uint32_t const entry = static_cast<std::uint32_t>((wire >> 40) & 0x7FFFFFULL);
    std::uint64_t const counter = wire & 0xFFFFFFFFFFULL;
    if (!entry || !counter)
        return ObjectGuid::Empty;
    return isCreature
        ? ObjectGuid::Create<HighGuid::Creature>(static_cast<std::uint16_t>(mapId), entry, counter)
        : ObjectGuid::Create<HighGuid::Vehicle>(static_cast<std::uint16_t>(mapId), entry, counter);
}

Creature* FindCreatureByWire(Map* map, std::uint64_t wire)
{
    if (!map || !wire)
        return nullptr;
    ObjectGuid const guid = CreatureGuidFromWire(map->GetId(), wire);
    if (guid.IsEmpty())
        return nullptr;
    Creature* c = map->GetCreature(guid);
    return (c && CreatureWireGuid(c) == wire) ? c : nullptr;
}

std::uint64_t SpellTargetWireGuid(ObjectGuid const& targetGuid, bool heal)
{
    if (heal)
        return targetGuid.IsPlayer() ? targetGuid.GetCounter() : 0ULL;
    auto const packed = PackCreatureObjectGuid(targetGuid);
    return packed.value_or(0ULL);
}

// ---------- durable replay directories (logs dir) ------------------------------------------------

int OpenLogsDir()
{
    std::string dir = sLog->GetLogsDir();
    if (dir.empty())
        dir = ".";
    return open(dir.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
}

bool ReserveEncounterOnce(Encounter::Request const& r, Encounter::Member const& owner, std::uint64_t now)
{
    int const parent = OpenLogsDir();
    if (parent < 0)
        return false;
    Encounter::ReplayDirectory replay(parent);
    bool result = replay.Reserve(r, owner, now, &SelectedBody);
    if (close(parent) != 0)
        result = false;
    return result;
}

bool ReserveLootOnce(LootSys::Request const& r, std::uint64_t now)
{
    int const parent = OpenLogsDir();
    if (parent < 0)
        return false;
    LootSys::ReplayDirectory store(parent);
    bool okay = store.Reserve(r, now, &SelectedBody);
    if (close(parent) != 0)
        okay = false;
    return okay;
}

// ---------- per-login body state (world + map thread safe lookup) --------------------------------

struct BodyEncounterState
{
    std::uint64_t      native = 0;
    Encounter::Mailbox mail;
    LootSys::Mailbox   loot;
    mutable std::mutex holdMutex;
    std::string        encounterHoldId;
    std::string        lootHoldId;

    void SetEncounterHold(std::string const& id)
    {
        std::lock_guard<std::mutex> lk(holdMutex);
        encounterHoldId = id;
    }

    void ClearEncounterHold(std::string const& id)
    {
        std::lock_guard<std::mutex> lk(holdMutex);
        if (encounterHoldId == id)
            encounterHoldId.clear();
    }

    std::string EncounterHold() const
    {
        std::lock_guard<std::mutex> lk(holdMutex);
        return encounterHoldId;
    }

    void SetLootHold(std::string const& id)
    {
        std::lock_guard<std::mutex> lk(holdMutex);
        lootHoldId = id;
    }

    void ClearLootHold(std::string const& id)
    {
        std::lock_guard<std::mutex> lk(holdMutex);
        if (lootHoldId == id)
            lootHoldId.clear();
    }

    std::string LootHold() const
    {
        std::lock_guard<std::mutex> lk(holdMutex);
        return lootHoldId;
    }
};

std::mutex g_bodiesMutex;
std::unordered_map<std::uint64_t, std::shared_ptr<BodyEncounterState>> g_bodies;

std::shared_ptr<BodyEncounterState> StateOf(Player* p, bool create)
{
    if (!p)
        return nullptr;
    std::uint64_t const guid = p->GetGUID().GetCounter();
    std::uint64_t const native = NativeOf(p);
    std::shared_ptr<BodyEncounterState> stale;
    std::shared_ptr<BodyEncounterState> result;
    {
        std::lock_guard<std::mutex> lk(g_bodiesMutex);
        auto it = g_bodies.find(guid);
        if (it != g_bodies.end() && it->second->native == native && native)
            return it->second;
        if (!create || !native)
            return nullptr;
        if (it != g_bodies.end())
        {
            stale = std::move(it->second);
            g_bodies.erase(it);
        }
        result = std::make_shared<BodyEncounterState>();
        result->native = native;
        g_bodies[guid] = result;
    }
    if (stale)
        if (auto v = stale->mail.Read())
            NativeGate().Withdraw(v->request);
    return result;
}

// Synchronous custody expectation around HandleAutostoreLootItemOpcode -> OnLootItem.
struct LootCustodyContext
{
    std::atomic<std::uint64_t> guid{ 0 };
    ObjectGuid                 corpse;
    std::uint64_t              targetWire = 0;
    std::uint32_t              slot       = 0;
    std::uint32_t              item       = 0;
    std::uint32_t              count      = 0;
} g_custody;

// ---------- F9 scope, impact, approach, spell, and defeat guards ---------------------------------

bool GroupMatchesRoster(Group const* group, Encounter::Request const& r, std::set<std::uint32_t>& bodiesOut)
{
    bodiesOut.clear();
    if (!ValidSoulDungeonGroup(group) || group->GetGUID().GetCounter() != r.group)
        return false;
    for (Group::MemberSlot const& m : group->GetMemberSlots())
    {
        if (!m.guid.IsPlayer())
            return false;
        std::uint32_t const id = static_cast<std::uint32_t>(m.guid.GetCounter());
        if (!SelectedBody(id) || !bodiesOut.insert(id).second)
            return false;
    }
    if (bodiesOut.size() != 5)
        return false;
    unsigned i = 0;
    for (std::uint32_t body : bodiesOut)
        if (r.roster[i++].body != body)
            return false;
    return true;
}

bool CurrentEncounterScope(Player* p, Encounter::Request const& r)
{
    auto st = StateOf(p, false);
    auto a = st ? st->mail.ReadActor() : std::nullopt;
    Group* group = p ? p->GetGroup() : nullptr;
    if (!EncounterEnabled() || !MotorEnabled() || !p || !st || !a || !st->mail.Guarded() ||
        p->GetGUID().GetCounter() != r.body || !p->IsAlive() || !p->IsInWorld() || p->IsDuringRemoveFromWorld() ||
        !BotSession(p) || p->IsBeingTeleported() || p->InBattleground() || p->InBattlegroundQueue() ||
        p->GetTradeData() || !p->GetLootGUID().IsEmpty() || p->IsInFlight() ||
        a->boot != r.boot || a->boot != NativeBoot() || a->nativeGeneration != NativeOf(p) ||
        !p->GetMap() || !p->GetMap()->IsDungeon() || p->GetMapId() != r.map || p->GetInstanceId() != r.instance ||
        PhaseOf(p) != r.phase)
        return false;
    std::set<std::uint32_t> bodies;
    if (!GroupMatchesRoster(group, r, bodies))
        return false;
    Creature* target = FindCreatureByWire(p->GetMap(), r.targetGuid);
    if (!target || !target->IsAlive() || !target->IsInWorld() || target->IsPet() ||
        !target->GetOwnerGUID().IsEmpty() || !target->GetCharmerGUID().IsEmpty() ||
        target->GetEntry() != r.targetEntry || PhaseOf(target) != r.targetPhase || !p->InSamePhase(target) ||
        !p->IsHostileTo(target) || !p->IsValidAttackTarget(target) ||
        p->GetDistance(target) > kObserveRangeYards || !p->IsWithinLOSInMap(target))
        return false;
    Unit* victim = target->GetVictim();
    if (victim && (!victim->GetGUID().IsPlayer() ||
                   !bodies.count(static_cast<std::uint32_t>(victim->GetGUID().GetCounter()))))
        return false;
    if (p->GetVictim() && p->GetVictim() != target)
        return false;
    for (Unit* attacker : p->getAttackers())
        if (attacker != target)
            return false;
    return true;
}

bool ApproachReached(Player* p, Creature* target, Encounter::Request const& r)
{
    for (auto const& m : r.roster)
        if (m.body == r.body)
            return m.role == Content::kRoleHealer
                ? p->GetDistance(target) <= kHealerApproachYards
                : p->IsWithinMeleeRange(target);
    return true;
}

void UpdateApproachMovement(Unit* unit)
{
    Player* p = unit ? unit->ToPlayer() : nullptr;
    auto st = StateOf(p, false);
    if (!p || !st)
        return;
    auto action = st->mail.ReadApproach();
    if (!action || !action->executing)
        return;
    auto v = st->mail.Read();
    auto a = st->mail.ReadActor();
    Creature* target = (v && p->GetMap()) ? FindCreatureByWire(p->GetMap(), v->request.targetGuid) : nullptr;
    bool valid = EncounterEnabled() && MotorEnabled() && v && a && target && p->IsAlive() && p->IsInWorld() &&
                 !p->IsDuringRemoveFromWorld() && BotSession(p) && !p->IsBeingTeleported() &&
                 !p->IsNonMeleeSpellCast(false) && !p->HasUnitState(UNIT_STATE_NOT_MOVE) &&
                 !p->InBattleground() && !p->InBattlegroundQueue() && !p->GetTradeData() &&
                 p->GetLootGUID().IsEmpty() && !p->IsInFlight() &&
                 a->nativeGeneration == NativeOf(p) && a->boot == NativeBoot() &&
                 p->GetMap()->IsDungeon() && p->GetMapId() == v->request.map &&
                 p->GetInstanceId() == v->request.instance && PhaseOf(p) == v->request.phase &&
                 target->IsInWorld() && target->IsAlive() && !target->IsPet() &&
                 target->GetOwnerGUID().IsEmpty() && target->GetCharmerGUID().IsEmpty() &&
                 p->GetMap() == target->GetMap() && p->InSamePhase(target) &&
                 PhaseOf(target) == v->request.targetPhase && target->GetEntry() == v->request.targetEntry &&
                 p->IsHostileTo(target) && p->IsValidAttackTarget(target) &&
                 p->GetDistance(target) <= kObserveRangeYards && p->IsWithinLOSInMap(target);
    if (valid)
    {
        std::set<std::uint32_t> bodies;
        if (!GroupMatchesRoster(p->GetGroup(), v->request, bodies))
            valid = false;
        Unit* victim = target->GetVictim();
        if (victim && (!victim->GetGUID().IsPlayer() ||
                       !bodies.count(static_cast<std::uint32_t>(victim->GetGUID().GetCounter()))))
            valid = false;
        if (p->GetVictim() && p->GetVictim() != target)
            valid = false;
        for (Unit* attacker : p->getAttackers())
            if (attacker != target)
                valid = false;
    }
    if (!valid || ApproachReached(p, target, v->request) ||
        !st->mail.ApproachCurrent(v->request, Now(), NativeGate()))
    {
        p->GetMotionMaster()->Clear();
        p->StopMoving();
        st->mail.FinishApproach();
    }
}

Player* GuardedOwner(WorldObject* obj)
{
    Unit* unit = obj ? obj->ToUnit() : nullptr;
    Player* p = unit ? unit->GetCharmerOrOwnerPlayerOrPlayerItself() : nullptr;
    if (!p || !EncounterEnabled() || !p->GetMap() || !p->GetMap()->IsDungeon() ||
        p->GetMapId() != Content::kDungeonMap)
        return nullptr;
    auto st = StateOf(p, false);
    return (st && st->mail.Guarded()) ? p : nullptr;
}

bool AllowsMeleeImpact(Unit* attacker, Unit* target)
{
    Player* p = GuardedOwner(attacker);
    if (!p)
        return true;
    auto st = StateOf(p, false);
    auto v = st ? st->mail.Read() : std::nullopt;
    auto a = st ? st->mail.ReadActor() : std::nullopt;
    Creature* creature = target ? target->ToCreature() : nullptr;
    if (attacker != p || !creature || !v || !a || !creature->IsAlive() ||
        !p->IsAlive() || !p->IsInWorld() || p->IsBeingTeleported() || p->IsNonMeleeSpellCast(false) ||
        creature->IsPet() || !creature->GetOwnerGUID().IsEmpty() || !creature->GetCharmerGUID().IsEmpty() ||
        !p->IsHostileTo(creature) || p->GetTradeData() || !p->GetLootGUID().IsEmpty() || p->IsInFlight() ||
        a->nativeGeneration != NativeOf(p) || a->boot != NativeBoot() ||
        p->GetMap() != creature->GetMap() || !p->InSamePhase(creature) ||
        p->GetInstanceId() != v->request.instance || PhaseOf(p) != v->request.phase ||
        PhaseOf(creature) != v->request.targetPhase || CreatureWireGuid(creature) != v->request.targetGuid ||
        creature->GetEntry() != v->request.targetEntry || !p->IsValidAttackTarget(creature) ||
        !p->IsWithinMeleeRange(creature) || !p->IsWithinLOSInMap(creature))
        return false;
    std::set<std::uint32_t> bodies;
    if (!GroupMatchesRoster(p->GetGroup(), v->request, bodies))
        return false;
    return st->mail.MeleeImpact(v->request, Now(), NativeGate());
}

bool HasAffordableSpellPower(Player const* p, SpellInfo const* info, bool checkCurrentPower)
{
    std::vector<SpellPowerCost> const costs = info->CalcPowerCost(p, info->GetSchoolMask());
    for (SpellPowerCost const& c : costs)
    {
        if (c.Power < POWER_MANA || c.Power >= MAX_POWERS)
            return false;
        if (checkCurrentPower && c.Amount > static_cast<std::int32_t>(p->GetPower(c.Power)))
            return false;
    }
    return true;
}

// Direct single-unit learned class damage/heal spell only (no passives, channels, auras, AoE, items or GO effects).
bool DirectLearnedSpell(Player const* p, SpellInfo const* info, bool heal)
{
    if (!p || !info || info->IsPassive() || info->IsChanneled() || info->CalcCastTime() > 5000 ||
        !p->HasSpell(info->Id) || !HasAffordableSpellPower(p, info, false))
        return false;
    auto const& spellMap = p->GetSpellMap();
    auto it = spellMap.find(info->Id);
    if (it == spellMap.end() || !it->second.active || it->second.disabled ||
        it->second.state == PLAYERSPELL_REMOVED)
        return false;
    bool useful = false;
    for (SpellEffectInfo const& e : info->GetEffects())
    {
        if (!e.IsEffect())
            continue;
        if (e.Effect != (heal ? SPELL_EFFECT_HEAL : SPELL_EFFECT_SCHOOL_DAMAGE) ||
            e.TargetB.GetTarget() != Targets(0))
            return false;
        Targets const target = e.TargetA.GetTarget();
        if (target != (heal ? TARGET_UNIT_TARGET_ALLY : TARGET_UNIT_TARGET_ENEMY) &&
            target != TARGET_UNIT_TARGET_ANY)
            return false;
        useful = true;
    }
    return useful;
}

Unit* CastRecipient(Player* p, Encounter::Request const& r, std::uint64_t guid, bool heal)
{
    if (!p || !p->GetMap())
        return nullptr;
    if (!heal)
        return guid == r.targetGuid ? FindCreatureByWire(p->GetMap(), guid) : nullptr;
    for (auto const& m : r.roster)
    {
        if (guid == m.body)
        {
            Player* peer = nullptr;
            unsigned scanned = 0;
            Group* group = p->GetGroup();
            if (!group)
                return nullptr;
            for (GroupReference const& itr : group->GetMembers())
            {
                if (++scanned > 5)
                    return nullptr;
                Player* member = itr.GetSource();
                if (member && member->GetGUID().GetCounter() == guid && member->GetMap() == p->GetMap())
                    peer = member;
            }
            auto peerState = StateOf(peer, false);
            auto a = peerState ? peerState->mail.ReadActor() : std::nullopt;
            if (!peer || !a || !peer->IsAlive() || !peer->IsInWorld() || peer->GetMap() != p->GetMap() ||
                !p->InSamePhase(peer) || peer->GetGroup() != p->GetGroup() || !p->IsFriendlyTo(peer) ||
                NativeOf(peer) != m.nativeGeneration || a->boot != r.boot ||
                a->nativeGeneration != m.nativeGeneration || a->actorGeneration != m.actorGeneration)
                return nullptr;
            return peer;
        }
    }
    return nullptr;
}

Player* EncounterSpellOwner(WorldObject* obj)
{
    Unit* unit = obj ? obj->ToUnit() : nullptr;
    Player* p = unit ? unit->GetCharmerOrOwnerPlayerOrPlayerItself() : nullptr;
    if (!p)
        return nullptr;
    if (GuardedOwner(unit))
        return p;
    auto st = StateOf(p, false);
    auto c = st ? st->mail.ReadCast() : std::nullopt;
    return (c && c->executing) ? p : nullptr;
}

bool AllowsSpellCastInternal(WorldObject* caster, SpellInfo const* info, std::string const& id,
                             ObjectGuid const& targetGuid, bool isTriggered)
{
    Player* p = EncounterSpellOwner(caster);
    if (!p && id.empty())
        return true;
    if (p && isTriggered)
        return false;
    if (!p)
        p = caster ? caster->ToPlayer() : nullptr;
    auto st = StateOf(p, false);
    auto v = st ? st->mail.Read() : std::nullopt;
    auto c = st ? st->mail.ReadCast() : std::nullopt;
    if (!p || caster != p || !st || !v || !c || !info ||
        !CurrentEncounterScope(p, v->request) || !DirectLearnedSpell(p, info, c->heal))
        return false;
    std::uint64_t const recipient = SpellTargetWireGuid(targetGuid, c->heal);
    if (!recipient)
        return false;
    Unit* target = CastRecipient(p, v->request, recipient, c->heal);
    return target && p->IsWithinLOSInMap(target) &&
           p->GetDistance(target) <= info->GetMaxRange(c->heal, p) &&
           st->mail.CastCurrent(v->request, id, info->Id, recipient, Now(), NativeGate());
}

bool BoundOwnedCast(Player* p)
{
    auto st = StateOf(p, false);
    auto c = st ? st->mail.ReadCast() : std::nullopt;
    Spell* spell = p ? p->GetCurrentSpell(CURRENT_GENERIC_SPELL) : nullptr;
    if (!c || !spell || spell->GetSoulDungeonCastAction() != c->id || spell->GetSpellInfo()->Id != c->spell)
        return false;
    return AllowsSpellCastInternal(p, spell->GetSpellInfo(), c->id, spell->m_targets.GetUnitTargetGUID(),
                                   spell->IsTriggered());
}

void UpdateCastAction(Unit* unit)
{
    Player* p = unit ? unit->ToPlayer() : nullptr;
    auto st = StateOf(p, false);
    if (!p || !st)
        return;
    auto c = st->mail.ReadCast();
    if (!c || !c->executing)
        return;
    if (c->completion && c->completion->load(std::memory_order_acquire) != 0)
    {
        st->mail.FinishCast(c->id);
        return;
    }
    SpellInfo const* info = sSpellMgr->GetSpellInfo(c->spell, p->GetMap() ? p->GetMap()->GetDifficultyID() : DIFFICULTY_NONE);
    ObjectGuid const targetGuid = c->heal
        ? ObjectGuid::Create<HighGuid::Player>(c->recipient)
        : CreatureGuidFromWire(p->GetMapId(), c->recipient);
    if (!AllowsSpellCastInternal(p, info, c->id, targetGuid, false))
    {
        Spell* spell = p->GetCurrentSpell(CURRENT_GENERIC_SPELL);
        if (spell && spell->GetSoulDungeonCastAction() == c->id)
            p->InterruptNonMeleeSpells(false, c->spell);
        st->mail.FinishCast(c->id);
    }
}

std::optional<Encounter::Mailbox::CastOffer> ObserveCastOffer(Player* p, Encounter::Request const& r)
{
    if (!CurrentEncounterScope(p, r) || !NativeGate().Allows(r, Now()) || p->IsNonMeleeSpellCast(false))
        return std::nullopt;
    std::uint32_t role = 0;
    for (auto const& m : r.roster)
        if (m.body == r.body)
            role = m.role;
    bool const heal = role == Content::kRoleHealer;
    Unit* recipient = CastRecipient(p, r, r.targetGuid, false);
    std::uint64_t recipientWire = r.targetGuid;
    if (heal)
    {
        recipient = nullptr;
        recipientWire = 0;
        float lowest = 80.0f;
        for (auto const& m : r.roster)
        {
            Unit* peer = CastRecipient(p, r, m.body, true);
            if (peer && peer->GetHealthPct() < lowest)
            {
                lowest = peer->GetHealthPct();
                recipient = peer;
                recipientWire = m.body;
            }
        }
    }
    if (!recipient || !recipientWire)
        return std::nullopt;
    Difficulty const diff = p->GetMap() ? p->GetMap()->GetDifficultyID() : DIFFICULTY_NONE;
    std::uint32_t chosen = 0;
    unsigned scanned = 0;
    for (auto const& [spellId, _] : p->GetSpellMap())
    {
        if (++scanned > 512)
            return std::nullopt;
        SpellInfo const* info = sSpellMgr->GetSpellInfo(spellId, diff);
        if (!DirectLearnedSpell(p, info, heal) ||
            p->GetSpellHistory()->HasCooldown(info) || !p->GetSpellHistory()->IsReady(info) ||
            !p->IsWithinLOSInMap(recipient) || p->GetDistance(recipient) > info->GetMaxRange(heal, p) ||
            !HasAffordableSpellPower(p, info, true))
            continue;
        if (spellId > chosen)
            chosen = spellId;
    }
    if (!chosen)
        return std::nullopt;
    return Encounter::Mailbox::CastOffer{ chosen, recipientWire, Now(), heal };
}

void DriveCast(Player* p, Encounter::Request const& r, Encounter::Snapshot const& snapshot)
{
    UpdateCastAction(p);
    auto st = StateOf(p, false);
    if (!st)
        return;
    auto c = st->mail.ReadCast();
    if (!c || c->spent)
        return;
    Difficulty const diff = p->GetMap() ? p->GetMap()->GetDifficultyID() : DIFFICULTY_NONE;
    SpellInfo const* info = sSpellMgr->GetSpellInfo(c->spell, diff);
    Unit* recipient = CastRecipient(p, r, c->recipient, c->heal);
    bool const learned = CurrentEncounterScope(p, r) && recipient && DirectLearnedSpell(p, info, c->heal) &&
                         !p->IsNonMeleeSpellCast(false) &&
                         !p->GetSpellHistory()->HasCooldown(info) && p->GetSpellHistory()->IsReady(info) &&
                         HasAffordableSpellPower(p, info, true) &&
                         p->IsWithinLOSInMap(recipient) &&
                         p->GetDistance(recipient) <= info->GetMaxRange(c->heal, p);
    if (!st->mail.BeginCast(r, snapshot, Now(), NativeGate(), learned))
        return;
    p->GetMotionMaster()->Clear();
    p->StopMoving();
    Spell* spell = new Spell(p, info, TRIGGERED_NONE);
    if (!spell->BindSoulDungeonCastAction(c->id) ||
        !st->mail.AttachCastCompletion(c->id, spell->ObserveAiSoulFinish()))
    {
        delete spell;
        st->mail.FinishCast(c->id);
        return;
    }
    SpellCastTargets targets;
    targets.SetUnitTarget(recipient);
    spell->prepare(targets);
}

bool AllowsEncounterDamage(Unit* caster, Unit* target, DamageEffectType kind, SpellInfo const* info)
{
    Player* p = EncounterSpellOwner(caster);
    if (!p)
        return true;
    auto st = StateOf(p, false);
    auto v = st ? st->mail.Read() : std::nullopt;
    if (kind == DIRECT_DAMAGE && !info)
        return v && CurrentEncounterScope(p, v->request) && AllowsMeleeImpact(caster, target);
    Creature* creature = target ? target->ToCreature() : nullptr;
    auto const targetWire = CreatureWireGuid(creature);
    return caster == p && creature && targetWire && st && v && kind == SPELL_DIRECT_DAMAGE && info &&
           CurrentEncounterScope(p, v->request) &&
           st->mail.CastEffectCurrent(v->request, info->Id, *targetWire, false, Now(), NativeGate());
}

bool AllowsEncounterHeal(Unit* caster, Unit* target)
{
    Player* p = EncounterSpellOwner(caster);
    if (!p)
        return true;
    auto st = StateOf(p, false);
    auto v = st ? st->mail.Read() : std::nullopt;
    Player* targetPlayer = target ? target->ToPlayer() : nullptr;
    std::uint64_t const recipient = targetPlayer ? targetPlayer->GetGUID().GetCounter() : 0ULL;
    return caster == p && targetPlayer && recipient && st && v &&
           CurrentEncounterScope(p, v->request) &&
           CastRecipient(p, v->request, recipient, true) == target &&
           st->mail.CastEffectCurrent(v->request, 0, recipient, true, Now(), NativeGate());
}

// In-flight kill witnesses keyed by monotonic token (Unit::DealDamage BeforeKill -> Unit::Kill -> AfterKill).
struct PendingKillWitness
{
    std::uint64_t      ownerGuid  = 0;
    ObjectGuid         victimGuid;
    Encounter::Request request;
    std::string        action;
    std::uint32_t      spellId    = 0;
    std::uint64_t      generation = 0;
};

std::mutex g_killWitnessMutex;
std::uint64_t g_nextKillToken = 1;
std::unordered_map<std::uint64_t, PendingKillWitness> g_killWitnesses;

class EncounterCoreObserver final : public AiSoulEncounterObserver
{
public:
    void OnUnitUpdate(Unit* unit) override
    {
        UpdateCastAction(unit);
        UpdateApproachMovement(unit);
    }

    bool AllowsMeleeSwing(Unit* attacker, Unit* victim, WeaponAttackType attType, bool extra) override
    {
        if (!GuardedOwner(attacker))
            return true;
        return attType == BASE_ATTACK && !extra && AllowsMeleeImpact(attacker, victim);
    }

    bool AllowsDamage(Unit* attacker, Unit* victim, DamageEffectType damageType, SpellInfo const* spellInfo) override
    {
        return AllowsEncounterDamage(attacker, victim, damageType, spellInfo);
    }

    bool AllowsHeal(Unit* healer, Unit* victim) override
    {
        return AllowsEncounterHeal(healer, victim);
    }

    uint64 BeforeKill(Unit* killer, Unit* victim, WeaponAttackType attackType,
                      SpellInfo const* spellInfo, Spell const* spell) override
    {
        Player* p = killer ? killer->ToPlayer() : nullptr;
        Creature* creature = victim ? victim->ToCreature() : nullptr;
        auto st = StateOf(p, false);
        auto view = st ? st->mail.Read() : std::nullopt;
        if (!p || !creature || !creature->IsAlive() || !st || !view ||
            CreatureWireGuid(creature) != view->request.targetGuid ||
            !CurrentEncounterScope(p, view->request))
            return 0;
        std::uint64_t const now = Now();
        std::string action;
        std::uint32_t spellId = 0;
        if (!spellInfo && !spell && attackType == BASE_ATTACK)
        {
            auto swing = st->mail.ReadMelee();
            if (!swing || !AllowsMeleeImpact(p, creature))
                return 0;
            action = swing->id;
        }
        else
        {
            auto cast = st->mail.ReadCast();
            if (!spellInfo || !spell || !cast || cast->heal ||
                spell->GetSoulDungeonCastAction() != cast->id ||
                !st->mail.CastEffectCurrent(view->request, spellInfo->Id, view->request.targetGuid, false, now, NativeGate()))
                return 0;
            action = cast->id;
            spellId = spellInfo->Id;
        }
        std::lock_guard<std::mutex> lk(g_killWitnessMutex);
        std::uint64_t const token = g_nextKillToken++;
        g_killWitnesses.emplace(token, PendingKillWitness{
            p->GetGUID().GetCounter(),
            creature->GetGUID(),
            view->request,
            std::move(action),
            spellId,
            NativeOf(p)
        });
        return token;
    }

    void AfterKill(uint64 token, Unit* killer, Unit* victim) override
    {
        PendingKillWitness w;
        {
            std::lock_guard<std::mutex> lk(g_killWitnessMutex);
            auto it = g_killWitnesses.find(token);
            if (it == g_killWitnesses.end())
                return;
            w = std::move(it->second);
            g_killWitnesses.erase(it);
        }
        Player* p = killer ? killer->ToPlayer() : nullptr;
        Creature* creature = victim ? victim->ToCreature() : nullptr;
        auto st = StateOf(p, false);
        if (!p || !creature || !st || !EncounterEnabled() || !MotorEnabled() ||
            p->GetGUID().GetCounter() != w.ownerGuid || creature->GetGUID() != w.victimGuid ||
            !p->IsAlive() || !p->IsInWorld() || creature->IsAlive() || !creature->IsInWorld() ||
            p->GetMap() != creature->GetMap() || NativeBoot() != w.request.boot ||
            NativeOf(p) != w.generation || !p->GetGroup() ||
            p->GetGroup()->GetGUID().GetCounter() != w.request.group ||
            p->GetGroup()->GetMembersCount() != 5 || p->GetMapId() != w.request.map ||
            p->GetInstanceId() != w.request.instance || PhaseOf(p) != w.request.phase ||
            PhaseOf(creature) != w.request.targetPhase || CreatureWireGuid(creature) != w.request.targetGuid)
            return;
        st->mail.RecordNativeDefeat(w.request, w.action, w.spellId, true, Now(), NativeGate());
    }

    bool AllowsSpellCast(WorldObject* caster, SpellInfo const* spellInfo, std::string const& actionId,
                         ObjectGuid targetGuid, bool isTriggered) override
    {
        return AllowsSpellCastInternal(caster, spellInfo, actionId, targetGuid, isTriggered);
    }

    bool BlocksNonUnitSpellTarget(WorldObject* caster) override
    {
        return GuardedOwner(caster) != nullptr;
    }

    uint64 BeginCastImpact(WorldObject* caster, SpellInfo const* spellInfo, std::string const& actionId,
                           ObjectGuid targetGuid, bool isTriggered) override
    {
        Player* p = EncounterSpellOwner(caster);
        if (!p && actionId.empty())
            return 1; // unguarded unit: pass through
        if (!AllowsSpellCastInternal(caster, spellInfo, actionId, targetGuid, isTriggered))
            return 0;
        if (!p)
            p = caster ? caster->ToPlayer() : nullptr;
        auto st = StateOf(p, false);
        auto v = st ? st->mail.Read() : std::nullopt;
        auto c = st ? st->mail.ReadCast() : std::nullopt;
        if (!st || !v || !c || !spellInfo)
            return 0;
        std::uint64_t const recipient = SpellTargetWireGuid(targetGuid, c->heal);
        if (!recipient || !st->mail.BeginCastImpact(v->request, actionId, spellInfo->Id, recipient, Now(), NativeGate()))
            return 0;
        return 2; // guarded cast impact active; EndCastImpact required
    }

    void EndCastImpact(uint64 token, WorldObject* caster, std::string const& actionId) override
    {
        if (token <= 1 || actionId.empty())
            return;
        Player* p = caster ? caster->ToPlayer() : nullptr;
        if (!p)
            p = EncounterSpellOwner(caster);
        if (auto st = StateOf(p, false))
            st->mail.EndCastImpact(actionId);
    }
};

EncounterCoreObserver g_encounterObserver;

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
bool DungeonBotHold(std::uint64_t botGuidLow, std::uint32_t mapId)
{
    return mapId == Content::kDungeonMap &&
           botGuidLow <= 0xffffffffULL &&
           EncounterEnabled() &&
           SelectedBody(static_cast<std::uint32_t>(botGuidLow));
}
#endif

// ---------- F9 OwnSnapshot & EncounterPulse (AiMmoDungeonEncounterNative.h) ----------------------

Encounter::Snapshot OwnSnapshot(Player* p, Encounter::Request const& r, Encounter::Mailbox::Actor const& actor,
                                BodyEncounterState const& st)
{
    Encounter::Snapshot s;
    Group* group = p ? p->GetGroup() : nullptr;
    if (!EncounterEnabled() || !p || !WorldBot(p) || !p->IsInWorld() || p->IsDuringRemoveFromWorld() ||
        !p->IsAlive() || (p->IsNonMeleeSpellCast(false) && !BoundOwnedCast(p)) ||
        p->InBattleground() || p->InBattlegroundQueue() || p->GetTradeData() ||
        !p->GetLootGUID().IsEmpty() || p->IsInFlight() || p->IsBeingTeleported() ||
        !p->GetMap() || !p->GetMap()->IsDungeon() || p->GetMapId() != Content::kDungeonMap ||
        !p->GetInstanceId() || !ValidSoulDungeonGroup(group) ||
        !SelectedBody(static_cast<std::uint32_t>(p->GetGUID().GetCounter())) ||
        NativeBoot() != r.boot)
        return s;
    std::set<std::uint32_t> bodies;
    for (Group::MemberSlot const& member : group->GetMemberSlots())
    {
        if (!member.guid.IsPlayer())
            return s;
        std::uint32_t const id = static_cast<std::uint32_t>(member.guid.GetCounter());
        if (!SelectedBody(id) || !bodies.insert(id).second)
            return s;
    }
    if (bodies.size() != 5 || !bodies.count(static_cast<std::uint32_t>(p->GetGUID().GetCounter())))
        return s;
    Creature* target = FindCreatureByWire(p->GetMap(), r.targetGuid);
    auto const targetWire = CreatureWireGuid(target);
    if (!target || !targetWire || !target->IsInWorld() || !target->IsAlive() || target->IsPet() ||
        !target->GetOwnerGUID().IsEmpty() || !target->GetCharmerGUID().IsEmpty() ||
        target->GetMap() != p->GetMap() || !p->InSamePhase(target) ||
        !p->IsHostileTo(target) || !p->IsValidAttackTarget(target) ||
        p->GetDistance(target) > kObserveRangeYards || !p->IsWithinLOSInMap(target))
        return s;
    Unit* victim = target->GetVictim();
    if (victim && (!victim->GetGUID().IsPlayer() ||
                   !bodies.count(static_cast<std::uint32_t>(victim->GetGUID().GetCounter()))))
        return s;
    if (p->IsInCombat())
    {
        auto view = st.mail.Read();
        if (!view || view->phase != "consumed" || view->cancel || !Encounter::Exact(view->request, r))
            return s;
        if (p->GetVictim() && p->GetVictim() != target)
            return s;
        for (Unit* attacker : p->getAttackers())
            if (attacker != target)
                return s;
    }
    if (SoulHeldByOther(p->GetGUID().GetCounter(), st.EncounterHold()))
        return s;
    if (auto lootView = st.loot.Read())
        if (lootView->phase == "pending" || lootView->phase == "executing")
            return s;
    s.body             = static_cast<std::uint32_t>(p->GetGUID().GetCounter());
    s.nativeGeneration = NativeOf(p);
    s.actorGeneration  = actor.actorGeneration;
    s.boot             = NativeBoot();
    s.role             = Dungeon::NativeRole(p);
    s.map              = p->GetMapId();
    s.instance         = p->GetInstanceId();
    s.group            = static_cast<std::uint32_t>(group->GetGUID().GetCounter());
    s.phase            = PhaseOf(p);
    s.targetPhase      = PhaseOf(target);
    s.targetEntry      = target->GetEntry();
    s.targetGuid       = *targetWire;
    std::copy(bodies.begin(), bodies.end(), s.roster.begin());
    s.ready            = true;
    return s;
}

// ---------- F10 LootScope & LootPulse (AiMmoDungeonLootNative.h) ---------------------------------

Creature* LootScope(Player* p, LootSys::Request const& r, BodyEncounterState const& st, bool opened = false)
{
    std::uint64_t const now = Now();
    if (!LootEnabled() || !p || !WorldBot(p) || !LootSys::Valid(r, now, &SelectedBody) ||
        p->GetGUID().GetCounter() != r.body || NativeOf(p) != r.nativeGeneration ||
        NativeBoot() != r.boot || !p->IsAlive() || !p->IsInWorld() || p->IsDuringRemoveFromWorld() ||
        p->IsBeingTeleported() || p->IsInFlight() || p->GetTradeData() || p->IsInCombat() ||
        p->IsNonMeleeSpellCast(false) || p->InBattleground() || p->InBattlegroundQueue() ||
        !p->GetMap() || !p->GetMap()->IsDungeon() || p->GetMapId() != r.map ||
        p->GetInstanceId() != r.instance || PhaseOf(p) != r.phase ||
        SoulHeldByOther(p->GetGUID().GetCounter(), st.LootHold()))
        return nullptr;
    Creature* corpse = FindCreatureByWire(p->GetMap(), r.target);
    if (!corpse || corpse->IsAlive() || !corpse->IsInWorld() || corpse->GetEntry() != r.entry ||
        PhaseOf(corpse) != r.targetPhase || !p->InSamePhase(corpse) || corpse->IsPet() ||
        !corpse->GetOwnerGUID().IsEmpty() || !corpse->GetCharmerGUID().IsEmpty())
        return nullptr;
    if (opened ? (p->GetLootGUID() != corpse->GetGUID()) : !p->GetLootGUID().IsEmpty())
        return nullptr;
    if (opened)
    {
        auto permission = st.loot.Read();
        if (!permission || !(permission->request == r) || permission->phase != "executing")
            return nullptr;
    }
    auto actor = st.mail.ReadActor();
    auto defeat = st.mail.ReadNativeDefeat();
    if (!actor || !defeat || actor->boot != r.boot || actor->nativeGeneration != r.nativeGeneration ||
        actor->actorGeneration != r.actorGeneration || defeat->action != r.action || defeat->observed != r.defeatAt)
        return nullptr;
    auto const& origin = defeat->request;
    if (origin.boot != r.boot || origin.body != r.body || origin.run != r.encounter ||
        origin.dispatch != r.dispatch || origin.map != r.map || origin.instance != r.instance ||
        origin.group != r.group || origin.phase != r.phase || origin.targetPhase != r.targetPhase ||
        origin.targetGuid != r.target || origin.targetEntry != r.entry)
        return nullptr;
    bool own = false;
    for (unsigned i = 0; i < 5; ++i)
    {
        auto const& m = origin.roster[i];
        if (m.body != r.roster[i])
            return nullptr;
        if (m.body == r.body)
            own = m.lease == r.defeatLease && m.nativeGeneration == r.nativeGeneration &&
                  m.actorGeneration == r.actorGeneration;
    }
    Group* group = p->GetGroup();
    if (!own || !ValidSoulDungeonGroup(group) || group->GetGUID().GetCounter() != r.group ||
        static_cast<std::uint32_t>(group->GetLootMethod()) != r.method)
        return nullptr;
    std::set<std::uint32_t> bodies;
    for (Group::MemberSlot const& m : group->GetMemberSlots())
    {
        if (!m.guid.IsPlayer() || !bodies.insert(static_cast<std::uint32_t>(m.guid.GetCounter())).second)
            return nullptr;
    }
    unsigned idx = 0;
    for (std::uint32_t body : bodies)
        if (idx >= 5 || r.roster[idx++] != body)
            return nullptr;
    if (idx != 5)
        return nullptr;
    if (!p->isAllowedToLoot(corpse) || p->GetDistance(corpse) > kLootRangeYards || !p->IsWithinLOSInMap(corpse))
        return nullptr;
    Loot* loot = opened ? p->GetLootByWorldObjectGUID(corpse->GetGUID()) : corpse->GetLootForPlayer(p);
    if (!loot || r.slot >= loot->items.size() ||
        (loot->loot_type != LOOT_NONE && loot->loot_type != LOOT_CORPSE && loot->loot_type != LOOT_CORPSE_PERSONAL))
        return nullptr;
    LootItem const& item = loot->items[r.slot];
    if (item.is_looted || item.freeforall || item.needs_quest || item.is_blocked ||
        item.type != LootItemType::Item || item.itemid != r.item || item.count != r.count ||
        !item.HasAllowedLooter(p->GetGUID()) || !item.AllowedForPlayer(p, loot) ||
        (!item.rollWinnerGUID.IsEmpty() && item.rollWinnerGUID != p->GetGUID()))
        return nullptr;
    return corpse;
}

bool LootPulse(Player* p, BodyEncounterState& st)
{
    auto view = st.loot.Read();
    if (!view || view->phase != "pending")
        return false;
    LootSys::Request const r = view->request;
    std::uint64_t const now = Now();
    bool const ready = LootScope(p, r, st, false) != nullptr;
    if (!st.loot.Begin(r, now, ready, [now](LootSys::Request const& exact) {
            return ReserveLootOnce(exact, now);
        }))
        return true;
    if (!LootSys::PersistedCurrent(r) || !LootScope(p, r, st, false))
    {
        st.loot.Finish(r, Now(), "native_consent_or_transport_uncertain");
        return true;
    }
    p->StopMoving();
    p->GetMotionMaster()->Clear();
    auto permission = st.loot.Read();
    Creature* corpse = LootScope(p, r, st, false);
    if (permission && permission->request == r && permission->phase == "executing" && corpse)
    {
        if (Loot* loot = corpse->GetLootForPlayer(p))
            p->SendLoot(*loot, false);
    }
    if (Creature* openCorpse = LootScope(p, r, st, true))
    {
        if (LootSys::PersistedCurrent(r) && LootScope(p, r, st, true))
        {
            if (Loot* openLoot = p->GetLootByWorldObjectGUID(openCorpse->GetGUID());
                openLoot && r.slot < openLoot->items.size())
            {
                g_custody.corpse     = openCorpse->GetGUID();
                g_custody.targetWire = r.target;
                g_custody.slot       = r.slot;
                g_custody.item       = openLoot->items[r.slot].itemid;
                g_custody.count      = openLoot->items[r.slot].count;
                g_custody.guid.store(p->GetGUID().GetCounter(), std::memory_order_release);
                WorldPackets::Loot::LootItem packet{ WorldPacket(CMSG_LOOT_ITEM) };
                packet.Loot.push_back(WorldPackets::Loot::LootRequest{
                    openLoot->GetGUID(), static_cast<std::uint8_t>(r.slot) });
                p->GetSession()->HandleAutostoreLootItemOpcode(packet);
                g_custody.guid.store(0, std::memory_order_release);
            }
        }
        else
        {
            st.loot.Finish(r, Now(), "native_consent_or_transport_uncertain");
        }
    }
    if (Creature* c = FindCreatureByWire(p->GetMap(), r.target))
    {
        if (p->GetLootGUID() == c->GetGUID())
            if (Loot* cur = p->GetLootByWorldObjectGUID(c->GetGUID()))
                p->GetSession()->DoLootRelease(cur);
    }
    st.loot.Finish(r, Now(), "native_slot_attempt_without_custody");
    return true;
}

void EncounterPulse(Player* p)
{
    if (!p || !SelectedBody(static_cast<std::uint32_t>(p->GetGUID().GetCounter())) || !WorldBot(p) || !p->IsInWorld())
        return;
    auto st = StateOf(p, EncounterEnabled());
    if (!st)
        return;
    if (LootPulse(p, *st))
        return;
    Group* group = p->GetGroup();
    st->mail.SetGuarded(EncounterEnabled() && ValidSoulDungeonGroup(group));
    auto view = st->mail.Read();
    auto actor = st->mail.ReadActor();
    if (!view || !actor)
        return;
    Encounter::Snapshot const snapshot = OwnSnapshot(p, view->request, *actor, *st);
    NativeGate().BindBoot(view->request.boot);
    st->mail.Advance(snapshot, Now(), NativeGate(), &SelectedBody,
                     [](Encounter::Request const& r, Encounter::Member const& own) {
                         return ReserveEncounterOnce(r, own, Now());
                     });
    Creature* target = p->GetMap() ? FindCreatureByWire(p->GetMap(), view->request.targetGuid) : nullptr;
    DriveCast(p, view->request, snapshot);
    st->mail.PublishCastOffer(ObserveCastOffer(p, view->request));
    UpdateApproachMovement(p);
    if (MotorEnabled() && target && !ApproachReached(p, target, view->request) &&
        !p->HasUnitState(UNIT_STATE_NOT_MOVE) &&
        st->mail.BeginApproach(view->request, snapshot, Now(), NativeGate()))
    {
        p->GetMotionMaster()->Clear();
        p->StopMoving();
        PathGenerator path(p);
        if (path.CalculatePath(target->GetPositionX(), target->GetPositionY(), target->GetPositionZ(), false) &&
            path.GetPathType() == PATHFIND_NORMAL && path.GetPath().size() >= 2)
        {
            UpdateApproachMovement(p);
            if (st->mail.ApproachCurrent(view->request, Now(), NativeGate()))
            {
                Movement::MoveSplineInit move(p);
                move.MovebyPath(path.GetPath());
                move.SetWalk(false);
                move.Launch();
            }
        }
        else
        {
            st->mail.FailApproach(view->request, Now(), [](Encounter::Request const& r) {
                NativeGate().Withdraw(r);
            });
        }
    }
    if (MotorEnabled() && target && p->IsWithinMeleeRange(target) && p->isAttackReady(BASE_ATTACK) &&
        st->mail.BeginMelee(view->request, snapshot, Now(), NativeGate()))
    {
        if (p->Attack(target, true))
        {
            p->AttackerStateUpdate(target, BASE_ATTACK);
            p->resetAttackTimer(BASE_ATTACK);
            p->AttackStop();
        }
        st->mail.FinishMelee();
    }
}

void Tick(std::uint64_t /*nowMs*/)
{
    if (!EncounterEnabled())
        return;
    for (std::uint64_t guid : Adapter::Instance().CohortGuids())
    {
        if (guid > 0xffffffffULL || !SelectedBody(static_cast<std::uint32_t>(guid)))
            continue;
        if (Player* p = Adapter::Instance().FindPlayer(guid))
            EncounterPulse(p);
    }
}

// ---------- JSON serialization helpers for F9 & F10 readers --------------------------------------

bool WriteLootObservationObject(Writer& w, Player* p, BodyEncounterState& st,
                                Encounter::Mailbox::NativeDefeat const& defeat)
{
    auto const& r = defeat.request;
    std::uint64_t const now = Now();
    Group* group = p ? p->GetGroup() : nullptr;
    Map* map = p ? p->GetMap() : nullptr;
    auto actor = st.mail.ReadActor();
    Encounter::Member const* own = Encounter::Mailbox::Owner(r);
    if (!LootEnabled() || now < defeat.observed || now - defeat.observed > 30000 ||
        !actor || !own || p->GetGUID().GetCounter() != r.body || actor->boot != r.boot ||
        actor->nativeGeneration != NativeOf(p) || actor->nativeGeneration != own->nativeGeneration ||
        actor->actorGeneration != own->actorGeneration || NativeBoot() != r.boot ||
        !p->IsAlive() || !p->IsInWorld() || p->IsDuringRemoveFromWorld() || p->IsBeingTeleported() ||
        p->IsInFlight() || p->GetTradeData() || !p->GetLootGUID().IsEmpty() || !WorldBot(p) ||
        !map || !map->IsDungeon() || p->GetMapId() != r.map || p->GetInstanceId() != r.instance ||
        PhaseOf(p) != r.phase || !ValidSoulDungeonGroup(group))
        return false;
    std::set<std::uint32_t> bodies;
    if (!GroupMatchesRoster(group, r, bodies))
        return false;
    Creature* corpse = FindCreatureByWire(map, r.targetGuid);
    if (!corpse || corpse->IsAlive() || !corpse->IsInWorld() || corpse->GetEntry() != r.targetEntry ||
        PhaseOf(corpse) != r.targetPhase || !p->InSamePhase(corpse) || corpse->IsPet() ||
        !corpse->GetOwnerGUID().IsEmpty() || !corpse->GetCharmerGUID().IsEmpty() ||
        p->GetDistance(corpse) > kObserveRangeYards || !p->IsWithinLOSInMap(corpse))
        return false;

    Loot const* loot = corpse->GetLootForPlayer(p);
    w.StartObject();
    w.Key("evidence_source"); w.String("native_attributed_corpse_loot");
    w.Key("defeat_action_id"); w.String(defeat.action.c_str());
    w.Key("target_guid");
    std::string const targetHex = Transport::FormatHexGuid(r.targetGuid);
    w.String(targetHex.c_str());
    w.Key("target_entry"); w.Uint(r.targetEntry);
    w.Key("observed_at_ms"); w.Uint64(now);
    w.Key("map_id"); w.Uint(r.map);
    w.Key("instance_id"); w.Uint(r.instance);
    w.Key("group_guid"); w.Uint(r.group);
    w.Key("phase_mask"); w.Uint(r.phase);
    w.Key("target_phase_mask"); w.Uint(r.targetPhase);
    w.Key("loot_method"); w.Uint(static_cast<std::uint32_t>(group->GetLootMethod()));
    w.Key("distance_yards"); w.Double(p->GetDistance(corpse));
    w.Key("native_loot_allowed"); w.Bool(p->isAllowedToLoot(corpse));
    w.Key("copper_available"); w.Uint64(loot ? loot->gold : 0u);
    w.Key("actor_in_combat"); w.Bool(p->IsInCombat());
    w.Key("execution_available"); w.Bool(false);
    w.Key("custody_observed"); w.Bool(false);
    w.Key("inventory_capacity_verified"); w.Bool(false);
    w.Key("items");
    w.StartArray();
    if (loot)
    {
        for (unsigned slot = 0; slot < loot->items.size() && slot < 16; ++slot)
        {
            LootItem const& item = loot->items[slot];
            if (item.is_looted || item.freeforall || item.needs_quest ||
                item.type != LootItemType::Item || !item.count ||
                !item.HasAllowedLooter(p->GetGUID()) || !item.AllowedForPlayer(p, loot))
                continue;
            w.StartObject();
            w.Key("slot"); w.Uint(slot);
            w.Key("item_id"); w.Uint(item.itemid);
            w.Key("count"); w.Uint(item.count);
            w.Key("blocked_by_native_distribution"); w.Bool(item.is_blocked);
            w.EndObject();
        }
    }
    w.EndArray();
    w.EndObject();
    return true;
}

bool EligibleEncounterTarget(Player* p, Creature* target, std::set<std::uint32_t> const& roster)
{
    if (!p || !target || !target->IsInWorld() || !target->IsAlive() || target->IsPet() ||
        !target->GetOwnerGUID().IsEmpty() || !target->GetCharmerGUID().IsEmpty() ||
        target->GetMap() != p->GetMap() || !p->InSamePhase(target) ||
        !p->IsHostileTo(target) || !p->IsValidAttackTarget(target) ||
        p->GetDistance(target) > kObserveRangeYards || !p->IsWithinLOSInMap(target) ||
        !CreatureWireGuid(target).has_value() || !target->GetEntry() || !PhaseOf(target))
        return false;
    Unit* victim = target->GetVictim();
    if (victim && (!victim->GetGUID().IsPlayer() ||
                   !roster.count(static_cast<std::uint32_t>(victim->GetGUID().GetCounter()))))
        return false;
    return true;
}

bool WriteEncounterObservation(Writer& w, Player* p, std::uint32_t actorGeneration,
                               std::optional<std::string> const& expectedGuidHex)
{
    Group* group = p ? p->GetGroup() : nullptr;
    std::uint32_t const role = Dungeon::NativeRole(p);
    if (!EncounterEnabled() || !p || !WorldBot(p) || !p->IsInWorld() || p->IsDuringRemoveFromWorld() ||
        p->IsBeingTeleported() || !p->IsAlive() || p->IsInCombat() || p->IsNonMeleeSpellCast(false) ||
        p->InBattleground() || p->InBattlegroundQueue() || p->GetTradeData() ||
        !p->GetLootGUID().IsEmpty() || p->IsInFlight() ||
        (role != Content::kRoleTank && role != Content::kRoleHealer && role != Content::kRoleDamage) ||
        !p->GetMap() || !p->GetMap()->IsDungeon() || p->GetMapId() != Content::kDungeonMap ||
        !p->GetInstanceId() || !ValidSoulDungeonGroup(group) || !NativeOf(p) ||
        SoulHeldByOther(p->GetGUID().GetCounter(), {}))
        return false;
    std::set<std::uint32_t> roster;
    for (Group::MemberSlot const& member : group->GetMemberSlots())
    {
        if (!member.guid.IsPlayer())
            return false;
        std::uint32_t const id = static_cast<std::uint32_t>(member.guid.GetCounter());
        if (!SelectedBody(id) || !roster.insert(id).second)
            return false;
    }
    std::uint32_t const ownBody = static_cast<std::uint32_t>(p->GetGUID().GetCounter());
    if (roster.size() != 5 || !roster.count(ownBody))
        return false;

    Creature* chosen = nullptr;
    std::string chosenHex;
    if (expectedGuidHex.has_value())
    {
        std::uint64_t expectedWire = 0;
        if (!Transport::HexGuid(*expectedGuidHex, expectedWire))
            return false;
        Creature* c = FindCreatureByWire(p->GetMap(), expectedWire);
        if (!EligibleEncounterTarget(p, c, roster))
            return false;
        chosen = c;
        chosenHex = *expectedGuidHex;
    }
    else
    {
        std::vector<Creature*> nearby;
        Trinity::AnyUnitInObjectRangeCheck check(p, kObserveRangeYards);
        Trinity::CreatureListSearcher<Trinity::AnyUnitInObjectRangeCheck> searcher(p, nearby, check);
        Cell::VisitGridObjects(p, searcher, kObserveRangeYards);
        std::sort(nearby.begin(), nearby.end(), [p](Creature const* a, Creature const* b) {
            return p->GetDistance(a) < p->GetDistance(b);
        });
        std::size_t probed = 0;
        std::size_t candidates = 0;
        for (Creature* c : nearby)
        {
            if (!c || c->IsPet())
                continue;
            if (++probed > kMaxObserveProbes)
                break;
            if (!EligibleEncounterTarget(p, c, roster))
                continue;
            auto const wire = CreatureWireGuid(c);
            if (!wire)
                continue;
            std::string hex = Transport::FormatHexGuid(*wire);
            if (!chosen || hex < chosenHex)
            {
                chosen = c;
                chosenHex = std::move(hex);
            }
            if (++candidates >= kMaxObserveCandidates)
                break;
        }
        if (!chosen)
            return false;
    }

    w.StartObject();
    w.Key("instance");
    w.StartObject();
    w.Key("character_guid"); w.Uint(ownBody);
    w.Key("native_generation"); w.Uint64(NativeOf(p));
    w.Key("actor_generation"); w.Uint(actorGeneration);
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
    w.Key("native_role"); w.String(RoleName(role));
    w.Key("alive"); w.Bool(p->IsAlive());
    w.Key("in_combat"); w.Bool(p->IsInCombat());
    w.Key("encounter_authority_available"); w.Bool(false);
    w.Key("gameplay_completion_observed"); w.Bool(false);
    w.Key("evidence_source"); w.String("native_dungeon_instance_membership");
    w.EndObject();

    w.Key("target");
    w.StartObject();
    w.Key("guid"); w.String(chosenHex.c_str());
    w.Key("entry"); w.Uint(chosen->GetEntry());
    w.Key("phase_mask"); w.Uint(PhaseOf(chosen));
    w.Key("distance_yards"); w.Double(p->GetDistance(chosen));
    w.Key("alive"); w.Bool(true);
    w.Key("hostile"); w.Bool(true);
    w.Key("attackable"); w.Bool(true);
    w.Key("evidence_source"); w.String("native_dungeon_hostile_creature");
    w.EndObject();
    w.EndObject();
    return true;
}

bool WriteEncounterMailbox(Writer& w, Player* p, BodyEncounterState& st, std::string const& leaseId)
{
    auto view = st.mail.Read();
    if (!view || leaseId.empty())
        return false;
    Encounter::Member const* own = nullptr;
    for (auto const& m : view->request.roster)
        if (m.body == p->GetGUID().GetCounter() && m.lease == leaseId)
            own = &m;
    if (!own || own->nativeGeneration != NativeOf(p))
        return false;
    std::uint64_t const now = Now();
    w.StartObject();
    w.Key("lease_id"); w.String(leaseId.c_str());
    w.Key("boot_id"); w.String(view->request.boot.c_str());
    w.Key("encounter_id"); w.String(view->request.run.c_str());
    w.Key("dispatch_id"); w.String(view->request.dispatch.c_str());
    w.Key("phase"); w.String(view->phase.c_str());
    w.Key("reason"); w.String(view->reason.c_str());
    w.Key("evidence_source"); w.String("native_encounter_owner_bridge");
    w.Key("character_guid"); w.Uint(own->body);
    w.Key("native_generation"); w.Uint64(own->nativeGeneration);
    w.Key("actor_generation"); w.Uint64(own->actorGeneration);
    w.Key("expires_at_ms"); w.Uint64(view->request.expires);
    w.Key("observed_at_ms"); w.Uint64(view->observed);
    auto defeat = st.mail.ReadNativeDefeat();
    w.Key("target_defeat_observed"); w.Bool(defeat.has_value());
    if (defeat)
    {
        w.Key("defeat_evidence_source"); w.String("native_unit_kill_action");
        w.Key("defeat_action_id"); w.String(defeat->action.c_str());
        w.Key("defeat_spell_id"); w.Uint(defeat->spell);
        w.Key("defeat_observed_at_ms"); w.Uint64(defeat->observed);
        std::string const hex = Transport::FormatHexGuid(defeat->request.targetGuid);
        w.Key("defeat_target_guid"); w.String(hex.c_str());
        w.Key("defeat_target_entry"); w.Uint(defeat->request.targetEntry);
        rapidjson::StringBuffer lootBuf;
        Writer lootWriter(lootBuf);
        if (WriteLootObservationObject(lootWriter, p, st, *defeat))
        {
            w.Key("loot_observation");
            w.RawValue(lootBuf.GetString(), lootBuf.GetSize(), rapidjson::kObjectType);
        }
    }
    if (auto melee = st.mail.ReadMelee())
    {
        w.Key("melee_action_id"); w.String(melee->id.c_str());
        w.Key("melee_action_pending"); w.Bool(!melee->spent && melee->expires > now);
    }
    Creature* target = p->GetMap() ? FindCreatureByWire(p->GetMap(), view->request.targetGuid) : nullptr;
    auto approach = st.mail.ReadApproach();
    auto cast = st.mail.ReadCast();
    w.Key("cast_action_pending");
    w.Bool(cast && (cast->executing || (!cast->spent && cast->expires > now)));
    auto offer = st.mail.ReadCastOffer();
    bool const castReady = offer && offer->observed <= now && now - offer->observed <= 5000;
    w.Key("cast_ready"); w.Bool(castReady);
    if (castReady)
    {
        w.Key("cast_spell_id"); w.Uint(offer->spell);
        std::string const recipientHex = Transport::FormatHexGuid(offer->recipient);
        w.Key("cast_recipient_guid"); w.String(recipientHex.c_str());
        w.Key("cast_heal"); w.Bool(offer->heal);
    }
    w.Key("approach_action_pending");
    w.Bool(approach && (approach->executing || (!approach->spent && approach->expires > now)));
    w.Key("approach_needed");
    w.Bool(target && target->IsAlive() && p->GetDistance(target) <= kObserveRangeYards &&
           !ApproachReached(p, target, view->request));
    w.Key("melee_ready");
    w.Bool(target && p->IsWithinMeleeRange(target) && p->isAttackReady(BASE_ATTACK));
    w.Key("gameplay_completion_observed"); w.Bool(false);
    w.EndObject();
    return true;
}

ReaderResult ReadDungeonEncounter(ReaderCall const& c)
{
    Player* p = c.body;
    std::optional<std::string> leaseId;
    std::optional<std::string> expectedGuid;
    if (c.params && !c.params->empty())
    {
        rapidjson::Document d;
        if (!d.Parse(c.params->c_str()).HasParseError() && d.IsObject())
        {
            if (auto it = d.FindMember("lease_id"); it != d.MemberEnd() && it->value.IsString())
                leaseId = std::string(it->value.GetString(), it->value.GetStringLength());
            if (auto it = d.FindMember("expected_guid"); it != d.MemberEnd() && it->value.IsString())
                expectedGuid = std::string(it->value.GetString(), it->value.GetStringLength());
        }
    }

    std::shared_ptr<BodyEncounterState> st;
    if (p && EncounterEnabled() && c.guid <= 0xffffffffULL &&
        SelectedBody(static_cast<std::uint32_t>(c.guid)) && WorldBot(p) && p->IsInWorld() &&
        !p->IsDuringRemoveFromWorld())
    {
        st = StateOf(p, true);
        if (st && !NativeBoot().empty())
        {
            st->mail.BindActor({ NativeBoot(), NativeOf(p), static_cast<std::uint64_t>(c.generation) },
                               [](Encounter::Request const& r) { NativeGate().Withdraw(r); });
        }
    }
    else if (p)
    {
        st = StateOf(p, false);
    }

    rapidjson::StringBuffer obsBuf;
    Writer obsWriter(obsBuf);
    bool const hasObs = p && WriteEncounterObservation(obsWriter, p, c.generation, expectedGuid);

    rapidjson::StringBuffer mailBuf;
    Writer mailWriter(mailBuf);
    bool const hasMail = p && st && leaseId.has_value() && WriteEncounterMailbox(mailWriter, p, *st, *leaseId);

    rapidjson::StringBuffer out;
    Writer w(out);
    w.StartObject();
    w.Key("observed_at_ms"); w.Uint64(c.now_ms);
    w.Key("observation");
    if (hasObs)
        w.RawValue(obsBuf.GetString(), obsBuf.GetSize(), rapidjson::kObjectType);
    else
        w.Null();
    w.Key("mailbox");
    if (hasMail)
        w.RawValue(mailBuf.GetString(), mailBuf.GetSize(), rapidjson::kObjectType);
    else
        w.Null();
    w.EndObject();

    ReaderResult r;
    r.json = out.GetString();
    return r;
}

bool WriteLootReadObject(Writer& w, Player* p, BodyEncounterState& st)
{
    auto defeat = st.mail.ReadNativeDefeat();
    if (!defeat)
        return false;
    auto const& r = defeat->request;
    Encounter::Member const* own = Encounter::Mailbox::Owner(r);
    if (!own)
        return false;
    rapidjson::StringBuffer obsBuf;
    Writer obsWriter(obsBuf);
    if (!WriteLootObservationObject(obsWriter, p, st, *defeat))
        return false;
    w.StartObject();
    w.Key("character_guid"); w.Uint(own->body);
    w.Key("native_generation"); w.Uint64(own->nativeGeneration);
    w.Key("actor_generation"); w.Uint64(own->actorGeneration);
    w.Key("encounter_id"); w.String(r.run.c_str());
    w.Key("dispatch_id"); w.String(r.dispatch.c_str());
    w.Key("defeat_lease_id"); w.String(own->lease.c_str());
    w.Key("defeat_action_id"); w.String(defeat->action.c_str());
    w.Key("defeat_observed_at_ms"); w.Uint64(defeat->observed);
    w.Key("member_character_guids");
    w.StartArray();
    for (auto const& m : r.roster)
        w.Uint(m.body);
    w.EndArray();
    w.Key("loot_observation");
    w.RawValue(obsBuf.GetString(), obsBuf.GetSize(), rapidjson::kObjectType);
    w.EndObject();
    return true;
}

bool WriteLootReceiptObject(Writer& w, Player* p, BodyEncounterState& st, std::string const& leaseId)
{
    auto view = st.loot.Read();
    auto actor = st.mail.ReadActor();
    if (!view || !actor || view->request.lease != leaseId ||
        view->request.body != p->GetGUID().GetCounter() ||
        !SelectedBody(static_cast<std::uint32_t>(p->GetGUID().GetCounter())) ||
        !p->IsInWorld() || p->IsDuringRemoveFromWorld() || !WorldBot(p) ||
        view->request.nativeGeneration != NativeOf(p) || actor->boot != view->request.boot ||
        actor->nativeGeneration != view->request.nativeGeneration ||
        actor->actorGeneration != view->request.actorGeneration ||
        NativeBoot() != view->request.boot)
        return false;
    auto const& r = view->request;
    w.StartObject();
    w.Key("lease_id"); w.String(r.lease.c_str());
    w.Key("boot_id"); w.String(r.boot.c_str());
    w.Key("encounter_id"); w.String(r.encounter.c_str());
    w.Key("dispatch_id"); w.String(r.dispatch.c_str());
    w.Key("defeat_lease_id"); w.String(r.defeatLease.c_str());
    w.Key("defeat_action_id"); w.String(r.action.c_str());
    w.Key("phase"); w.String(view->phase.c_str());
    w.Key("reason"); w.String(view->reason.c_str());
    w.Key("evidence_source"); w.String("native_corpse_inventory_acquisition");
    w.Key("character_guid"); w.Uint(r.body);
    w.Key("native_generation"); w.Uint64(r.nativeGeneration);
    w.Key("actor_generation"); w.Uint64(r.actorGeneration);
    w.Key("defeat_observed_at_ms"); w.Uint64(r.defeatAt);
    w.Key("expires_at_ms"); w.Uint64(r.expires);
    w.Key("observed_at_ms"); w.Uint64(view->observed);
    w.Key("map_id"); w.Uint(r.map);
    w.Key("instance_id"); w.Uint(r.instance);
    w.Key("group_guid"); w.Uint(r.group);
    w.Key("phase_mask"); w.Uint(r.phase);
    w.Key("target_phase_mask"); w.Uint(r.targetPhase);
    w.Key("target_entry"); w.Uint(r.entry);
    std::string const targetHex = Transport::FormatHexGuid(r.target);
    w.Key("target_guid"); w.String(targetHex.c_str());
    w.Key("loot_method"); w.Uint(r.method);
    w.Key("slot"); w.Uint(r.slot);
    w.Key("item_id"); w.Uint(r.item);
    w.Key("quantity"); w.Uint(r.count);
    std::string const itemGuidStr = std::to_string(view->itemGuid);
    w.Key("item_guid"); w.String(itemGuidStr.c_str());
    w.Key("member_character_guids");
    w.StartArray();
    for (std::uint32_t body : r.roster)
        w.Uint(body);
    w.EndArray();
    Item* owned = view->itemGuid ? p->GetItemByGuid(ObjectGuid::Create<HighGuid::Item>(view->itemGuid)) : nullptr;
    bool const custody = view->phase == "completed" && owned && owned->GetEntry() == r.item &&
                         owned->GetCount() >= r.count &&
                         Player::IsInventoryPos(owned->GetBagSlot(), owned->GetSlot());
    w.Key("in_inventory"); w.Bool(custody);
    w.Key("custody_observed"); w.Bool(view->itemGuid != 0);
    w.Key("dungeon_completion_observed"); w.Bool(false);
    w.EndObject();
    return true;
}

ReaderResult ReadDungeonLoot(ReaderCall const& c)
{
    Player* p = c.body;
    std::optional<std::string> leaseId;
    if (c.params && !c.params->empty())
    {
        rapidjson::Document d;
        if (!d.Parse(c.params->c_str()).HasParseError() && d.IsObject())
            if (auto it = d.FindMember("lease_id"); it != d.MemberEnd() && it->value.IsString())
                leaseId = std::string(it->value.GetString(), it->value.GetStringLength());
    }

    auto st = StateOf(p, false);
    if (p && st && EncounterEnabled() && c.guid <= 0xffffffffULL &&
        SelectedBody(static_cast<std::uint32_t>(c.guid)) && WorldBot(p) && p->IsInWorld() &&
        !p->IsDuringRemoveFromWorld() && !NativeBoot().empty())
    {
        st->mail.BindActor({ NativeBoot(), NativeOf(p), static_cast<std::uint64_t>(c.generation) },
                           [](Encounter::Request const& r) { NativeGate().Withdraw(r); });
    }

    rapidjson::StringBuffer readBuf;
    Writer readWriter(readBuf);
    bool const hasRead = p && st && WriteLootReadObject(readWriter, p, *st);

    rapidjson::StringBuffer recBuf;
    Writer recWriter(recBuf);
    bool const hasReceipt = p && st && leaseId.has_value() && WriteLootReceiptObject(recWriter, p, *st, *leaseId);

    rapidjson::StringBuffer out;
    Writer w(out);
    w.StartObject();
    w.Key("observed_at_ms"); w.Uint64(c.now_ms);
    w.Key("read");
    if (hasRead)
        w.RawValue(readBuf.GetString(), readBuf.GetSize(), rapidjson::kObjectType);
    else
        w.Null();
    w.Key("receipt");
    if (hasReceipt)
        w.RawValue(recBuf.GetString(), recBuf.GetSize(), rapidjson::kObjectType);
    else
        w.Null();
    w.EndObject();

    ReaderResult r;
    r.json = out.GetString();
    return r;
}

// ---------- F9 DungeonEncounterLease & F10 DungeonLootLease --------------------------------------

AdmitResult Denied(char const* reason)
{
    AdmitResult r;
    r.admitted = false;
    r.native_reason = reason;
    return r;
}

class DungeonEncounterLease final : public SoulHeldLease
{
    Encounter::Request request_;
    std::uint64_t      native_ = 0;

public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Player* p = call.body;
        if (!EncounterEnabled() || !p || !WorldBot(p) || !p->IsInWorld() || p->IsDuringRemoveFromWorld() ||
            call.guid > 0xffffffffULL || !SelectedBody(static_cast<std::uint32_t>(call.guid)))
            return Denied("native_encounter_admission_denied");
        rapidjson::Document d;
        if (d.Parse(paramsJson.c_str()).HasParseError() || !d.IsObject())
            return Denied("invalid_params");
        auto wireIt = d.FindMember("wire");
        if (wireIt == d.MemberEnd() || !wireIt->value.IsString())
            return Denied("missing_wire");
        std::string const wire(wireIt->value.GetString(), wireIt->value.GetStringLength());
        Encounter::Request req;
        if (!Transport::Decode(wire, static_cast<std::uint32_t>(call.guid), call.now_ms, &SelectedBody, req))
            return Denied("invalid_wire");
        Encounter::Member const* own = Encounter::Mailbox::Owner(req);
        if (!own || req.boot != NativeBoot() || req.expires != call.expires_at_ms ||
            own->nativeGeneration != call.native_generation || own->nativeGeneration != NativeOf(p) ||
            own->actorGeneration != call.generation)
            return Denied("native_encounter_admission_denied");
        if (std::optional<AdmitResult> denied = TakeHold(call, SoulClass::kLeaseDefault | SoulClass::kMotor))
            return *denied;
        auto st = StateOf(p, true);
        if (!st)
        {
            DropHold();
            return Denied("native_encounter_admission_denied");
        }
        st->SetEncounterHold(*call.lease_id);
        if (!st->mail.BindActor({ req.boot, own->nativeGeneration, own->actorGeneration },
                                [](Encounter::Request const& r) { NativeGate().Withdraw(r); }) ||
            !st->mail.Submit(req, call.now_ms, static_cast<std::uint32_t>(call.guid),
                             own->nativeGeneration, NativeBoot(), &SelectedBody))
        {
            st->ClearEncounterHold(*call.lease_id);
            DropHold();
            return Denied("native_encounter_admission_denied");
        }
        request_ = std::move(req);
        native_  = own->nativeGeneration;
        AdmitResult out;
        out.admitted      = true;
        out.phase         = "submitted";
        out.native_reason = "owner_update_pending";
        return out;
    }

    StepResult Step(LeaseCall const& call, std::string const& step, std::string const& paramsJson) override
    {
        StepResult res;
        Player* p = call.body;
        auto st = StateOf(p, false);
        if (!EncounterEnabled() || !p || !st || NativeOf(p) != native_)
        {
            res.ok = false;
            res.error = "native_owner_unavailable";
            return res;
        }
        rapidjson::Document d;
        if (d.Parse(paramsJson.c_str()).HasParseError() || !d.IsObject())
        {
            res.ok = false;
            res.error = "invalid_step_params";
            return res;
        }
        if (step == "consume_ack")
        {
            auto it = d.FindMember("consumed");
            if (it == d.MemberEnd() || !it->value.IsBool())
            {
                res.ok = false;
                res.error = "missing_consumed";
                return res;
            }
            bool const ok = st->mail.Acknowledge(request_, native_, it->value.GetBool(),
                                                 [](Encounter::Request const& r) { NativeGate().Withdraw(r); });
            if (!ok)
            {
                res.ok = false;
                res.error = "acknowledge_rejected";
                return res;
            }
            res.data_json = "{\"acknowledged\":true}";
            return res;
        }
        auto idIt = d.FindMember("action_id");
        auto expIt = d.FindMember("expires_at_ms");
        if (idIt == d.MemberEnd() || !idIt->value.IsString() ||
            expIt == d.MemberEnd() || !expIt->value.IsUint64() || expIt->value.GetUint64() > kMaxSafeInt)
        {
            res.ok = false;
            res.error = "invalid_action_envelope";
            return res;
        }
        std::string const actionId(idIt->value.GetString(), idIt->value.GetStringLength());
        std::uint64_t const expiresAt = expIt->value.GetUint64();
        if (step == "melee")
        {
            if (!st->mail.SubmitMelee(request_, actionId, expiresAt, call.now_ms))
            {
                res.ok = false;
                res.error = "melee_action_rejected";
                return res;
            }
            res.data_json = "{\"queued\":true}";
            return res;
        }
        if (step == "approach")
        {
            if (!st->mail.SubmitApproach(request_, actionId, expiresAt, call.now_ms))
            {
                res.ok = false;
                res.error = "approach_action_rejected";
                return res;
            }
            res.data_json = "{\"queued\":true}";
            return res;
        }
        if (step == "cast")
        {
            auto spellIt = d.FindMember("spell_id");
            auto recIt   = d.FindMember("recipient_guid");
            auto healIt  = d.FindMember("heal");
            std::uint64_t recipient = 0;
            if (spellIt == d.MemberEnd() || !spellIt->value.IsUint64() ||
                spellIt->value.GetUint64() == 0 || spellIt->value.GetUint64() > 0xffffffffULL ||
                recIt == d.MemberEnd() || !recIt->value.IsString() ||
                healIt == d.MemberEnd() || !healIt->value.IsBool() ||
                !Transport::HexGuid(std::string_view(recIt->value.GetString(), recIt->value.GetStringLength()), recipient))
            {
                res.ok = false;
                res.error = "invalid_cast_params";
                return res;
            }
            if (!st->mail.SubmitCast(request_, actionId, static_cast<std::uint32_t>(spellIt->value.GetUint64()),
                                     recipient, healIt->value.GetBool(), expiresAt, call.now_ms))
            {
                res.ok = false;
                res.error = "cast_action_rejected";
                return res;
            }
            res.data_json = "{\"queued\":true}";
            return res;
        }
        res.ok = false;
        res.error = "unknown_step";
        return res;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& call) override
    {
        Player* p = call.body;
        auto st = StateOf(p, false);
        if (!p || !st)
            return Terminal("failed", "native_encounter_scope_changed", "{}");
        EncounterPulse(p);
        auto view = st->mail.Read();
        if (!view || !Encounter::Exact(view->request, request_))
        {
            st->ClearEncounterHold(*call.lease_id);
            return Terminal("failed", "native_encounter_scope_changed", "{}");
        }
        if (Encounter::Mailbox::Terminal(view->phase))
        {
            st->ClearEncounterHold(*call.lease_id);
            return Terminal(view->phase, view->reason, "{}");
        }
        return LeaseOutcome{ view->phase, false, {}, {} };
    }

    void Cancel(LeaseCall const& call, std::string const& /*reason*/) override
    {
        if (Player* p = call.body)
        {
            if (auto st = StateOf(p, false))
            {
                st->mail.Cancel(request_, native_, [](Encounter::Request const& r) {
                    NativeGate().Withdraw(r);
                });
                Encounter::Snapshot empty;
                st->mail.Advance(empty, call.now_ms ? call.now_ms : Now(), NativeGate(), &SelectedBody,
                                 [](Encounter::Request const&, Encounter::Member const&) { return false; });
                st->ClearEncounterHold(*call.lease_id);
            }
        }
        else
        {
            NativeGate().Withdraw(request_);
        }
        DropHold();
    }
};

class DungeonLootLease final : public SoulHeldLease
{
    LootSys::Request request_;

public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Player* p = call.body;
        if (!LootEnabled() || !p || !WorldBot(p) || !p->IsInWorld() || p->IsDuringRemoveFromWorld() ||
            call.guid > 0xffffffffULL || !SelectedBody(static_cast<std::uint32_t>(call.guid)))
            return Denied("native_scope_unavailable");
        rapidjson::Document d;
        if (d.Parse(paramsJson.c_str()).HasParseError() || !d.IsObject())
            return Denied("invalid_params");
        auto wireIt = d.FindMember("wire");
        if (wireIt == d.MemberEnd() || !wireIt->value.IsString())
            return Denied("missing_wire");
        std::string const wire(wireIt->value.GetString(), wireIt->value.GetStringLength());
        LootSys::Request req;
        if (!LootSys::Decode(wire, static_cast<std::uint32_t>(call.guid), call.now_ms, &SelectedBody, req))
            return Denied("invalid_wire");
        if (req.lease != *call.lease_id || req.boot != NativeBoot() || req.expires != call.expires_at_ms ||
            req.nativeGeneration != call.native_generation || req.nativeGeneration != NativeOf(p) ||
            req.actorGeneration != call.generation)
            return Denied("native_scope_unavailable");
        auto st = StateOf(p, false);
        if (!st)
            return Denied("native_scope_unavailable");
        if (std::optional<AdmitResult> denied = TakeHold(call, SoulClass::kLeaseDefault | SoulClass::kMotor))
            return *denied;
        st->SetLootHold(*call.lease_id);
        if (!LootScope(p, req, *st, false) || !st->loot.Submit(req, call.now_ms, &SelectedBody))
        {
            st->ClearLootHold(*call.lease_id);
            DropHold();
            return Denied("native_scope_unavailable");
        }
        request_ = std::move(req);
        AdmitResult out;
        out.admitted      = true;
        out.phase         = "pending";
        out.native_reason = "awaiting_native_owner";
        return out;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& call) override
    {
        Player* p = call.body;
        auto st = StateOf(p, false);
        if (!p || !st)
            return Terminal("failed", "native_scope_unavailable", "{}");
        LootPulse(p, *st);
        auto view = st->loot.Read();
        if (!view || view->request.lease != request_.lease)
        {
            st->ClearLootHold(*call.lease_id);
            return Terminal("failed", "native_scope_unavailable", "{}");
        }
        if (view->phase == "completed" || view->phase == "failed" || view->phase == "indeterminate")
        {
            rapidjson::StringBuffer recBuf;
            Writer recWriter(recBuf);
            std::string const receiptJson = WriteLootReceiptObject(recWriter, p, *st, request_.lease)
                ? std::string(recBuf.GetString(), recBuf.GetSize())
                : std::string("{}");
            st->ClearLootHold(*call.lease_id);
            return Terminal(view->phase == "completed" ? "completed" : "failed", view->reason, receiptJson);
        }
        return LeaseOutcome{ view->phase, false, {}, {} };
    }

    void Cancel(LeaseCall const& call, std::string const& /*reason*/) override
    {
        if (Player* p = call.body)
        {
            if (auto st = StateOf(p, false))
            {
                st->loot.Cancel(*call.lease_id, call.now_ms ? call.now_ms : Now());
                st->ClearLootHold(*call.lease_id);
            }
        }
        DropHold();
    }
};

} // namespace

// ---------- public -------------------------------------------------------------------------------

void RegisterDungeonEncounterFamily(SoulProtocol& protocol)
{
    SetAiSoulEncounterObserver(&g_encounterObserver);
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    Playerbot::SoulLease::SetDungeonHoldPredicate(&DungeonBotHold);
#endif
    protocol.RegisterReader("dungeon_encounter", &ReadDungeonEncounter);
    protocol.RegisterReader("dungeon_loot", &ReadDungeonLoot);

    LeaseAdapterSpec enc;
    enc.grace_ms = 5000;
    enc.steps    = {
        { "consume_ack", {} },
        { "melee", {} },
        { "approach", {} },
        { "cast", {} },
    };
    enc.make     = [] { return std::make_unique<DungeonEncounterLease>(); };
    protocol.RegisterLeaseAdapter("dungeon_encounter", std::move(enc));

    LeaseAdapterSpec loot;
    loot.grace_ms = 5000;
    loot.make     = [] { return std::make_unique<DungeonLootLease>(); };
    protocol.RegisterLeaseAdapter("dungeon_loot", std::move(loot));

    Adapter::Instance().RegisterTick(&Tick);
}

namespace DungeonEncounter
{

void OnLogout(Player* player)
{
    if (!player)
        return;
    std::shared_ptr<BodyEncounterState> removed;
    {
        std::lock_guard<std::mutex> lk(g_bodiesMutex);
        auto it = g_bodies.find(player->GetGUID().GetCounter());
        if (it != g_bodies.end())
        {
            removed = std::move(it->second);
            g_bodies.erase(it);
        }
    }
    if (removed)
    {
        if (auto v = removed->mail.Read())
            NativeGate().Withdraw(v->request);
    }
}

void OnLootItem(Player* player, Item* item)
{
    std::uint64_t const custodian = g_custody.guid.load(std::memory_order_acquire);
    if (!player || !item || !custodian || player->GetGUID().GetCounter() != custodian ||
        player->GetLootGUID() != g_custody.corpse || item->GetEntry() != g_custody.item)
        return;
    auto st = StateOf(player, false);
    if (!st)
        return;
    Creature* corpse = player->GetMap() ? player->GetMap()->GetCreature(g_custody.corpse) : nullptr;
    auto const sourceWire = CreatureWireGuid(corpse);
    if (!sourceWire || *sourceWire != g_custody.targetWire)
        return;
    st->loot.Acquired(Now(), NativeOf(player), static_cast<std::uint32_t>(custodian),
                      player->GetMapId(), player->GetInstanceId(), PhaseOf(player),
                      *sourceWire, g_custody.slot, g_custody.item, g_custody.count,
                      item->GetGUID().GetCounter());
}

} // namespace DungeonEncounter

} // namespace AiSoul
