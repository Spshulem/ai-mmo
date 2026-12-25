// SPDX-License-Identifier: GPL-2.0-or-later
// F11 gathering on WoW Forever (docs/ADAPTER_PROTOCOL_V2.md, "F11 gathering").
//
// Port of the 3.3.5 realm's native gathering:
//   AiMmoGatheringObservationLua.h  ReadSoulGatheringObservation -> reader gathering_nodes
//   AiMmoGatheringLua.h             ExecuteSoulGathering / ReadSoulGatheringReceipt / RevokeSoulGathering
//                                   -> lease gather (Admit, the receipt, step revoke)
//   AiMmoGatheringNative.h          Safe / Resource / Stop / Drive -> the motor, driven from the lease Poll on the
//                                   world thread while the body's PlayerbotV2 soul lease is held (gather + motor)
//   azerothcore-gathering-custody   custody after the normal native inventory insertion -> OnLootItem
//   AiMmoNativeTimeNative.h         the gather branch of Capture -> NativeTime SoloNavigation contributor
//
// The motor moves the body over calculated path segments, casts the body's own gathering spell on the node through
// the normal cast path, and loots through the normal CMSG_LOOT_ITEM handler. No item creation, no inventory repair,
// no gold, no fabricated goods. Completion is only native inventory custody of the exact node's loot.

#include "AiSoulGathering.h"
#include "AiSoulGatheringCore.h"
#include "AiSoulAdapter.h"
#include "AiSoulLeaseGate.h"
#include "AiSoulNativeTime.h"
#include "AiSoulWorldTick.h"

#include "CellImpl.h"
#include "DB2Stores.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "GameObject.h"
#include "GridNotifiersImpl.h"
#include "Item.h"
#include "Log.h"
#include "Loot.h"
#include "LootPackets.h"
#include "Map.h"
#include "MotionMaster.h"
#include "MoveSpline.h"
#include "ObjectDefines.h"
#include "Opcodes.h"
#include "PathGenerator.h"
#include "Player.h"
#include "Spell.h"
#include "SpellInfo.h"
#include "SpellMgr.h"
#include "WorldPacket.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Api/PlayerbotAPI.h"
#include "Bot/BotRegistry.h"
#include "Fleet/OwnerRegistry.h"
#include "Services.h"
#endif

#include <rapidjson/document.h>
#include <rapidjson/stringbuffer.h>
#include <rapidjson/writer.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <list>
#include <unordered_map>
#include <vector>

static_assert(AiSoul::Gathering::kHerbalism == SKILL_HERBALISM && AiSoul::Gathering::kMining == SKILL_MINING,
              "gathering skill lines");

namespace AiSoul
{

namespace
{

using Writer = rapidjson::Writer<rapidjson::StringBuffer>;
using namespace Gathering;

// soul_gathering {enabled, max_tick_ms}: the 3.3.5 realm's AI_MMO_SOUL_GATHERING_ENABLED and
// AI_MMO_CONTINUOUS_SOUL_EXECUTION_MAX_TICK_MS, sent by the sidecar.
bool          g_enabled = false;
std::uint64_t g_loadLimit = LoadLimit(nullptr);

// Player::soulGathering on 3.3.5: one ledger per body login, scoped here by the native generation.
struct BodyGathering
{
    std::uint64_t native_generation = 0;
    Ledger        ledger;
    ObjectGuid    node;
};
std::unordered_map<std::uint64_t, BodyGathering> g_bodies;

// Set only while the motor (world thread, before the maps update) hands one loot slot of its node to the normal loot
// handler. Loot on map threads only reads `guid`, which is 0 outside that call.
struct Custody
{
    std::atomic<std::uint64_t> guid{ 0 };
    std::uint32_t item = 0, count = 0;
};
Custody g_custody;

std::uint64_t Native(Player const* p)
{
    return Adapter::NativeGenerationOf(p);
}

// The lowest phase id, 1 when unphased (the chat_context convention): the Forever stand-in for a phase mask.
std::uint32_t PhaseOf(WorldObject const* o)
{
    auto const& phases = o->GetPhaseShift().GetPhases();
    return phases.empty() ? 1u : std::max<std::uint32_t>(1u, static_cast<std::uint32_t>(phases.begin()->Id));
}

bool V2Bot(Player const* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return p && p->GetSession() && p->GetSession()->IsBot() && Playerbot::Services::Initialized() &&
           Playerbot::Services::Registry().ai(p->GetGUID().GetCounter()) != nullptr;
#else
    (void)p;
    return false;
#endif
}

// HasRealPlayerMaster: a companion a player owns.
bool OwnedCompanion(Player const* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return Playerbot::Services::Owners().GetOwner(p->GetGUID().GetCounter()).account_id != 0;
#else
    (void)p;
    return true;
#endif
}

BodyGathering* Body(Player const* p)
{
    auto it = g_bodies.find(p->GetGUID().GetCounter());
    return it != g_bodies.end() && it->second.native_generation == Native(p) ? &it->second : nullptr;
}

BodyGathering& BodyFor(Player const* p)
{
    BodyGathering& b = g_bodies[p->GetGUID().GetCounter()];
    if (b.native_generation != Native(p))
        b = BodyGathering{ Native(p), Ledger{}, ObjectGuid::Empty };
    return b;
}

bool Active(Player const* p)
{
    BodyGathering const* b = Body(p);
    return b && b->ledger.Active();
}

bool LoadReadyNow()
{
    WorldTick& t = WorldTicks();
    return Gathering::LoadReady(t.GetLastUpdateTime(), t.GetPercentile(95), g_loadLimit);
}

// AiMmoGathering::Safe (AiMmoInstanceExit::Safe + open world, not teleporting, no other native commitment). `holder`
// may hold the body's soul lease (the gather lease itself); anyone else's hold is another native motor (instance exit,
// auction travel, rendezvous, reagent travel, owned quest, soul duel).
bool Safe(Player* p, std::string const& holder)
{
    return V2Bot(p) && !OwnedCompanion(p) && p->IsInWorld() && p->IsAlive() && !p->IsInCombat() && !p->duel &&
           !p->GetGroup() && !p->GetTradeData() && !p->IsInFlight() && !p->InBattleground() && !p->InBattlegroundQueue() &&
           !SoulHeldByOther(p->GetGUID().GetCounter(), holder) && p->GetMap() && !p->GetMap()->IsDungeon() &&
           !p->GetInstanceId() && !p->IsBeingTeleported();
}

// The body's known spells with an OPEN_LOCK effect, with the lock types they open.
std::vector<std::pair<std::uint32_t, std::vector<std::uint32_t>>> OpenLockSpells(Player const* p)
{
    std::vector<std::pair<std::uint32_t, std::vector<std::uint32_t>>> out;
    for (auto const& [id, spell] : p->GetSpellMap())
    {
        if (spell.state == PLAYERSPELL_REMOVED || spell.disabled)
            continue;
        SpellInfo const* info = sSpellMgr->GetSpellInfo(id, DIFFICULTY_NONE);
        if (!info || info->IsPassive())
            continue;
        std::vector<std::uint32_t> opens;
        for (SpellEffectInfo const& e : info->GetEffects())
            if (e.IsEffect(SPELL_EFFECT_OPEN_LOCK) && e.MiscValue > 0)
                opens.push_back(static_cast<std::uint32_t>(e.MiscValue));
        if (!opens.empty())
            out.emplace_back(id, std::move(opens));
    }
    return out;
}

struct Facts
{
    Requirement   req;
    std::uint32_t spell = 0;
};

// AiMmoGathering::Resource: an ordinary spawned herb / ore chest in reach and sight, with a gathering lock this body
// has the skill and a gathering spell for. `unopened`: still in its ready state.
std::optional<Facts> Resource(Player* p, GameObject* node, bool unopened)
{
    GameObjectTemplate const* info = node ? node->GetGOInfo() : nullptr;
    if (!info || !node->IsInWorld() || !node->isSpawned() || node->GetGoType() != GAMEOBJECT_TYPE_CHEST ||
        !info->GetLootId() || node->GetMap() != p->GetMap() || !p->InSamePhase(node) ||
        p->GetDistance(node) > kObserveYards || !p->IsWithinLOSInMap(node) ||
        node->HasFlag(GameObjectFlags(GO_FLAG_INTERACT_COND | GO_FLAG_NOT_SELECTABLE)) ||
        (unopened && node->GetGoState() != GO_STATE_READY))
        return std::nullopt;
    std::optional<Requirement> req = ResourceRequirement(sLockStore.LookupEntry(info->GetLockId()), MAX_LOCK_CASE,
        LOCK_KEY_SKILL, LOCK_KEY_ITEM, [](unsigned type) { return static_cast<unsigned>(SkillByLockType(LockType(type))); });
    if (!req)
        return std::nullopt;
    std::uint32_t const skill = p->GetSkillValue(req->skill);
    if (!skill || skill < req->value)
        return std::nullopt;
    std::uint32_t const spell = GatherSpell(*req, OpenLockSpells(p));
    if (!spell || !p->HasSpell(spell))
        return std::nullopt;
    return Facts{ *req, spell };
}

// ReadSoulGatheringObservation's body gates: an unowned PlayerbotV2 world bot, alive, idle, solo, in the open world.
bool ObservableBody(Player* p)
{
    return V2Bot(p) && !OwnedCompanion(p) && p->IsInWorld() && p->IsAlive() && !p->IsInCombat() && !p->GetGroup() &&
           !p->InBattleground() && !p->InBattlegroundQueue() && !p->GetTradeData() && !p->IsInFlight() &&
           !p->IsBeingTeleported() && p->GetMap() && !p->GetMap()->IsDungeon();
}

std::optional<Node> Observe(Player* p, GameObject* node)
{
    std::optional<Facts> facts = Resource(p, node, true);
    if (!facts || node->GetGUID().GetCounter() > 0xFFFFFFFFull || node->GetSpawnId() > 0xFFFFFFFFull)
        return std::nullopt;
    Node n;
    n.node_guid = node->GetGUID().GetCounter();
    n.spawn_id = node->GetSpawnId();
    n.entry = node->GetEntry();
    n.map_id = p->GetMapId();
    n.phase_mask = PhaseOf(node);
    n.actor_phase_mask = PhaseOf(p);
    n.native_generation = Native(p);
    n.skill_id = facts->req.skill;
    n.required_skill = facts->req.value;
    n.skill_value = p->GetSkillValue(facts->req.skill);
    n.spell_id = facts->spell;
    n.distance_yards = p->GetDistance(node);
    n.execution_available = g_enabled && Safe(p, {}) && LoadReadyNow() && !Active(p) && !p->IsNonMeleeSpellCast(false) &&
                            p->GetLootGUID().IsEmpty();
    return n;
}

// E.gathering_observations probes the first 20 objects within 80 yd; here the nearest `max` within `range`.
std::vector<GameObject*> Probe(Player* p, float range, unsigned max)
{
    std::list<GameObject*> found;
    Trinity::AllGameObjectsWithEntryInRange check(p, 0, range);
    Trinity::GameObjectListSearcher<Trinity::AllGameObjectsWithEntryInRange> searcher(p, found, check);
    Cell::VisitGridObjects(p, searcher, range);
    std::vector<GameObject*> out(found.begin(), found.end());
    std::sort(out.begin(), out.end(), [p](GameObject* a, GameObject* b) {
        float const da = p->GetDistance(a), db = p->GetDistance(b);
        return da < db || (da == db && a->GetGUID().GetCounter() < b->GetGUID().GetCounter());
    });
    if (out.size() > max)
        out.resize(max);
    return out;
}

double Finite(float v)
{
    return std::isfinite(v) ? static_cast<double>(v) : 0.0;
}

void WriteNode(Writer& w, Node const& n)
{
    w.StartObject();
    w.Key("node_guid");                   w.Uint64(n.node_guid);
    w.Key("spawn_id");                    w.Uint64(n.spawn_id);
    w.Key("entry");                       w.Uint(n.entry);
    w.Key("map_id");                      w.Uint(n.map_id);
    w.Key("phase_mask");                  w.Uint(n.phase_mask);
    w.Key("actor_phase_mask");            w.Uint(n.actor_phase_mask);
    w.Key("native_generation");           w.Uint64(n.native_generation);
    w.Key("skill_id");                    w.Uint(n.skill_id);
    w.Key("required_skill");              w.Uint(n.required_skill);
    w.Key("skill_value");                 w.Uint(n.skill_value);
    w.Key("spell_id");                    w.Uint(n.spell_id);
    w.Key("distance_yards");              w.Double(Finite(n.distance_yards));
    w.Key("execution_available");         w.Bool(n.execution_available);
    w.Key("inventory_capacity_verified"); w.Bool(false);
    w.Key("evidence_source");             w.String("native_gathering_node");
    w.EndObject();
}

// ReadSoulGatheringReceipt: the body's current ledger, only for its own login.
void WriteReceipt(Writer& w, Player* p, Ledger const& ledger)
{
    Request const& r = ledger.request;
    w.StartObject();
    w.Key("lease_id");          w.String(r.id.c_str());
    w.Key("phase");             w.String(ledger.phase.c_str());
    w.Key("reason");            w.String(ledger.reason.c_str());
    w.Key("node_guid");         w.Uint64(r.node);
    w.Key("spawn_id");          w.Uint64(r.spawn);
    w.Key("entry");             w.Uint(r.entry);
    w.Key("map_id");            w.Uint(r.map);
    w.Key("actor_phase_mask");  w.Uint(r.phase);
    w.Key("native_generation"); w.Uint64(r.generation);
    w.Key("expires_at_ms");     w.Uint64(r.expires);
    w.Key("evidence_source");   w.String("native_resource_inventory_acquisition");
    w.Key("acquired");
    w.StartArray();
    for (Acquisition const& a : ledger.acquired)
    {
        Item* owned = p->GetItemByGuid(ObjectGuid::Create<HighGuid::Item>(a.itemGuid));
        std::string const itemGuid = std::to_string(a.itemGuid);
        w.StartObject();
        w.Key("item_id");        w.Uint(a.item);
        w.Key("quantity");       w.Uint(a.count);
        w.Key("item_guid");      w.String(itemGuid.c_str());
        w.Key("acquired_at_ms"); w.Uint64(a.at);
        w.Key("in_inventory");
        w.Bool(owned && owned->GetEntry() == a.item && owned->GetCount() >= a.count &&
               Player::IsInventoryPos(owned->GetBagSlot(), owned->GetSlot()));
        w.EndObject();
    }
    w.EndArray();
    w.EndObject();
}

std::string ReceiptJson(Player* p, Ledger const& ledger)
{
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("gathering_receipt");
    WriteReceipt(w, p, ledger);
    w.EndObject();
    return std::string(buf.GetString(), buf.GetSize());
}

struct ReaderParams
{
    float         range = kObserveYards;
    unsigned      max = kObserveProbes;
    std::uint64_t spawn = 0;
};

ReaderParams ParseReaderParams(std::string const* json)
{
    ReaderParams out;
    rapidjson::Document d;
    if (!json || d.Parse(json->c_str()).HasParseError() || !d.IsObject())
        return out;
    if (auto it = d.FindMember("range"); it != d.MemberEnd() && it->value.IsNumber() && std::isfinite(it->value.GetDouble()) &&
        it->value.GetDouble() > 0)
        out.range = static_cast<float>(std::min<double>(it->value.GetDouble(), kObserveYards));
    if (auto it = d.FindMember("max"); it != d.MemberEnd() && it->value.IsUint() && it->value.GetUint() > 0)
        out.max = std::min<unsigned>(it->value.GetUint(), kObserveProbes);
    if (auto it = d.FindMember("spawn_id"); it != d.MemberEnd() && it->value.IsUint64())
        out.spawn = it->value.GetUint64();
    return out;
}

ReaderResult ReadNodes(ReaderCall const& call)
{
    ReaderResult r;
    Player* p = call.body;
    if (!V2Bot(p))
    {
        r.ok = false;
        r.error = "actor_unavailable";
        return r;
    }
    ReaderParams const params = ParseReaderParams(call.params);
    // Owner-thread live observation only. No spell, movement, loot, strategy, inventory mutation or lease admission.
    std::vector<Node> nodes;
    if (ObservableBody(p))
        for (GameObject* go : Probe(p, params.range, params.max))
            if (std::optional<Node> n = Observe(p, go))
                nodes.push_back(*n);
    if (params.spawn)
    {
        auto it = std::find_if(nodes.begin(), nodes.end(), [&](Node const& n) { return n.spawn_id == params.spawn; });
        r.snapshot = it != nodes.end() ? Snapshot(*it) : UnavailableSnapshot(params.spawn);
    }
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("nodes");
    w.StartArray();
    for (Node const& n : nodes)
        WriteNode(w, n);
    w.EndArray();
    if (BodyGathering const* b = Body(p); b && !b->ledger.request.id.empty() && b->ledger.request.generation == Native(p))
    {
        w.Key("receipt");
        WriteReceipt(w, p, b->ledger);
    }
    w.Key("observed_at_ms"); w.Uint64(call.now_ms);
    if (!r.snapshot.empty())
    {
        w.Key("snapshot");
        w.String(r.snapshot.c_str());
    }
    w.EndObject();
    r.json.assign(buf.GetString(), buf.GetSize());
    return r;
}

// ---------- the motor --------------------------------------------------------

void ReleaseLoot(Player* p, ObjectGuid const& node)
{
    if (p->GetLootGUID() == node)
        if (Loot* loot = p->GetLootByWorldObjectGUID(node))
            p->GetSession()->DoLootRelease(loot);
}

// AiMmoGathering::Stop. Never cancel survival combat or clear a new actor's movement/spell.
void Stop(Player* p, BodyGathering& b, char const* reason)
{
    Ledger& lease = b.ledger;
    lease.Fail(reason);
    if (Native(p) == lease.request.generation && !p->IsInCombat() && !p->IsInFlight() && !p->IsBeingTeleported())
    {
        p->StopMoving();
        p->GetMotionMaster()->Clear();
        if (p->FindCurrentSpellBySpellId(lease.request.spell))
            p->InterruptNonMeleeSpells(false, lease.request.spell);
        ReleaseLoot(p, b.node);
    }
}

bool MoveSegment(Player* p, GameObject* node)
{
    PathGenerator path(p);
    if (!path.CalculatePath(node->GetPositionX(), node->GetPositionY(), node->GetPositionZ(), false) ||
        (path.GetPathType() & (PATHFIND_NOPATH | PATHFIND_SHORTCUT | PATHFIND_NOT_USING_PATH | PATHFIND_FARFROMPOLY)) ||
        path.GetPath().size() < 2 || path.GetPathLength() < 1)
        return false;
    G3D::Vector3 const end = path.GetActualEndPosition();
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (Playerbot::API(p).move_to(end.x, end.y, end.z, true) == Playerbot::Result::Ok)
        return true;
#endif
    p->GetMotionMaster()->MovePoint(0, end.x, end.y, end.z);
    return true;
}

bool CastGather(Player* p, GameObject* node, std::uint32_t spell)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    Playerbot::API api(p);
    if (p->IsMounted())
        api.dismount();
    return api.cast_spell(spell, node->GetGUID(), true) == Playerbot::Result::Ok;
#else
    (void)p; (void)node; (void)spell;
    return false;
#endif
}

// AiMmoGathering::Drive, one step per lease poll (world thread).
void Drive(Player* p, BodyGathering& b, std::string const& holder, std::uint64_t now)
{
    Ledger& lease = b.ledger;
    if (!lease.Active())
        return;
    if (!g_enabled || !Safe(p, holder) || !LoadReadyNow() || !lease.Current(now, Native(p), p->GetMapId(), PhaseOf(p)))
        return Stop(p, b, "native_scope_or_readiness_changed");
    GameObject* node = p->GetMap()->GetGameObject(b.node);
    std::optional<Facts> facts = node && node->GetSpawnId() == lease.request.spawn && node->GetEntry() == lease.request.entry
        ? Resource(p, node, lease.phase == "walking") : std::nullopt;
    if (!facts || facts->spell != lease.request.spell)
        return Stop(p, b, "native_resource_unavailable");
    if (lease.phase == "walking")
    {
        if (p->GetDistance(node) > INTERACTION_DISTANCE - 2.0f)
        {
            if (!p->isMoving() && (++lease.segments > kMaxSegments || !MoveSegment(p, node)))
                return Stop(p, b, "native_path_unavailable");
            return;
        }
        p->StopMoving();
        p->GetMotionMaster()->Clear();
        if (p->IsNonMeleeSpellCast(false) || !p->GetLootGUID().IsEmpty())
            return Stop(p, b, "native_interaction_busy");
        lease.phase = "casting";
        lease.castAt = now;
        if (!CastGather(p, node, lease.request.spell))
            return Stop(p, b, "native_harvest_cast_rejected");
        return; // Spell dispatch is not an acquisition receipt.
    }
    if (lease.phase == "casting")
    {
        if (p->GetLootGUID() == node->GetGUID())
            lease.phase = "looting";
        else if (now - lease.castAt > kLootWindowMs)
            return Stop(p, b, "native_loot_window_not_observed");
        else
            return;
    }
    Loot* loot = p->GetLootByWorldObjectGUID(node->GetGUID());
    if (p->GetLootGUID() != node->GetGUID() || !loot || p->GetDistance(node) > INTERACTION_DISTANCE || ++lease.lootAttempts > 1)
        return Stop(p, b, "native_loot_source_changed");
    // At most sixteen native loot slots. The normal opcode validates rights, actual loot contents and capacity and
    // invokes StoreLootItem. No gold, item creation, mail fallback, fabricated goods or inventory repair.
    unsigned const slots = std::min<unsigned>(kMaxLootSlots, static_cast<unsigned>(loot->items.size()));
    ObjectGuid const lootGuid = loot->GetGUID();
    for (unsigned slot = 0; slot < slots; ++slot)
    {
        if (!lease.Current(Adapter::EpochMs(), Native(p), p->GetMapId(), PhaseOf(p)))
            break;
        Loot* current = p->GetLootByWorldObjectGUID(node->GetGUID());
        if (!current || current->GetGUID() != lootGuid)
            break;
        LootItem* item = current->LootItemInSlot(slot, p);
        g_custody.item = item ? item->itemid : 0u;
        g_custody.count = item ? item->count : 0u;
        g_custody.guid.store(p->GetGUID().GetCounter(), std::memory_order_release);
        WorldPackets::Loot::LootItem packet{ WorldPacket(CMSG_LOOT_ITEM) };
        packet.Loot.push_back(WorldPackets::Loot::LootRequest{ lootGuid, static_cast<std::uint8_t>(slot) });
        p->GetSession()->HandleAutostoreLootItemOpcode(packet);
        g_custody.guid.store(0, std::memory_order_release);
    }
    if (!lease.Current(Adapter::EpochMs(), Native(p), p->GetMapId(), PhaseOf(p)) || !lease.Finish())
        return Stop(p, b, "native_inventory_acquisition_not_observed");
    ReleaseLoot(p, node->GetGUID());
}

// ---------- the gather lease ---------------------------------------------------

struct Params
{
    std::uint64_t spawn = 0, node = 0, native_generation = 0;
    std::uint32_t entry = 0, map = 0, actor_phase = 0, node_phase = 0, skill = 0, spell = 0;
    bool          ok = false;
};

Params ParseParams(std::string const& json)
{
    Params out;
    rapidjson::Document d;
    if (d.Parse(json.c_str()).HasParseError() || !d.IsObject())
        return out;
    auto u = [&](char const* key, std::uint64_t max) -> std::optional<std::uint64_t> {
        auto it = d.FindMember(key);
        if (it == d.MemberEnd() || !it->value.IsUint64() || it->value.GetUint64() > max)
            return std::nullopt;
        return it->value.GetUint64();
    };
    constexpr std::uint64_t k32 = 0xFFFFFFFFull;
    auto spawn = u("spawn_id", k32), node = u("node_guid", k32), entry = u("entry", k32), map = u("map_id", k32),
         actor = u("actor_phase_mask", k32), phase = u("phase_mask", k32), native = u("native_generation", UINT64_MAX),
         skill = u("skill_id", 65535), spell = u("spell_id", k32);
    if (!spawn || !node || !entry || !map || !actor || !phase || !native || !skill || !spell)
        return out;
    out.spawn = *spawn;
    out.node = *node;
    out.entry = static_cast<std::uint32_t>(*entry);
    out.map = static_cast<std::uint32_t>(*map);
    out.actor_phase = static_cast<std::uint32_t>(*actor);
    out.node_phase = static_cast<std::uint32_t>(*phase);
    out.native_generation = *native;
    out.skill = static_cast<std::uint32_t>(*skill);
    out.spell = static_cast<std::uint32_t>(*spell);
    out.ok = true;
    return out;
}

AdmitResult Denied(char const* reason)
{
    AdmitResult r;
    r.admitted = false;
    r.native_reason = reason;
    return r;
}

class GatherLease : public SoulHeldLease
{
public:
    // ExecuteSoulGathering: Lua presents a claimed soul plan; the motor owns all movement, normal casting and inventory
    // handling. The lease id is consumed (the protocol's boot tombstone) before admission, so a lost answer or a restart
    // never replays an uncertain attempt.
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Player* p = call.body;
        Params const params = ParseParams(paramsJson);
        if (!params.ok || call.expires_at_ms <= call.now_ms || call.expires_at_ms - call.now_ms > kMaxLeaseMs)
            return Denied("invalid_lease");
        if (!g_enabled || !Safe(p, {}) || !LoadReadyNow())
            return Denied("native_admission_unavailable");
        GameObject* node = p->GetMap()->GetGameObject(
            ObjectGuid::Create<HighGuid::GameObject>(params.map, params.entry, params.node));
        std::optional<Facts> facts = node ? Resource(p, node, true) : std::nullopt;
        if (!facts || Native(p) != params.native_generation || p->GetMapId() != params.map || PhaseOf(p) != params.actor_phase ||
            node->GetSpawnId() != params.spawn || node->GetEntry() != params.entry || PhaseOf(node) != params.node_phase ||
            p->IsNonMeleeSpellCast(false) || !p->GetLootGUID().IsEmpty() || Active(p) ||
            facts->req.skill != params.skill || facts->spell != params.spell)
            return Denied("native_state_changed");
        if (std::optional<AdmitResult> denied = TakeHold(call, SoulClass::kLeaseDefault | SoulClass::kMotor))
            return *denied;
        BodyGathering& b = BodyFor(p);
        Request req;
        req.id = *call.lease_id;
        req.node = params.node;
        req.generation = params.native_generation;
        req.expires = call.expires_at_ms;
        req.spawn = params.spawn;
        req.entry = params.entry;
        req.map = params.map;
        req.phase = params.actor_phase;
        req.skill = params.skill;
        req.spell = params.spell;
        if (!b.ledger.Admit(req, call.now_ms, true))
        {
            DropHold();
            return Denied("native_admission_rejected");
        }
        b.node = node->GetGUID();
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
        Playerbot::API(p).stop_movement(true);
#else
        p->StopMoving();
        p->GetMotionMaster()->Clear();
#endif
        AdmitResult r;
        r.admitted = true;
        r.native_reason = "walking";
        r.phase = "walking";   // the poll owns the motor; admission only starts it
        return r;
    }

    StepResult Step(LeaseCall const& call, std::string const& step, std::string const& paramsJson) override
    {
        StepResult r;
        if (step != "revoke")
        {
            r.ok = false;
            r.error = "unknown_step";
            return r;
        }
        // RevokeSoulGathering: stops only the exact native owner. Never clears another plan or replay.
        rapidjson::Document d;
        std::uint64_t generation = 0;
        if (!d.Parse(paramsJson.c_str()).HasParseError() && d.IsObject())
            if (auto it = d.FindMember("native_generation"); it != d.MemberEnd() && it->value.IsUint64())
                generation = it->value.GetUint64();
        Player* p = call.body;
        BodyGathering* b = p ? Body(p) : nullptr;
        bool const exact = b && b->ledger.request.id == *call.lease_id && b->ledger.Active() && generation &&
                           generation == Native(p) && generation == b->ledger.request.generation;
        if (!exact)
        {
            r.ok = false;
            r.error = "not_revoked";
            return r;
        }
        Stop(p, *b, "soul_plan_revoked");
        r.data_json = "{\"revoked\":true}";
        r.outcome = Terminal("failed", b->ledger.reason, ReceiptJson(p, b->ledger));
        return r;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& call) override
    {
        Player* p = call.body;
        BodyGathering* b = Body(p);
        if (!b || b->ledger.request.id != *call.lease_id)
            return Terminal("failed", "native_ledger_unavailable", {});
        Drive(p, *b, *call.lease_id, call.now_ms);
        Ledger const& l = b->ledger;
        if (l.phase == "completed" || l.phase == "failed")
            return Terminal(l.phase, l.reason, ReceiptJson(p, l));
        return LeaseOutcome{ l.phase, false, {}, {} };
    }

    void Cancel(LeaseCall const& call, std::string const& /*reason*/) override
    {
        if (call.body)
            if (BodyGathering* b = Body(call.body); b && b->ledger.request.id == *call.lease_id && b->ledger.Active())
                Stop(call.body, *b, "native_lease_cancelled");
        DropHold();
    }
};

// ---------- native time --------------------------------------------------------

// AiMmoNativeTime::Capture, the gather branch: the walking leg of the motor, then the real harvest cast on the node.
void CaptureGather(Player* p, NativeTime::Sample& s)
{
    if (!s.lease.empty())
        return;
    BodyGathering const* b = Body(p);
    if (!b || !b->ledger.Current(s.wall, Native(p), p->GetMapId(), PhaseOf(p)))
        return;
    Request const& r = b->ledger.request;
    GameObject* node = p->GetMap() ? p->GetMap()->GetGameObject(b->node) : nullptr;
    if (!node || !node->IsInWorld() || !node->isSpawned() || node->GetSpawnId() != r.spawn || node->GetEntry() != r.entry ||
        !p->InSamePhase(node))
        return;
    bool const walking = !p->IsNonMeleeSpellCast(false) && p->movespline && !p->movespline->Finalized();
    if (b->ledger.phase == "walking" && walking)
    {
        s.lease = r.id; s.adapter = "gather"; s.target = r.spawn; s.expires = r.expires;
    }
    else if (b->ledger.phase == "casting" && !p->isMoving() && p->GetDistance(node) <= INTERACTION_DISTANCE &&
             p->IsWithinLOSInMap(node))
    {
        Spell* cast = p->GetCurrentSpell(CURRENT_GENERIC_SPELL);
        // The same native Spell (its cast id), still preparing on this node with real cast time left.
        if (cast && cast->getState() == SPELL_STATE_PREPARING && cast->GetSpellInfo()->Id == r.spell &&
            cast->m_targets.GetGOTargetGUID() == b->node && cast->GetRemainingCastTime() > 0)
        {
            s.lease = r.id; s.adapter = "gather"; s.target = r.spawn; s.expires = r.expires;
            s.casting = true;
            s.cast = static_cast<std::uint64_t>(std::hash<ObjectGuid>{}(cast->m_castId)) | 1u;
            s.spell = r.spell;
            s.remaining = static_cast<std::uint64_t>(cast->GetRemainingCastTime());
        }
    }
    if (!s.lease.empty())
    {
        s.dx = node->GetPositionX(); s.dy = node->GetPositionY(); s.dz = node->GetPositionZ();
    }
}

} // namespace

void RegisterGatheringFamily(SoulProtocol& protocol)
{
    protocol.RegisterReader("gathering_nodes", &ReadNodes);
    LeaseAdapterSpec spec;
    spec.reader = "gathering_nodes";
    spec.steps = { { "revoke", { "walking", "casting", "looting" } } };
    spec.make = [] { return std::make_unique<GatherLease>(); };
    protocol.RegisterLeaseAdapter("gather", std::move(spec));
    NativeTime::RegisterContributor(NativeTime::Stage::SoloNavigation, &CaptureGather);
}

namespace Gathering
{

void Configure(std::string const& configJson)
{
    rapidjson::Document a;
    if (a.Parse(configJson.c_str()).HasParseError() || !a.IsObject())
        return;
    bool enabled = false;
    std::uint64_t limit = LoadLimit(nullptr);
    if (auto g = a.FindMember("soul_gathering"); g != a.MemberEnd() && g->value.IsObject())
    {
        if (auto e = g->value.FindMember("enabled"); e != g->value.MemberEnd() && e->value.IsBool())
            enabled = e->value.GetBool();
        if (auto m = g->value.FindMember("max_tick_ms"); m != g->value.MemberEnd() && m->value.IsUint64())
            limit = LoadLimit(std::to_string(m->value.GetUint64()).c_str());
    }
    if (enabled != g_enabled || limit != g_loadLimit)
        TC_LOG_INFO("server.worldserver", "[ai-soul-gathering] enabled={} max_tick_ms={}", enabled ? "on" : "off", limit);
    g_enabled = enabled;
    g_loadLimit = limit;
}

void OnLootItem(Player* player, Item* item)
{
    // Custody is recorded only after normal native inventory insertion, for the exact slot the motor handed over,
    // while the exact resource is still the body's loot source. Not a model claim or an inventory delta.
    std::uint64_t const custodian = g_custody.guid.load(std::memory_order_acquire);
    if (!player || !item || !custodian || player->GetGUID().GetCounter() != custodian ||
        item->GetEntry() != g_custody.item)
        return;
    BodyGathering* b = Body(player);
    if (!b)
        return;
    std::uint64_t const source = player->GetLootGUID() == b->node ? b->ledger.request.node : 0;
    b->ledger.Acquired(Adapter::EpochMs(), Native(player), player->GetMapId(), PhaseOf(player), source, g_custody.item,
                       g_custody.count, item->GetGUID().GetCounter());
}

} // namespace Gathering

} // namespace AiSoul
