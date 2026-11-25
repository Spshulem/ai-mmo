// SPDX-License-Identifier: GPL-2.0-or-later
// F13 professions / crafting and F14 reagent travel on WoW Forever. See
// AiSoulProfessions.h for the 3.3.5 sources and docs/ADAPTER_PROTOCOL_V2.md
// ("F13/F14") for the reader and lease contracts.
//
// Readers never mutate. Leases are the only native effects, each exactly once:
//   train_recipe   Trainer::TeachSpell (the normal payment path), immediate receipt
//   buy_reagent    Player::BuyItemFromVendorSlot (one vendor stack), immediate receipt
//   craft          one ordinary non-triggered cast, completion from the patch-0010 finish observer
//   reagent_travel walk to the nearest vendor selling the recipe input, bounded to five minutes
// A receipt carries native fields only; the sidecar reconciles inventory, money
// and skill the way the 3.3.5 Lua callers did. Ambiguous native calls are never
// retried here.
//
// Classic: recipes of Blacksmithing, Leatherworking, Alchemy, Tailoring,
// Engineering and Enchanting (3.3.5's list without Jewelcrafting 755 and
// Inscription 773); trainers teach the same list without Enchanting, as on 3.3.5.

#include "AiSoulProfessions.h"
#include "AiSoulAdapter.h"
#include "AiSoulLeaseGate.h"
#include "AiSoulProfessionsCore.h"
#include "AiSoulSnapshots.h"
#include "AiSoulWorldTick.h"

#include "Bag.h"
#include "Creature.h"
#include "CreatureData.h"
#include "DB2Stores.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "Item.h"
#include "Map.h"
#include "ObjectMgr.h"
#include "PhasingHandler.h"
#include "Player.h"
#include "Spell.h"
#include "SpellAuraDefines.h"
#include "SpellInfo.h"
#include "SpellMgr.h"
#include "Timer.h"
#include "Trainer.h"
#include "Util.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Api/PlayerbotAPI.h"
#include "Bot/BotRegistry.h"
#include "Fleet/OwnerRegistry.h"
#include "Services.h"
#endif

#include <rapidjson/document.h>

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <list>
#include <memory>
#include <optional>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace AiSoul::Professions
{

namespace
{

// ReadCraftRecipe's skill lines without Jewelcrafting (755) and Inscription (773), which Classic does not have.
constexpr std::uint32_t kRecipeSkills[] = { 164, 165, 171, 197, 202, 333 };
// CraftTraining's list (no Enchanting on 3.3.5 either), likewise without 755 / 773.
constexpr std::uint32_t kTrainingSkills[] = { 164, 165, 171, 197, 202 };
constexpr std::size_t kMaxIds = 16;
constexpr std::size_t kMaxKnownRecipes = 128;

template <std::size_t N>
bool In(std::uint32_t const (&list)[N], std::uint32_t v)
{
    return std::find(std::begin(list), std::end(list), v) != std::end(list);
}

// ---------- JSON -------------------------------------------------------------

struct Json
{
    std::string s = "{";
    bool first = true;
    void key(char const* k) { if (!first) s += ','; first = false; s += '"'; s += k; s += "\":"; }
    Json& u(char const* k, std::uint64_t v) { key(k); s += std::to_string(v); return *this; }
    Json& b(char const* k, bool v) { key(k); s += v ? "true" : "false"; return *this; }
    Json& d(char const* k, double v) { key(k); char buf[32]; std::snprintf(buf, sizeof(buf), "%.3f", std::isfinite(v) ? v : -1.0); s += buf; return *this; }
    Json& str(char const* k, std::string const& v) { key(k); s += JsonQuote(v); return *this; }
    Json& raw(char const* k, std::string const& v) { key(k); s += v; return *this; }
    std::string done() { return s + "}"; }
};

std::string Rows(std::vector<ItemCount> const& rows, char const* countKey = "count")
{
    std::string out = "[";
    for (std::size_t i = 0; i < rows.size(); ++i)
    {
        if (i)
            out += ',';
        out += "{\"item_id\":" + std::to_string(rows[i].item_id) + ",\"" + countKey + "\":" + std::to_string(rows[i].count) + "}";
    }
    return out + "]";
}

std::string RecipeJsonOf(Recipe const& r)
{
    Json j;
    j.u("spell_id", r.spell_id).u("skill_id", r.skill_id).u("required_rank", r.required_rank);
    j.raw("output", "{\"item_id\":" + std::to_string(r.output.item_id) + ",\"count\":" + std::to_string(r.output.count) + "}");
    j.raw("reagents", Rows(r.reagents));
    return j.done();
}

struct Params
{
    rapidjson::Document d;
    bool ok = false;

    explicit Params(std::string const* json)
    {
        ok = json && !d.Parse(json->c_str()).HasParseError() && d.IsObject();
    }
    explicit Params(std::string const& json) : Params(&json) { }

    bool has(char const* key) const { return ok && d.HasMember(key) && !d[key].IsNull(); }

    std::optional<std::uint64_t> uint(char const* key, std::uint64_t max = 0xFFFFFFFFull) const
    {
        if (!has(key) || !d[key].IsUint64() || d[key].GetUint64() > max)
            return std::nullopt;
        return d[key].GetUint64();
    }

    /** A strictly positive, duplicate-free id list of at most `maxLen`; absent = empty. nullopt = invalid. */
    std::optional<std::vector<std::uint32_t>> ids(char const* key, std::size_t maxLen = kMaxIds) const
    {
        std::vector<std::uint32_t> out;
        if (!has(key))
            return out;
        if (!d[key].IsArray() || d[key].Size() > maxLen)
            return std::nullopt;
        std::unordered_set<std::uint32_t> seen;
        for (auto const& v : d[key].GetArray())
        {
            if (!v.IsUint64() || !v.GetUint64() || v.GetUint64() > 0xFFFFFFFFull || !seen.insert(std::uint32_t(v.GetUint64())).second)
                return std::nullopt;
            out.push_back(std::uint32_t(v.GetUint64()));
        }
        return out;
    }

    bool flag(char const* key) const { return has(key) && d[key].IsBool() && d[key].GetBool(); }
};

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

// ---------- bodies -----------------------------------------------------------

bool BotBody(Player* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return p && p->IsInWorld() && p->GetSession() && p->GetSession()->IsBot() && Playerbot::Services::Initialized() &&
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

std::uint64_t Guid(WorldObject const* o)
{
    return o->GetGUID().GetCounter();
}

std::uint64_t Money(Player const* p)
{
    return p->GetMoney();
}

// ---------- recipes ----------------------------------------------------------

/** Player:ReadCraftRecipe: a known recipe with one deterministic CREATE_ITEM output and at least one reagent. */
std::optional<Recipe> ReadRecipe(Player* p, std::uint32_t spellId)
{
    if (!p->IsInWorld() || !p->HasSpell(spellId))
        return std::nullopt;
    SpellInfo const* spell = sSpellMgr->GetSpellInfo(spellId, DIFFICULTY_NONE);
    if (!spell)
        return std::nullopt;
    std::uint32_t skill = 0, rank = 0;
    auto bounds = sSpellMgr->GetSkillLineAbilityMapBounds(spellId);
    for (auto it = bounds.first; it != bounds.second; ++it)
    {
        SkillLineAbilityEntry const* ability = it->second;
        std::uint32_t const candidate = ability->SkillLine;
        if (!In(kRecipeSkills, candidate))
            continue;
        std::uint32_t const required = std::max<std::int32_t>(1, ability->MinSkillLineRank);
        if (skill && (skill != candidate || rank != required))
            return std::nullopt;
        skill = candidate;
        rank = required;
    }
    if (!skill || !p->GetSkillValue(skill) || p->GetSkillValue(skill) < rank)
        return std::nullopt;
    Recipe r;
    r.spell_id = spellId;
    r.skill_id = skill;
    r.required_rank = rank;
    for (SpellEffectInfo const& effect : spell->GetEffects())
    {
        if (!effect.IsEffect())
            continue;
        // DieSides > 1 / per-level / per-combo-point counts on 3.3.5 = Scaling.Variance / RealPointsPerLevel /
        // PointsPerResource here: a random or scaled output is not one craft's fixed product.
        if (r.output.item_id || effect.Effect != SPELL_EFFECT_CREATE_ITEM || !effect.ItemType || effect.Scaling.Variance != 0.0f ||
            effect.RealPointsPerLevel != 0.0f || effect.PointsPerResource != 0.0f)
            return std::nullopt;
        std::int32_t const output = effect.CalcValueAsInt(p);
        if (output <= 0 || output > 100000)
            return std::nullopt;
        r.output = { effect.ItemType, std::uint32_t(output) };
    }
    if (!r.output.item_id || !sObjectMgr->GetItemTemplate(r.output.item_id))
        return std::nullopt;
    for (std::size_t i = 0; i < spell->Reagent.size(); ++i)
        if (spell->Reagent[i] > 0)
        {
            if (spell->ReagentCount[i] <= 0 || spell->ReagentCount[i] > 100000 ||
                !sObjectMgr->GetItemTemplate(std::uint32_t(spell->Reagent[i])))
                return std::nullopt;
            r.reagents.push_back({ std::uint32_t(spell->Reagent[i]), std::uint32_t(spell->ReagentCount[i]) });
        }
    if (r.reagents.empty())
        return std::nullopt;
    return r;
}

/** One CREATE_ITEM effect and nothing else (CraftTraining / CraftReagentPurchase / SetReagentTarget). */
bool SingleCreate(SpellInfo const* spell)
{
    unsigned creates = 0;
    for (SpellEffectInfo const& effect : spell->GetEffects())
        if (effect.IsEffect())
        {
            if (effect.Effect != SPELL_EFFECT_CREATE_ITEM || !effect.ItemType)
                return false;
            ++creates;
        }
    return creates == 1;
}

/** The recipe's count of `item` (0 none, nullopt when it is listed twice). */
std::optional<std::uint32_t> NeededOf(SpellInfo const* spell, std::uint32_t item)
{
    std::uint32_t needed = 0;
    for (std::size_t i = 0; i < spell->Reagent.size(); ++i)
        if (spell->Reagent[i] > 0 && std::uint32_t(spell->Reagent[i]) == item)
        {
            if (needed)
                return std::nullopt;
            needed = std::uint32_t(std::max<std::int32_t>(0, spell->ReagentCount[i]));
        }
    return needed;
}

// ---------- inventory --------------------------------------------------------

/** Backpack then the four equipped bags (never bank or equipment); false when a bag reports an impossible size. */
template <typename F>
bool ForEachCarried(Player* p, F&& visit)
{
    std::uint8_t const end = INVENTORY_SLOT_ITEM_START + p->GetInventorySlotCount();
    for (std::uint8_t slot = INVENTORY_SLOT_ITEM_START; slot < end && slot < INVENTORY_SLOT_ITEM_END; ++slot)
        if (Item* item = p->GetItemByPos(INVENTORY_SLOT_BAG_0, slot))
            visit(std::uint8_t(INVENTORY_SLOT_BAG_0), slot, item);
    for (std::uint8_t bag = INVENTORY_SLOT_BAG_START; bag < INVENTORY_SLOT_BAG_END; ++bag)
    {
        Bag* container = p->GetBagByPos(bag);
        if (!container)
            continue;
        std::uint32_t const size = container->GetBagSize();
        if (size > 36)
            return false;
        for (std::uint32_t slot = 0; slot < size; ++slot)
            if (Item* item = container->GetItemByPos(std::uint8_t(slot)))
                visit(bag, std::uint8_t(slot), item);
    }
    return true;
}

/** Stock a trade may move: tradeable, not soulbound or account bound, and not needed by a current quest. */
bool Tradeable(Player* p, Item* item)
{
    return item->CanBeTraded() && !item->IsSoulBound() && !item->IsBoundAccountWide() && !p->HasQuestForItem(item->GetEntry());
}

// ---------- creatures --------------------------------------------------------

/** GetCreaturesInRange(range): alive creatures, nearest first, at most 32. */
std::vector<Creature*> Nearby(Player* p, float range, std::uint32_t entry = 0)
{
    std::list<Creature*> found;
    FindCreatureOptions options;
    options.IsAlive = FindCreatureAliveState::Alive;
    if (entry)
        options.CreatureId = entry;
    p->GetCreatureListWithOptionsInGrid(found, range, options);
    std::vector<Creature*> out(found.begin(), found.end());
    std::sort(out.begin(), out.end(), [p](Creature* a, Creature* b) { return p->GetDistance(a) < p->GetDistance(b); });
    if (out.size() > kNearbyMax)
        out.resize(kNearbyMax);
    return out;
}

Creature* NearbyByGuid(Player* p, std::uint64_t guid)
{
    for (Creature* c : Nearby(p, kNearbyYards))
        if (Guid(c) == guid)
            return c;
    return nullptr;
}

// ---------- training (CraftTraining) ----------------------------------------

struct TrainQuote
{
    std::uint64_t trainer_guid = 0;
    std::uint32_t trainer_entry = 0, spell_id = 0, skill_id = 0, cost = 0;
    std::uint64_t money_before = 0;
};

// Trainer::GetSpellState == Available plus CanTeachSpell's free profession point rule (both private on the core;
// the native TeachSpell still applies them itself).
bool Teachable(Player const* p, Trainer::Trainer const* trainer, Trainer::Spell const& offer)
{
    if (p->HasSpell(offer.SpellId) || !(trainer->GetClassMask() & p->GetClassMask()) || !p->IsSpellFitByClassAndRace(offer.SpellId))
        return false;
    if (offer.ReqSkillLine && p->GetBaseSkillValue(offer.ReqSkillLine) < offer.ReqSkillRank)
        return false;
    for (std::uint32_t ability : offer.ReqAbility)
        if (ability && !p->HasSpell(ability))
            return false;
    if (p->GetLevel() < offer.ReqLevel)
        return false;
    SpellInfo const* info = sSpellMgr->GetSpellInfo(offer.SpellId, DIFFICULTY_NONE);
    return info && (!info->IsPrimaryProfessionFirstRank() || p->GetFreePrimaryProfessionPoints());
}

std::optional<TrainQuote> QuoteTraining(Player* p, Creature* npc, std::uint32_t spellId, std::uint32_t maxCost, std::uint32_t reserve)
{
    if (!npc || !p->IsInWorld() || !p->IsAlive() || p->IsInCombat() || p->HasSpell(spellId) ||
        p->GetNPCIfCanInteractWith(npc->GetGUID(), UNIT_NPC_FLAG_TRAINER, UNIT_NPC_FLAG_2_NONE) != npc)
        return std::nullopt;
    Trainer::Trainer const* trainer = sObjectMgr->GetTrainer(sObjectMgr->GetCreatureDefaultTrainer(npc->GetEntry()));
    if (!trainer || trainer->GetType() != Trainer::Type::Tradeskill)
        return std::nullopt;
    Trainer::Spell const* offer = nullptr;
    for (Trainer::Spell const& s : trainer->GetSpells())
        if (s.SpellId == spellId)
            offer = &s;
    SpellInfo const* spell = sSpellMgr->GetSpellInfo(spellId, DIFFICULTY_NONE);
    if (!offer || !spell || offer->IsCastable() || !Teachable(p, trainer, *offer))
        return std::nullopt;
    std::uint32_t const skill = offer->ReqSkillLine;
    if (!In(kTrainingSkills, skill) || !p->GetSkillValue(skill) || !SingleCreate(spell))
        return std::nullopt;
    double const quoted = offer->MoneyCost * double(p->GetReputationPriceDiscount(npc));
    if (!std::isfinite(quoted) || quoted < 0 || quoted > 2147483647.0)
        return std::nullopt;
    TrainQuote q;
    q.cost = std::uint32_t(quoted);   // TeachSpell: int64(MoneyCost * discount)
    q.money_before = Money(p);
    if (!Funded(q.cost, maxCost, reserve, q.money_before))
        return std::nullopt;
    q.trainer_guid = Guid(npc);
    q.trainer_entry = npc->GetEntry();
    q.spell_id = spellId;
    q.skill_id = skill;
    return q;
}

std::string TrainQuoteJson(TrainQuote const& q)
{
    Json j;
    j.u("trainer_guid", q.trainer_guid).u("trainer_entry", q.trainer_entry).u("spell_id", q.spell_id).u("skill_id", q.skill_id)
        .u("quoted_cost", q.cost).u("money_before", q.money_before).b("attempted", false).b("learned", false);
    return j.done();
}

struct TrainArgs
{
    std::uint32_t spell = 0, maxCost = 0, reserve = 0;
    std::optional<std::uint64_t> trainer;
    bool ok = false;
};

TrainArgs ParseTrain(Params const& p)
{
    TrainArgs a;
    auto spell = p.uint("spell_id"), cap = p.uint("max_cost", 2147483647), reserve = p.uint("reserve", 2147483647);
    if (!spell || !*spell || !cap || !reserve)
        return a;
    a.spell = std::uint32_t(*spell);
    a.maxCost = std::uint32_t(*cap);
    a.reserve = std::uint32_t(*reserve);
    a.trainer = p.uint("trainer_guid", ~0ull);
    a.ok = true;
    return a;
}

// ---------- reagent purchase (CraftReagentPurchase) -------------------------

struct BuyQuote
{
    std::uint64_t vendor_guid = 0;
    std::uint32_t vendor_entry = 0, spell_id = 0, item_id = 0, slot = 0, buy_count = 0, owned_before = 0, cost = 0;
    std::uint64_t money_before = 0;
};

/** BuyItemFromVendorSlot's charge for `count` items of `proto` at `npc` (whole stacks round, reputation, auras, legacy perk). */
std::uint64_t VendorPrice(Player* p, Creature* npc, ItemTemplate const* proto, std::uint32_t count)
{
    std::uint64_t const base = proto->GetBuyPrice();
    if (!base)
        return 0;
    std::uint64_t price = (base * count + proto->GetBuyCount() - 1) / proto->GetBuyCount();
    price = std::uint64_t(std::floor(double(price) * p->GetReputationPriceDiscount(npc)));
    price = std::max<std::uint64_t>(1, price);
    if (float mod = p->GetTotalAuraModifier(SPELL_AURA_MOD_VENDOR_ITEMS_PRICES))
        price -= CalculatePct(price, mod);
    price = p->ApplyClassicLegacyPriceMod(price, 0);
    return std::max<std::uint64_t>(1, price);
}

std::optional<BuyQuote> QuoteReagent(Player* p, Creature* npc, std::uint32_t spellId, std::uint32_t itemId, std::uint32_t maxCost,
                                     std::uint32_t reserve)
{
    if (!npc || !p->IsInWorld() || !p->IsAlive() || p->IsInCombat() || !p->HasSpell(spellId) || !p->GetSession() ||
        p->GetNPCIfCanInteractWith(npc->GetGUID(), UNIT_NPC_FLAG_VENDOR, UNIT_NPC_FLAG_2_NONE) != npc)
        return std::nullopt;
    SpellInfo const* spell = sSpellMgr->GetSpellInfo(spellId, DIFFICULTY_NONE);
    ItemTemplate const* proto = sObjectMgr->GetItemTemplate(itemId);
    if (!spell || !proto || !proto->GetBuyCount() || proto->GetBuyCount() > 20 || !SingleCreate(spell))
        return std::nullopt;
    std::optional<std::uint32_t> needed = NeededOf(spell, itemId);
    std::uint32_t const owned = p->GetItemCount(itemId, true);
    if (!needed || !PurchaseFits(*needed, owned, proto->GetBuyCount()))
        return std::nullopt;
    VendorItemData const* items = npc->GetVendorItems();
    if (!items || items->GetItemCount() > 4096)
        return std::nullopt;
    for (std::uint32_t slot = 0; slot < items->GetItemCount(); ++slot)
    {
        VendorItem const* offer = items->GetItem(slot);
        if (!offer || offer->item != itemId || offer->ExtendedCost)
            continue;
        if (offer->maxcount && npc->GetVendorItemCurrentCount(offer) < proto->GetBuyCount())
            return std::nullopt;
        std::uint64_t const cost = VendorPrice(p, npc, proto, proto->GetBuyCount());
        BuyQuote q;
        q.money_before = Money(p);
        if (cost > 2147483647ull || !Funded(cost, maxCost, reserve, q.money_before))
            return std::nullopt;
        q.vendor_guid = Guid(npc);
        q.vendor_entry = npc->GetEntry();
        q.spell_id = spellId;
        q.item_id = itemId;
        q.slot = slot;
        q.buy_count = proto->GetBuyCount();
        q.owned_before = owned;
        q.cost = std::uint32_t(cost);
        return q;
    }
    return std::nullopt;
}

std::string BuyQuoteJson(BuyQuote const& q)
{
    Json j;
    j.u("vendor_guid", q.vendor_guid).u("vendor_entry", q.vendor_entry).u("spell_id", q.spell_id).u("item_id", q.item_id)
        .u("vendor_slot", q.slot).u("buy_count", q.buy_count).u("owned_before", q.owned_before).u("quoted_cost", q.cost)
        .u("money_before", q.money_before).b("attempted", false);
    return j.done();
}

struct BuyArgs
{
    std::uint32_t spell = 0, item = 0, maxCost = 0, reserve = 0;
    std::optional<std::uint64_t> vendor;
    bool ok = false;
};

BuyArgs ParseBuy(Params const& p)
{
    BuyArgs a;
    auto spell = p.uint("spell_id"), item = p.uint("item_id"), cap = p.uint("max_cost", 2147483647), reserve = p.uint("reserve", 2147483647);
    if (!spell || !*spell || !item || !*item || !cap || !reserve)
        return a;
    a.spell = std::uint32_t(*spell);
    a.item = std::uint32_t(*item);
    a.maxCost = std::uint32_t(*cap);
    a.reserve = std::uint32_t(*reserve);
    a.vendor = p.uint("vendor_guid", ~0ull);
    a.ok = true;
    return a;
}

// ---------- reagent travel state (PlayerbotAI::reagentTravel) ---------------

struct TravelState
{
    std::uint64_t native_generation = 0;
    ReagentLease lease;
    std::string lease_id;
    std::uint32_t map = 0;
    float x = 0, y = 0, z = 0;
    std::uint64_t vendor_spawn = 0;
    std::uint32_t last_move_ms = 0;
};

std::unordered_map<std::uint64_t, TravelState> g_travel;

/** The body's reagent intention for its current BotAI (a relog starts empty, as a new PlayerbotAI did). */
TravelState& TravelOf(Player const* p)
{
    TravelState& s = g_travel[Guid(p)];
    std::uint64_t const native = Adapter::NativeGenerationOf(p);
    if (s.native_generation != native)
        s = TravelState{ native };
    return s;
}

TravelState const* ActiveTravel(Player const* p)
{
    auto it = g_travel.find(Guid(p));
    return it != g_travel.end() && it->second.native_generation == Adapter::NativeGenerationOf(p) && it->second.lease.valid
        ? &it->second : nullptr;
}

struct VendorSpawn
{
    CreatureData const* data = nullptr;
    float distance = 0;
};

/** SelectAiMmoReagentVendor: the nearest non-hostile spawned vendor on this map within 5000 yd that sells the item. */
VendorSpawn SelectVendor(Player* p, std::uint32_t item)
{
    VendorSpawn best;
    float nearest = kVendorSearchYards;
    for (auto const& [spawnId, spawn] : sObjectMgr->GetAllCreatureData())
    {
        (void)spawnId;
        if (spawn.mapId != p->GetMapId() || !PhasingHandler::InDbPhaseShift(p, spawn.phaseUseFlags, spawn.phaseId, spawn.phaseGroup))
            continue;
        CreatureTemplate const* info = sObjectMgr->GetCreatureTemplate(spawn.id);
        if (!info || !(info->npcflag & UNIT_NPC_FLAG_VENDOR))
            continue;
        FactionTemplateEntry const* faction = sFactionTemplateStore.LookupEntry(info->faction);
        if (!faction || WorldObject::GetFactionReactionTo(faction, p) < REP_NEUTRAL)
            continue;
        VendorItemData const* stock = sObjectMgr->GetNpcVendorItemList(spawn.id);
        bool sells = false;
        if (stock)
            for (VendorItem const& offer : stock->m_items)
                if (offer.item == item)
                {
                    sells = true;
                    break;
                }
        if (!sells)
            continue;
        float const distance = p->GetDistance(spawn.spawnPoint.GetPositionX(), spawn.spawnPoint.GetPositionY(),
                                              spawn.spawnPoint.GetPositionZ());
        if (distance >= 0 && distance < nearest)
        {
            nearest = distance;
            best = { &spawn, distance };
        }
    }
    return best;
}

/** The activity allowance's eligibility (mod-playerbots-reagent-activity / -priority), without its combat pause. */
bool TravelEligible(Player* p, std::uint32_t spell)
{
    return BotBody(p) && p->IsAlive() && !p->GetGroup() && !p->InBattleground() && !p->InBattlegroundQueue() &&
           !OwnedCompanion(p) && p->GetMap() && p->GetMap()->GetEntry() && p->GetMap()->GetEntry()->IsWorldMap() &&
           p->HasSpell(spell);
}

// ---------- readers ----------------------------------------------------------

/**
 * craft_inventory {recipe_ids[≤16], supply_item_ids[≤16], skill_ids[≤16], spell_id?, known?}: 17_profession_observation.lua F.snapshot's
 * native part (ReadCraftRecipe for each id, the recipes' skill ranks, tradeable carried stock of every tracked item)
 * plus the carried counts 26_craft_production.lua reads. With `spell_id`, that one recipe and the craft fence.
 */
ReaderResult ReadCraftInventory(ReaderCall const& call)
{
    Player* p = call.body;
    if (!BotBody(p))
        return Fail("actor_unavailable");
    Params params(call.params);
    auto recipeIds = params.ids("recipe_ids");
    auto supplyIds = params.ids("supply_item_ids");
    auto spell = params.uint("spell_id");
    auto skillIds = params.ids("skill_ids");
    bool const known = params.flag("known");
    if (!params.ok || !recipeIds || !supplyIds || !skillIds || (params.has("spell_id") && (!spell || !*spell)))
        return Fail("invalid_params");
    if (spell)
        recipeIds = std::vector<std::uint32_t>{ std::uint32_t(*spell) };
    else if (known)
    {
        // Every known craft recipe (bounded), for the Classic derivation of the operator trial's recipe chain.
        recipeIds->clear();
        for (auto const& [id, spellState] : p->GetSpellMap())
            if (spellState.state != PLAYERSPELL_REMOVED && spellState.active && recipeIds->size() < kMaxKnownRecipes &&
                ReadRecipe(p, id))
                recipeIds->push_back(id);
        std::sort(recipeIds->begin(), recipeIds->end());
    }
    std::vector<Recipe> recipes;
    std::vector<std::uint32_t> tracked;
    auto track = [&](std::uint32_t id) { if (std::find(tracked.begin(), tracked.end(), id) == tracked.end()) tracked.push_back(id); };
    for (std::uint32_t id : *supplyIds)
        track(id);
    std::vector<ItemCount> skills;
    for (std::uint32_t id : *recipeIds)
        if (std::optional<Recipe> r = ReadRecipe(p, id))
        {
            recipes.push_back(*r);
            if (std::none_of(skills.begin(), skills.end(), [&](ItemCount const& s) { return s.item_id == r->skill_id; }))
                skills.push_back({ r->skill_id, p->GetSkillValue(r->skill_id) });
            track(r->output.item_id);
            for (ItemCount const& in : r->reagents)
                track(in.item_id);
        }
    std::unordered_map<std::uint32_t, std::uint64_t> tradeable;
    bool const scanned = ForEachCarried(p, [&](std::uint8_t, std::uint8_t, Item* item) {
        if (std::find(tracked.begin(), tracked.end(), item->GetEntry()) != tracked.end() && Tradeable(p, item))
            tradeable[item->GetEntry()] += item->GetCount();
    });
    if (!scanned)
        return Fail("inventory_unavailable");
    std::sort(tracked.begin(), tracked.end());
    std::sort(skills.begin(), skills.end(), [](ItemCount const& a, ItemCount const& b) { return a.item_id < b.item_id; });
    std::vector<ItemCount> stock, carried;
    for (std::uint32_t id : tracked)
    {
        if (auto it = tradeable.find(id); it != tradeable.end())
            stock.push_back({ id, std::uint32_t(std::min<std::uint64_t>(it->second, 0xFFFFFFFFull)) });
        carried.push_back({ id, p->GetItemCount(id, false) });
    }
    std::string recipeRows = "[";
    for (std::size_t i = 0; i < recipes.size(); ++i)
        recipeRows += (i ? "," : "") + RecipeJsonOf(recipes[i]);
    recipeRows += "]";
    std::string skillRows = "[";
    for (std::size_t i = 0; i < skills.size(); ++i)
        skillRows += (i ? ",{" : "{") + std::string("\"skill_id\":") + std::to_string(skills[i].item_id) + ",\"rank\":" +
                     std::to_string(skills[i].count) + "}";
    skillRows += "]";
    ReaderResult r;
    Json j;
    std::string skillValues = "[";
    for (std::size_t i = 0; i < skillIds->size(); ++i)
        skillValues += (i ? ",{" : "{") + std::string("\"skill_id\":") + std::to_string((*skillIds)[i]) + ",\"rank\":" +
                       std::to_string(p->GetSkillValue((*skillIds)[i])) + "}";
    skillValues += "]";
    j.u("observed_at_ms", call.now_ms).raw("recipes", recipeRows).raw("skills", skillRows).raw("skill_values", skillValues)
        .raw("tradeable", Rows(stock))
        .raw("carried", Rows(carried)).u("map_id", p->GetMapId()).u("instance_id", p->GetInstanceId());
    if (spell && !recipes.empty())
    {
        Recipe const& recipe = recipes.front();
        std::vector<ItemCount> inputs;
        for (ItemCount const& in : recipe.reagents)
            inputs.push_back({ in.item_id, p->GetItemCount(in.item_id, false) });
        r.snapshot = CraftSnapshot(p->GetMapId(), p->GetInstanceId(), recipe, p->GetSkillValue(recipe.skill_id),
                                   p->GetItemCount(recipe.output.item_id, false), inputs);
        j.str("snapshot", r.snapshot);
    }
    r.json = j.done();
    return r;
}

/** trainer_quote {spell_id, max_cost, reserve, trainer_guid?}: Player:QuoteCraftRecipe at each creature within 10 yd. */
ReaderResult ReadTrainerQuote(ReaderCall const& call)
{
    Player* p = call.body;
    if (!BotBody(p))
        return Fail("actor_unavailable");
    Params params(call.params);
    TrainArgs a = ParseTrain(params);
    if (!params.ok || !a.ok)
        return Fail("invalid_params");
    std::string rows = "[";
    std::size_t n = 0;
    ReaderResult r;
    for (Creature* c : Nearby(p, kNearbyYards))
        if (std::optional<TrainQuote> q = QuoteTraining(p, c, a.spell, a.maxCost, a.reserve))
        {
            rows += (n++ ? "," : "") + TrainQuoteJson(*q);
            if (a.trainer && *a.trainer == q->trainer_guid)
                r.snapshot = TrainSnapshot(q->trainer_guid, p->GetMapId(), p->GetInstanceId(), q->spell_id, q->skill_id, q->cost);
        }
    rows += "]";
    Json j;
    j.u("observed_at_ms", call.now_ms).raw("quotes", rows).u("map_id", p->GetMapId()).u("instance_id", p->GetInstanceId());
    if (!r.snapshot.empty())
        j.str("snapshot", r.snapshot);
    r.json = j.done();
    return r;
}

/** reagent_quote {spell_id, item_id, max_cost, reserve, vendor_guid?}: the recipe, its skill rank and Player:QuoteCraftReagent quotes. */
ReaderResult ReadReagentQuote(ReaderCall const& call)
{
    Player* p = call.body;
    if (!BotBody(p))
        return Fail("actor_unavailable");
    Params params(call.params);
    BuyArgs a = ParseBuy(params);
    if (!params.ok || !a.ok)
        return Fail("invalid_params");
    std::optional<Recipe> recipe = ReadRecipe(p, a.spell);
    std::string rows = "[";
    std::size_t n = 0;
    ReaderResult r;
    if (recipe)
        for (Creature* c : Nearby(p, kNearbyYards))
            if (std::optional<BuyQuote> q = QuoteReagent(p, c, a.spell, a.item, a.maxCost, a.reserve))
            {
                rows += (n++ ? "," : "") + BuyQuoteJson(*q);
                if (a.vendor && *a.vendor == q->vendor_guid)
                    r.snapshot = BuySnapshot(q->vendor_guid, p->GetMapId(), p->GetInstanceId(), *recipe, q->item_id, q->slot,
                                             q->buy_count, q->owned_before, q->cost);
            }
    rows += "]";
    Json j;
    j.u("observed_at_ms", call.now_ms).raw("recipe", recipe ? RecipeJsonOf(*recipe) : std::string("null"))
        .u("skill_rank", recipe ? p->GetSkillValue(recipe->skill_id) : 0).raw("quotes", rows)
        .u("map_id", p->GetMapId()).u("instance_id", p->GetInstanceId());
    if (!r.snapshot.empty())
        j.str("snapshot", r.snapshot);
    r.json = j.done();
    return r;
}

/** nearby_npcs {range ≤ 10, entry?}: GetCreaturesInRange, nearest first, at most 32. */
ReaderResult ReadNearbyNpcs(ReaderCall const& call)
{
    Player* p = call.body;
    if (!BotBody(p))
        return Fail("actor_unavailable");
    Params params(call.params);
    auto range = params.uint("range", 10);
    auto entry = params.uint("entry");
    if (!params.ok || (params.has("range") && (!range || !*range)) || (params.has("entry") && !entry))
        return Fail("invalid_params");
    std::string rows = "[";
    std::size_t n = 0;
    for (Creature* c : Nearby(p, range ? float(*range) : kNearbyYards, entry ? std::uint32_t(*entry) : 0))
    {
        Json row;
        row.u("guid", Guid(c)).u("entry", c->GetEntry()).u("npc_flags", std::uint64_t(c->GetNpcFlags())).d("distance", p->GetDistance(c));
        rows += (n++ ? "," : "") + row.done();
    }
    rows += "]";
    ReaderResult r;
    Json j;
    j.u("observed_at_ms", call.now_ms).raw("npcs", rows);
    r.json = j.done();
    return r;
}

// ---------- train_recipe -------------------------------------------------------

class TrainRecipeLease : public SoulHeldLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Player* p = call.body;
        Params params(paramsJson);
        TrainArgs a = ParseTrain(params);
        if (!params.ok || !a.ok || !a.trainer)
            return Denied("invalid_lease");
        if (!BotBody(p))
            return Denied("actor_unavailable");
        if (std::optional<AdmitResult> denied = TakeHold(call, SoulClass::kErrand))
            return *denied;
        // Resolve a fresh nearby creature; never keep a native pointer across the sidecar's handshake.
        Creature* npc = NearbyByGuid(p, *a.trainer);
        std::optional<TrainQuote> q = npc ? QuoteTraining(p, npc, a.spell, a.maxCost, a.reserve) : std::nullopt;
        if (!q)
        {
            DropHold();
            return Denied(npc ? "quote_changed" : "trainer_unavailable");
        }
        // The native eligibility and payment path; no Playerbot shortcut, no retries.
        Trainer::Trainer const* trainer = sObjectMgr->GetTrainer(sObjectMgr->GetCreatureDefaultTrainer(npc->GetEntry()));
        trainer->TeachSpell(npc, p, a.spell);
        Json receipt;
        receipt.b("attempted", true).b("learned", p->HasSpell(a.spell)).u("spell_id", a.spell).u("skill_id", q->skill_id)
            .u("trainer_guid", q->trainer_guid).u("quoted_cost", q->cost).u("money_before", q->money_before).u("money_after", Money(p));
        AdmitResult r;
        r.admitted = true;
        r.native_reason = "training_attempted";
        r.immediate = true;
        r.outcome = Terminal("completed", "training_attempted", receipt.done());
        return r;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& /*call*/) override { return std::nullopt; }
    void Cancel(LeaseCall const& /*call*/, std::string const& /*reason*/) override { DropHold(); }
};

// ---------- buy_reagent --------------------------------------------------------

class BuyReagentLease : public SoulHeldLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Player* p = call.body;
        Params params(paramsJson);
        BuyArgs a = ParseBuy(params);
        if (!params.ok || !a.ok || !a.vendor)
            return Denied("invalid_lease");
        if (!BotBody(p))
            return Denied("actor_unavailable");
        // The body's own reagent trip for this recipe input holds it: the purchase at the end of that trip is the trip's
        // purpose (3.3.5: the trial buys while reagentTravel is still valid). Anyone else's hold denies.
        TravelState const* trip = ActiveTravel(p);
        bool const ownTrip = trip && trip->lease.spell == a.spell && trip->lease.item == a.item;
        if (!ownTrip)
            if (std::optional<AdmitResult> denied = TakeHold(call, SoulClass::kErrand))
                return *denied;
        Creature* npc = NearbyByGuid(p, *a.vendor);
        std::optional<Recipe> recipe = ReadRecipe(p, a.spell);
        std::optional<BuyQuote> q = npc && recipe ? QuoteReagent(p, npc, a.spell, a.item, a.maxCost, a.reserve) : std::nullopt;
        if (!q)
        {
            DropHold();
            return Denied(!npc ? "vendor_unavailable" : !recipe ? "recipe_changed" : "quote_changed");
        }
        // The core's return value describes limited stock, not purchase success: observe item and money deltas.
        p->BuyItemFromVendorSlot(npc->GetGUID(), q->slot, q->item_id, q->buy_count, NULL_BAG, NULL_SLOT);
        Json receipt;
        receipt.b("attempted", true).u("spell_id", a.spell).u("item_id", a.item).u("vendor_guid", q->vendor_guid)
            .u("vendor_slot", q->slot).u("buy_count", q->buy_count).u("owned_before", q->owned_before)
            .u("owned_after", p->GetItemCount(a.item, true)).u("quoted_cost", q->cost).u("money_before", q->money_before)
            .u("money_after", Money(p));
        AdmitResult r;
        r.admitted = true;
        r.native_reason = "purchase_attempted";
        r.immediate = true;
        r.outcome = Terminal("completed", "purchase_attempted", receipt.done());
        return r;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& /*call*/) override { return std::nullopt; }
    void Cancel(LeaseCall const& /*call*/, std::string const& /*reason*/) override { DropHold(); }
};

// ---------- craft (StartCraftRecipe) -------------------------------------------

bool EnvEquals(char const* key, std::string const& value)
{
    char const* v = std::getenv(key);
    return v && value == v;
}

class CraftLease : public SoulHeldLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Player* p = call.body;
        Params params(paramsJson);
        auto spell = params.uint("spell_id");
        std::string const trial = params.has("trial_id") && params.d["trial_id"].IsString() ? params.d["trial_id"].GetString() : "";
        if (!params.ok || !spell || !*spell)
            return Denied("invalid_lease");
        // The exact configured production trial with native evidence on (AiMmoCraftCast.h), never a general cast permit.
        if (trial.size() != 36 || !EnvEquals("LIVING_WORLD_PRODUCTION_TRIAL_ID", trial) ||
            !EnvEquals("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED", "1"))
            return Denied("production_trial_disabled");
        if (!BotBody(p) || !p->IsAlive() || p->IsInCombat() || p->isMoving() || p->IsInFlight() || p->GetGroup() ||
            p->GetTradeData() || p->IsNonMeleeSpellCast(false))
            return Denied("actor_busy");
        std::optional<Recipe> recipe = ReadRecipe(p, std::uint32_t(*spell));
        SpellInfo const* info = sSpellMgr->GetSpellInfo(std::uint32_t(*spell), DIFFICULTY_NONE);
        if (!recipe || !info)
            return Denied("recipe_unavailable");
        if (std::optional<AdmitResult> denied = TakeHold(call, SoulClass::kErrand | SoulClass::kMotor))
            return *denied;
        recipe_ = *recipe;
        // An ordinary non-triggered cast. The observer is attached before prepare(); the core owns the Spell from here,
        // including failed and instant casts, and it is never dereferenced afterwards. Preparation is not success.
        Spell* cast = new Spell(p, info, TRIGGERED_NONE);
        completion_ = cast->ObserveAiSoulFinish();
        SpellCastTargets targets;
        targets.SetUnitTarget(p);
        cast->prepare(targets);
        AdmitResult r;
        r.admitted = true;
        r.native_reason = "cast_prepared";
        r.phase = "casting";
        return r;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& call) override
    {
        Completion const state = completion_ ? ReadFinish(*completion_) : Completion::Pending;
        if (state == Completion::Pending)
            return std::nullopt;   // a lost observation stays pending; the lease expiry is indeterminate, never success
        Player* p = call.body;
        std::vector<ItemCount> carried;
        for (ItemCount const& in : recipe_.reagents)
            carried.push_back({ in.item_id, p->GetItemCount(in.item_id, false) });
        Json receipt;
        receipt.str("cast", CompletionName(state)).u("spell_id", recipe_.spell_id).u("skill_id", recipe_.skill_id)
            .u("skill_after", p->GetSkillValue(recipe_.skill_id)).raw("inputs_after", Rows(carried))
            .raw("output_after", "{\"item_id\":" + std::to_string(recipe_.output.item_id) + ",\"count\":" +
                                 std::to_string(p->GetItemCount(recipe_.output.item_id, false)) + "}")
            .u("map_id", p->GetMapId()).u("instance_id", p->GetInstanceId());
        return state == Completion::Succeeded ? Terminal("completed", "cast_succeeded", receipt.done())
                                              : Terminal("failed", "cast_failed", receipt.done());
    }

    void Cancel(LeaseCall const& /*call*/, std::string const& /*reason*/) override { DropHold(); }

private:
    Recipe recipe_;
    std::shared_ptr<std::atomic<std::uint8_t> const> completion_;
};

// ---------- reagent_travel (SetReagentTarget + the activity allowance) ---------

class ReagentTravelLease : public SoulHeldLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Player* p = call.body;
        Params params(paramsJson);
        auto spellId = params.uint("spell_id"), itemId = params.uint("item_id");
        if (!params.ok || !spellId || !*spellId || !itemId || !*itemId)
            return Denied("invalid_lease");
        if (!BotBody(p))
            return Denied("actor_unavailable");
        TravelState& s = TravelOf(p);
        std::uint32_t const now = getMSTime();
        auto reject = [&](char const* reason) { s.lease.Reject(now, reason); return Denied(reason); };
        if (!p->IsAlive() || p->IsInCombat() || p->GetGroup() || p->InBattleground() || p->InBattlegroundQueue() ||
            p->IsBeingTeleported() || !p->HasSpell(std::uint32_t(*spellId)))
            return reject("actor_ineligible");
        // 3.3.5: a forced travel target (another native commitment) is never replaced; here that is another soul hold.
        if (s.lease.valid || SoulHeldByOther(Guid(p), *call.lease_id))
            return reject("target_protected");
        SpellInfo const* spell = sSpellMgr->GetSpellInfo(std::uint32_t(*spellId), DIFFICULTY_NONE);
        if (!spell)
            return reject("spell_unavailable");
        unsigned creates = 0;
        for (SpellEffectInfo const& effect : spell->GetEffects())
            if (effect.IsEffect())
            {
                if (effect.Effect != SPELL_EFFECT_CREATE_ITEM || !effect.ItemType)
                    return reject("unsupported_effect");
                ++creates;
            }
        if (creates != 1)
            return reject("unsupported_output");
        std::optional<std::uint32_t> needed = NeededOf(spell, std::uint32_t(*itemId));
        if (!needed)
            return reject("duplicate_reagent");
        if (!*needed || p->GetItemCount(std::uint32_t(*itemId), true) >= *needed)
            return reject("no_shortage");
        VendorSpawn vendor = SelectVendor(p, std::uint32_t(*itemId));
        if (!vendor.data)
            return reject("vendor_not_found");
        if (vendor.data->mapId != p->GetMapId())
            return reject("cross_map");
        if (std::optional<AdmitResult> denied = TakeHold(call, SoulClass::kLeaseDefault | SoulClass::kMotor))
        {
            s.lease.Reject(now, "target_protected");
            return *denied;
        }
        s.lease_id = *call.lease_id;
        s.map = vendor.data->mapId;
        s.x = vendor.data->spawnPoint.GetPositionX();
        s.y = vendor.data->spawnPoint.GetPositionY();
        s.z = vendor.data->spawnPoint.GetPositionZ();
        s.vendor_spawn = vendor.data->spawnId;
        s.last_move_ms = 0;
        s.lease.Start(now, std::uint32_t(*spellId), std::uint32_t(*itemId), *needed, vendor.data->id);
        s.lease.Accept(now);
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
        Playerbot::API(p).stop_movement(true);
#endif
        AdmitResult r;
        r.admitted = true;
        r.native_reason = "vendor_selected";
        r.phase = "traveling";
        return r;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& call) override
    {
        Player* p = call.body;
        TravelState& s = TravelOf(p);
        if (s.lease_id != *call.lease_id)
            return Terminal("failed", "reagent_lease_lost", Receipt(p, s));
        std::uint32_t const now = getMSTime();
        std::uint32_t const owned = p->GetItemCount(s.lease.item, true);
        bool const eligible = TravelEligible(p, s.lease.spell);
        bool const expired = std::uint32_t(now - s.lease.started) >= kReagentTripMs;
        if (!s.lease.Active(now, eligible, s.lease.vendor, owned))
        {
            Stop(p);
            if (owned >= s.lease.needed)
                return Terminal("completed", "reagent_acquired", Receipt(p, s));
            return Terminal("failed", expired ? "reagent_trip_expired" : "actor_ineligible", Receipt(p, s));
        }
        float const distance = p->GetDistance(s.x, s.y, s.z);
        float const radius = s.lease.ApproachRadius(kInteractionYards, now, true, s.lease.vendor);
        if (distance <= radius)
        {
            if (p->isMoving())
                Stop(p);
            return LeaseOutcome{ "arrived", false, {}, {} };
        }
        // Scheduling only: combat (PlayerbotV2 still fights back under the hold) and a loaded world tick pause the walk,
        // the native movement, pathfinding and collision checks stay intact.
        if (!p->IsInCombat() && WorldTicks().GetMaxUpdateTimeOfCurrentTable() <= kReagentMaxTickMs &&
            (!p->isMoving() || std::uint32_t(now - s.last_move_ms) >= 5000))
        {
            s.last_move_ms = now;
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
            Playerbot::API(p).move_to(s.x, s.y, s.z, true);
#endif
        }
        return LeaseOutcome{ "traveling", false, {}, {} };
    }

    void Cancel(LeaseCall const& call, std::string const& /*reason*/) override
    {
        auto it = g_travel.find(call.guid);
        if (it != g_travel.end() && it->second.lease_id == *call.lease_id)
        {
            it->second.lease.valid = false;
            if (call.body)
                Stop(call.body);
        }
        DropHold();
    }

private:
    static void Stop(Player* p)
    {
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
        Playerbot::API(p).stop_movement(true);
#else
        (void)p;
#endif
    }

    static std::string Receipt(Player* p, TravelState const& s)
    {
        Json j;
        j.u("spell_id", s.lease.spell).u("item_id", s.lease.item).u("needed", s.lease.needed)
            .u("owned", p->GetItemCount(s.lease.item, true)).u("vendor_entry", s.lease.vendor).u("vendor_spawn", s.vendor_spawn)
            .d("distance", p->GetMapId() == s.map ? p->GetDistance(s.x, s.y, s.z) : -1.0).u("map_id", p->GetMapId());
        return j.done();
    }
};

// ---------- objective snapshot: travel + reagent groups ------------------------

void AppendTravelFields(Player* bot, std::string& line)
{
    auto it = g_travel.find(Guid(bot));
    TravelState const* s = it != g_travel.end() && it->second.native_generation == Adapter::NativeGenerationOf(bot) ? &it->second : nullptr;
    bool const set = s && s->lease.valid && s->map == bot->GetMapId();
    // PlayerbotV2 publishes no travel target; the forced target is this family's reagent trip. strategy_travel: far
    // travel is not suppressed for the body, or the body's own trip drives it.
    bool const strategy = !(SoulSuppressed(Guid(bot)) & SoulClass::kTravel) || (s && s->lease.valid);
    char distance[32];
    std::snprintf(distance, sizeof(distance), "%g", set ? double(bot->GetDistance(s->x, s->y, s->z)) : -1.0);
    line += " travel_set=" + std::to_string(set) + " travel_forced=" + std::to_string(s && s->lease.valid) +
            " travel_entry=" + std::to_string(s && s->lease.valid ? s->lease.vendor : 0) + " travel_distance=" + distance +
            " strategy_travel=" + std::to_string(strategy);
    ReagentLease const empty;
    ReagentLease const& lease = s ? s->lease : empty;
    line += " reagent_selection=" + std::to_string(lease.selectionResult) + " reagent_selection_ms=" +
            std::to_string(lease.selectionMs) + " reagent_reason=" + lease.selectionReason;
    Snapshots::AppendLoadGroup(line, lease.valid);
}

template <typename L>
LeaseAdapterSpec Spec(char const* reader, std::uint64_t graceMs = 5000)
{
    LeaseAdapterSpec spec;
    spec.reader = reader;
    spec.grace_ms = graceMs;
    spec.make = [] { return std::make_unique<L>(); };
    return spec;
}

} // namespace

std::optional<Recipe> ReadCraftRecipe(Player* player, std::uint32_t spellId)
{
    return player ? ReadRecipe(player, spellId) : std::nullopt;
}

std::string RecipeJson(Recipe const& recipe)
{
    return RecipeJsonOf(recipe);
}

void Register(Adapter& adapter)
{
    SoulProtocol& p = adapter.Protocol();
    p.RegisterReader("craft_inventory", &ReadCraftInventory);
    p.RegisterReader("trainer_quote", &ReadTrainerQuote);
    p.RegisterReader("reagent_quote", &ReadReagentQuote);
    p.RegisterReader("nearby_npcs", &ReadNearbyNpcs);
    p.RegisterLeaseAdapter("train_recipe", Spec<TrainRecipeLease>("trainer_quote"));
    p.RegisterLeaseAdapter("buy_reagent", Spec<BuyReagentLease>("reagent_quote"));
    p.RegisterLeaseAdapter("craft", Spec<CraftLease>("craft_inventory"));
    p.RegisterLeaseAdapter("reagent_travel", Spec<ReagentTravelLease>(""));
    Snapshots::AddObjectiveFields(&AppendTravelFields);
}

} // namespace AiSoul::Professions
