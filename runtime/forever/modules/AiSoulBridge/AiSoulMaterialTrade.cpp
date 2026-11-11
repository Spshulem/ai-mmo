// SPDX-License-Identifier: GPL-2.0-or-later
// F15 material trade on WoW Forever. See AiSoulMaterialTrade.h for the reader / lease map.
//
// Ported from the 3.3.5 realm's runtime/native/AiMmoMaterialTrade.h, AiMmoMaterialTradeLua.h,
// AiMmoMaterialTradePermit.h (AiSoulMaterialTradeCore.h), AiMmoTradeCompletion.h and the
// azerothcore-trade-completion / mod-ale-material-* / mod-ale-craft-recipe patches. The sidecar
// (adapter/material-trade.ts) owns consent, dispatch authorization and settlement exactly as
// lua/scripts/28_material_trade.lua did; the engine only measures, executes the one authorized
// trade and reports the native commit witness.

#include "AiSoulMaterialTrade.h"
#include "AiSoulAdapter.h"
#include "AiSoulLeaseGate.h"
#include "AiSoulMaterialTradeCore.h"

#include "Bag.h"
#include "DB2Stores.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "Item.h"
#include "ItemTemplate.h"
#include "Log.h"
#include "ObjectMgr.h"
#include "Player.h"
#include "SpellInfo.h"
#include "SpellMgr.h"
#include "TradeData.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Api/PlayerbotAPI.h"
#endif

#include <rapidjson/document.h>

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <optional>
#include <sys/stat.h>
#include <unordered_set>
#include <vector>

namespace AiSoul
{

namespace MaterialTrade
{
namespace
{
MeetingPermitCheck g_meetingPermit;
}

void SetMeetingPermitCheck(MeetingPermitCheck check)
{
    g_meetingPermit = std::move(check);
}

} // namespace MaterialTrade

namespace
{

using namespace MaterialTrade;

constexpr std::uint32_t kSoulTradeMask = SoulClass::kErrand | SoulClass::kMotor;

bool Configured(char const* key, std::string const& expected)
{
    char const* value = std::getenv(key);
    return value && !expected.empty() && expected == value;
}

bool MeetingPermitted(Player* body, std::string const& meetingOperation, std::uint32_t spawn, std::uint64_t now)
{
    return g_meetingPermit && g_meetingPermit(body, meetingOperation, spawn, now);
}

// AiMmoMaterialTrade::Ready: a bot body in the world, alive, idle, with no open trade.
bool Ready(Player* p)
{
    return p && p->GetSession() && p->GetSession()->IsBot() && p->IsInWorld() && p->IsAlive() && !p->IsInCombat() &&
           !p->isMoving() && !p->IsInFlight() && !p->GetTradeData() && !p->IsNonMeleeSpellCast(false);
}

// 25_profession_readiness.lua AI_MMO.profession_body_ready (ALE IsAlive / IsInCombat / IsMoving / HasUnitState(0x100) /
// IsCasting = UNIT_STATE_CASTING / GetGroup).
bool BodyReady(Player* p, bool ungrouped)
{
    return p && p->IsInWorld() && p->IsAlive() && !p->IsInCombat() && !p->isMoving() && !p->IsInFlight() &&
           !p->HasUnitState(UNIT_STATE_CASTING) && (!ungrouped || !p->GetGroup());
}

Balances Observe(Player* supplier, Player* recipient, std::uint32_t item)
{
    return { supplier->GetItemCount(item), recipient->GetItemCount(item), supplier->GetMoney(), recipient->GetMoney() };
}

std::string ClaimPath(std::string const& name)
{
    std::string dir = sLog->GetLogsDir();
    if (!dir.empty() && dir.back() != '/')
        dir += '/';
    return dir + name;
}

// ---------- params -------------------------------------------------------------

struct Json
{
    rapidjson::Document doc;
    bool ok = false;

    explicit Json(std::string const* text)
    {
        ok = text && !doc.Parse(text->c_str()).HasParseError() && doc.IsObject();
    }
    explicit Json(std::string const& text) : Json(&text) { }

    rapidjson::Value const* Get(rapidjson::Value const& obj, char const* key) const
    {
        auto it = obj.FindMember(key);
        return it == obj.MemberEnd() ? nullptr : &it->value;
    }
    std::optional<std::uint64_t> U(char const* key, std::uint64_t max = 0xFFFFFFFFull) const { return U(doc, key, max); }
    std::optional<std::uint64_t> U(rapidjson::Value const& obj, char const* key, std::uint64_t max = 0xFFFFFFFFull) const
    {
        rapidjson::Value const* v = ok ? Get(obj, key) : nullptr;
        if (!v || !v->IsUint64() || v->GetUint64() > max)
            return std::nullopt;
        return v->GetUint64();
    }
    std::optional<std::string> S(rapidjson::Value const& obj, char const* key) const
    {
        rapidjson::Value const* v = ok ? Get(obj, key) : nullptr;
        if (!v || !v->IsString())
            return std::nullopt;
        return std::string(v->GetString(), v->GetStringLength());
    }
    bool B(char const* key) const
    {
        rapidjson::Value const* v = ok ? Get(doc, key) : nullptr;
        return v && v->IsBool() && v->GetBool();
    }
};

// The stack a trade or a measure names: inventory position plus the exact terms.
struct StackParams
{
    std::uint64_t peer = 0;
    std::uint32_t bag = 0, slot = 0;
    Terms terms;
    bool stack = false;   // the stack fields are present (else a pair-only read)
};

std::optional<StackParams> ParseStack(Json const& j)
{
    StackParams s;
    auto peer = j.U("peer", 0xFFFFFFFFFFFFull);
    if (!peer || !*peer)
        return std::nullopt;
    s.peer = *peer;
    if (!j.ok || !j.Get(j.doc, "stack_guid"))
        return s;
    auto bag = j.U("bag", 255), slot = j.U("slot", 255), stack = j.U("stack_guid"), item = j.U("item_id"),
         count = j.U("count", kMaxItems), price = j.U("price_copper", kMaxCopper), reserve = j.U("supplier_reserve", kMaxItems),
         gold = j.U("recipient_gold_reserve", kMaxCopper);
    if (!bag || !slot || !stack || !*stack || !item || !*item || !count || !*count || !price || !reserve || !gold)
        return std::nullopt;
    s.bag = static_cast<std::uint32_t>(*bag);
    s.slot = static_cast<std::uint32_t>(*slot);
    s.terms.stack = *stack;
    s.terms.item = static_cast<std::uint32_t>(*item);
    s.terms.count = static_cast<std::uint32_t>(*count);
    s.terms.price = static_cast<std::uint32_t>(*price);
    s.terms.supplierReserve = static_cast<std::uint32_t>(*reserve);
    s.terms.recipientGoldReserve = static_cast<std::uint32_t>(*gold);
    if (auto c = j.S(j.doc, "commitment_id"))
        s.terms.trial = *c;
    s.stack = true;
    return s;
}

ReaderResult ReaderError(char const* error)
{
    ReaderResult r;
    r.ok = false;
    r.error = error;
    return r;
}

std::string Bool(bool v)
{
    return v ? "true" : "false";
}

// ---------- reader: material_trade (measure) --------------------------------------

struct Measure
{
    bool ok = false;
    char const* reason = "unmeasured";
    Balances before;
};

// 28_material_trade.lua measure() for the supplier `s` and the recipient `r`.
Measure Measured(Player* s, Player* r, StackParams const& p)
{
    Measure m;
    if (!BodyReady(s, false) || !BodyReady(r, false))
    {
        m.reason = "body_busy";
        return m;
    }
    if (s->GetMapId() != r->GetMapId() || s->GetInstanceId() != r->GetInstanceId() || s->GetDistance(r) > kTradeYards)
    {
        m.reason = "apart";
        return m;
    }
    Item* item = p.bag <= 255 && p.slot <= 255 ? s->GetItemByPos(std::uint8_t(p.bag), std::uint8_t(p.slot)) : nullptr;
    if (!item || item->GetGUID().GetCounter() != p.terms.stack || item->GetEntry() != p.terms.item || item->GetCount() != p.terms.count)
    {
        m.reason = "stack_changed";
        return m;
    }
    Balances const b = Observe(s, r, p.terms.item);
    if (!MeasureBounds(b, p.terms))
    {
        m.reason = "unfunded";
        return m;
    }
    m.ok = true;
    m.reason = "measured";
    m.before = b;
    return m;
}

std::string BalancesJson(Balances const& b)
{
    return "{\"supplier_inventory\":" + std::to_string(b.supplierItems) + ",\"recipient_inventory\":" + std::to_string(b.recipientItems) +
           ",\"supplier_money\":" + std::to_string(b.supplierGold) + ",\"recipient_money\":" + std::to_string(b.recipientGold) + "}";
}

ReaderResult ReadMaterialTrade(ReaderCall const& call)
{
    Json j(call.params);
    std::optional<StackParams> p = ParseStack(j);
    if (!p)
        return ReaderError("invalid_params");
    Player* s = call.body;
    Player* r = Adapter::Instance().FindPlayer(p->peer);
    std::uint32_t const peerGeneration = r ? Adapter::Instance().GenerationOf(p->peer) : 0;
    std::uint64_t const peerNative = r ? Adapter::NativeGenerationOf(r) : 0;
    bool const together = r && s->GetMapId() == r->GetMapId() && s->GetInstanceId() == r->GetInstanceId();
    double const distance = together ? static_cast<double>(s->GetDistance(r)) : -1.0;
    std::string out = "{\"observed_at_ms\":" + std::to_string(call.now_ms) + ",\"peer_online\":" + Bool(r != nullptr) +
                      ",\"peer_generation\":" + std::to_string(peerGeneration) + ",\"peer_native_generation\":" + std::to_string(peerNative) +
                      ",\"same_map\":" + Bool(r && s->GetMapId() == r->GetMapId()) + ",\"same_instance\":" + Bool(together) +
                      ",\"distance\":" + (together && std::isfinite(distance) ? std::to_string(distance) : std::string("null")) +
                      ",\"near\":" + Bool(together && distance <= kTradeYards) + ",\"supplier_ready\":" + Bool(BodyReady(s, false)) +
                      ",\"recipient_ready\":" + Bool(BodyReady(r, false));
    ReaderResult res;
    if (p->stack)
    {
        Measure const m = r ? Measured(s, r, *p) : Measure{};
        res.snapshot = m.ok ? MeasureSnapshot(call.guid, p->peer, peerGeneration, peerNative, p->bag, p->slot, p->terms, m.before)
                            : UnmeasuredSnapshot(r ? m.reason : "peer_unavailable");
        out += ",\"measured\":" + Bool(m.ok) + ",\"reason\":" + JsonQuote(r ? m.reason : "peer_unavailable");
        if (m.ok)
            out += ",\"before\":" + BalancesJson(m.before);
        out += ",\"snapshot\":" + JsonQuote(res.snapshot);
    }
    res.json = out + "}";
    return res;
}

// ---------- reader: body_ready -------------------------------------------------------

ReaderResult ReadBodyReady(ReaderCall const& call)
{
    Json j(call.params);
    ReaderResult r;
    r.json = "{\"observed_at_ms\":" + std::to_string(call.now_ms) + ",\"ready\":" + Bool(BodyReady(call.body, j.B("ungrouped"))) + "}";
    return r;
}

// ---------- reader: item_holdings ------------------------------------------------------

ReaderResult ReadItemHoldings(ReaderCall const& call)
{
    Json j(call.params);
    auto item = j.U("item_id");
    if (!item || !*item)
        return ReaderError("invalid_params");
    Player* p = call.body;
    std::uint32_t const entry = static_cast<std::uint32_t>(*item);
    ItemTemplate const* proto = sObjectMgr->GetItemTemplate(entry);
    ReaderResult r;
    r.json = "{\"observed_at_ms\":" + std::to_string(call.now_ms) + ",\"item_id\":" + std::to_string(entry) +
             ",\"count\":" + std::to_string(p->GetItemCount(entry, false)) +
             ",\"count_with_bank\":" + std::to_string(p->GetItemCount(entry, true)) +
             ",\"usable\":" + Bool(proto && p->CanUseItem(proto) == EQUIP_ERR_OK) + ",\"money\":" + std::to_string(p->GetMoney()) + "}";
    return r;
}

// ---------- reader: stack_candidates ---------------------------------------------------

// The backpack, then the four equipped bags, in slot order (the 3.3.5 scan over bags 255, 19..22); never bank,
// equipped or keyring slots.
template <class Fn>
void ForEachCarried(Player* p, Fn&& fn)
{
    std::uint8_t const backpackEnd = std::uint8_t(std::min<unsigned>(INVENTORY_SLOT_ITEM_END, INVENTORY_SLOT_ITEM_START + p->GetInventorySlotCount()));
    for (std::uint8_t slot = INVENTORY_SLOT_ITEM_START; slot < backpackEnd; ++slot)
        fn(INVENTORY_SLOT_BAG_0, slot, p->GetItemByPos(INVENTORY_SLOT_BAG_0, slot));
    for (std::uint8_t bag = INVENTORY_SLOT_BAG_START; bag < INVENTORY_SLOT_BAG_END; ++bag)
        if (Bag* container = p->GetBagByPos(bag))
            for (std::uint32_t slot = 0; slot < container->GetBagSize() && slot < 36; ++slot)
                fn(bag, std::uint8_t(slot), p->GetItemByPos(bag, std::uint8_t(slot)));
}

ReaderResult ReadStackCandidates(ReaderCall const& call)
{
    Json j(call.params);
    auto item = j.U("item_id");
    if (!item || !*item)
        return ReaderError("invalid_params");
    Player* p = call.body;
    std::uint32_t const entry = static_cast<std::uint32_t>(*item);
    std::string stacks;
    ForEachCarried(p, [&](std::uint8_t bag, std::uint8_t slot, Item* it) {
        if (!it || it->GetEntry() != entry)
            return;
        if (!stacks.empty())
            stacks += ',';
        stacks += "{\"bag\":" + std::to_string(bag) + ",\"slot\":" + std::to_string(slot) +
                  ",\"guid\":" + std::to_string(it->GetGUID().GetCounter()) + ",\"count\":" + std::to_string(it->GetCount()) +
                  ",\"tradeable\":" + Bool(it->CanBeTraded(false, false)) + ",\"soul_bound\":" + Bool(it->IsSoulBound()) +
                  ",\"account_bound\":" + Bool(it->IsBoundAccountWide()) + "}";
    });
    std::string bags;
    for (std::uint8_t bag = INVENTORY_SLOT_BAG_START; bag < INVENTORY_SLOT_BAG_END; ++bag)
    {
        if (!bags.empty())
            bags += ',';
        Bag* container = p->GetBagByPos(bag);
        bags += "{\"bag\":" + std::to_string(bag) + ",\"size\":" + (container ? std::to_string(container->GetBagSize()) : std::string("null")) + "}";
    }
    ReaderResult r;
    r.json = "{\"observed_at_ms\":" + std::to_string(call.now_ms) + ",\"item_id\":" + std::to_string(entry) +
             ",\"total\":" + std::to_string(p->GetItemCount(entry, false)) + ",\"quest_item\":" + Bool(p->HasQuestForItem(entry)) +
             ",\"backpack\":" + std::to_string(INVENTORY_SLOT_BAG_0) + ",\"bags\":[" + bags + "],\"stacks\":[" + stacks + "]}";
    return r;
}

// ---------- reader: craft_recipe (ReadCraftRecipe) --------------------------------------

constexpr std::uint32_t kCraftSkills[] = { 164, 165, 171, 197, 202, 333, 755, 773 };

// World-thread observation only; never casts, learns or creates items. Excludes random / multiple-output and multi-effect
// recipes. Classic DB2 has no DieSides: a random count is the effect's scaling variance.
std::string CraftRecipe(Player* player, std::uint32_t spellId)
{
    if (!player->IsInWorld() || !player->HasSpell(spellId))
        return "null";
    SpellInfo const* spell = sSpellMgr->GetSpellInfo(spellId, DIFFICULTY_NONE);
    if (!spell)
        return "null";
    std::uint32_t skill = 0, rank = 0;
    SkillLineAbilityMapBounds bounds = sSpellMgr->GetSkillLineAbilityMapBounds(spellId);
    for (auto it = bounds.first; it != bounds.second; ++it)
    {
        SkillLineAbilityEntry const* ability = it->second;
        std::uint32_t const candidate = ability->SkillLine;
        if (std::find(std::begin(kCraftSkills), std::end(kCraftSkills), candidate) == std::end(kCraftSkills))
            continue;
        std::uint32_t const required = std::max<std::int32_t>(1, ability->MinSkillLineRank);
        if (skill && (skill != candidate || rank != required))
            return "null";
        skill = candidate;
        rank = required;
    }
    if (!skill || !player->GetSkillValue(skill) || player->GetSkillValue(skill) < rank)
        return "null";
    std::uint32_t item = 0, count = 0;
    for (SpellEffectInfo const& effect : spell->GetEffects())
    {
        if (!effect.Effect)
            continue;
        if (item || effect.Effect != SPELL_EFFECT_CREATE_ITEM || !effect.ItemType || effect.Scaling.Variance != 0.0f ||
            effect.RealPointsPerLevel != 0.0f || effect.PointsPerResource != 0.0f)
            return "null";
        std::int32_t const output = effect.CalcValueAsInt(player);
        if (output <= 0 || output > std::int32_t(kMaxItems))
            return "null";
        item = effect.ItemType;
        count = std::uint32_t(output);
    }
    if (!item || !sObjectMgr->GetItemTemplate(item))
        return "null";
    std::string reagents;
    for (std::size_t i = 0; i < spell->Reagent.size(); ++i)
        if (spell->Reagent[i] > 0)
        {
            if (spell->ReagentCount[i] <= 0 || std::uint32_t(spell->ReagentCount[i]) > kMaxItems ||
                !sObjectMgr->GetItemTemplate(std::uint32_t(spell->Reagent[i])))
                return "null";
            if (!reagents.empty())
                reagents += ',';
            reagents += "{\"item_id\":" + std::to_string(spell->Reagent[i]) + ",\"count\":" + std::to_string(spell->ReagentCount[i]) + "}";
        }
    if (reagents.empty())
        return "null";
    return "{\"spell_id\":" + std::to_string(spellId) + ",\"skill_id\":" + std::to_string(skill) + ",\"required_rank\":" +
           std::to_string(rank) + ",\"output\":{\"item_id\":" + std::to_string(item) + ",\"count\":" + std::to_string(count) +
           "},\"reagents\":[" + reagents + "]}";
}

ReaderResult ReadCraftRecipe(ReaderCall const& call)
{
    Json j(call.params);
    auto spell = j.U("spell_id");
    if (!spell || !*spell)
        return ReaderError("invalid_params");
    ReaderResult r;
    r.json = "{\"observed_at_ms\":" + std::to_string(call.now_ms) + ",\"recipe\":" + CraftRecipe(call.body, std::uint32_t(*spell)) + "}";
    return r;
}

// ---------- PrepareStack -------------------------------------------------------------

// Prepare only the supplier's own inventory: the ordinary core split, never SetCount / CreateItem. Not trade consent or
// dispatch.
Item* PrepareStack(Player* supplier, Item* item, std::uint32_t count, std::uint32_t reserve, std::string const& trial, bool dynamicAuthorized)
{
    if (!Ready(supplier) || !item || trial.size() != 36 || !Configured("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED", "1") ||
        (!dynamicAuthorized && (!Configured("LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID", trial) ||
                                !Configured("LIVING_WORLD_MATERIAL_TRADE_SUPPLIER_GUID", std::to_string(supplier->GetGUID().GetCounter())) ||
                                !Configured("LIVING_WORLD_MATERIAL_TRADE_ITEM_ID", std::to_string(item->GetEntry())))) ||
        item->GetOwnerGUID() != supplier->GetGUID() || !count || count > kMaxPreparedCount || reserve > kMaxItems ||
        !Player::IsInventoryPos(item->GetBagSlot(), item->GetSlot()) || item->IsInTrade() || !item->CanBeTraded(false, true) ||
        item->IsSoulBound() || item->IsBoundAccountWide() || supplier->HasQuestForItem(item->GetEntry()))
        return nullptr;
    std::uint32_t const total = supplier->GetItemCount(item->GetEntry());
    std::uint64_t const gold = supplier->GetMoney();
    if (std::uint64_t(total) < std::uint64_t(count) + reserve || item->GetCount() < count)
        return nullptr;
    if (item->GetCount() == count)
        return item;
    std::uint16_t destination = 0;
    auto fits = [&](std::uint8_t bag, std::uint8_t slot) {
        if (supplier->GetItemByPos(bag, slot))
            return false;
        ItemPosCountVec planned;
        std::uint16_t const position = std::uint16_t(bag) << 8 | slot;
        return supplier->CanStoreItem(bag, slot, planned, item->GetEntry(), count, item, false) == EQUIP_ERR_OK &&
               planned.size() == 1 && planned[0].pos == position && planned[0].count == count;
    };
    std::uint8_t const backpackEnd = std::uint8_t(std::min<unsigned>(INVENTORY_SLOT_ITEM_END, INVENTORY_SLOT_ITEM_START + supplier->GetInventorySlotCount()));
    for (std::uint8_t slot = INVENTORY_SLOT_ITEM_START; slot < backpackEnd && !destination; ++slot)
        if (fits(INVENTORY_SLOT_BAG_0, slot))
            destination = std::uint16_t(INVENTORY_SLOT_BAG_0) << 8 | slot;
    for (std::uint8_t bag = INVENTORY_SLOT_BAG_START; bag < INVENTORY_SLOT_BAG_END && !destination; ++bag)
    {
        Bag* container = supplier->GetBagByPos(bag);
        if (!container)
            continue;
        for (std::uint32_t slot = 0; slot < container->GetBagSize() && slot < 36 && !destination; ++slot)
            if (fits(bag, std::uint8_t(slot)))
                destination = std::uint16_t(bag) << 8 | std::uint16_t(slot);
    }
    if (!destination)
        return nullptr;
    std::uint32_t const entry = item->GetEntry(), original = item->GetCount();
    ObjectGuid const originalGuid = item->GetGUID();
    std::uint16_t const source = std::uint16_t(item->GetBagSlot()) << 8 | item->GetSlot();
    supplier->SplitItem(source, destination, count);
    Item* prepared = supplier->GetItemByPos(destination);
    // A rejected core split or unexpected inventory effect is unconfirmed; never fabricate compensation or issue a trade
    // from this return value.
    if (!prepared || prepared->GetGUID() == originalGuid || prepared->GetOwnerGUID() != supplier->GetGUID() ||
        prepared->GetEntry() != entry || prepared->GetCount() != count || item->GetCount() != original - count ||
        supplier->GetItemCount(entry) != total || supplier->GetMoney() != gold)
        return nullptr;
    return prepared;
}

// ---------- Execute --------------------------------------------------------------------

struct Execution
{
    bool attempted = false;
    std::shared_ptr<TradeCommitWitness const> completion;
    Balances before, after;
};

std::uintptr_t BodyId(Player* p)
{
    return reinterpret_cast<std::uintptr_t>(p);
}

// Called only on the world thread after the sidecar's durable one-shot dispatch authorization (the lease fence is that
// authorization's measured pair). Native env gates and the in-boot guard do not replace durable consent.
Execution Execute(Player* supplier, Player* recipient, Item* item, Terms const& terms, std::uint64_t now)
{
    Execution result;
    bool const staticTrial = Configured("LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID", terms.trial);
    std::uint32_t const stack32 = std::uint32_t(std::min<std::uint64_t>(terms.stack, 0xFFFFFFFFull));
    bool const dynamicTrial = TradePermitRegistry().AllowsExecution(terms.trial, BodyId(supplier), BodyId(recipient), stack32,
        terms.item, terms.count, terms.price, terms.supplierReserve, terms.recipientGoldReserve, now);
    if (!TermsValid(terms) || (!staticTrial && !dynamicTrial) || !Configured("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED", "1") ||
        !Ready(supplier) || !Ready(recipient) || supplier == recipient || supplier->GetGUID() == recipient->GetGUID() ||
        (staticTrial && (!Configured("LIVING_WORLD_MATERIAL_TRADE_SUPPLIER_GUID", std::to_string(supplier->GetGUID().GetCounter())) ||
                         !Configured("LIVING_WORLD_MATERIAL_TRADE_RECIPIENT_GUID", std::to_string(recipient->GetGUID().GetCounter())))) ||
        supplier->GetTeamId() != recipient->GetTeamId() || !supplier->IsWithinDistInMap(recipient, kTradeYards, false))
        return result;
    result.before = Observe(supplier, recipient, terms.item);
    if (!item || item != supplier->GetItemByGuid(item->GetGUID()) || item->GetOwnerGUID() != supplier->GetGUID() ||
        item->GetGUID().GetCounter() != terms.stack || item->GetEntry() != terms.item || item->GetCount() != terms.count ||
        !Player::IsInventoryPos(item->GetBagSlot(), item->GetSlot()) || !item->CanBeTraded(false, true) || item->IsInTrade() ||
        !Funded(result.before, terms))
        return result;

    // Mark before any native handler. A rejected / interrupted trial cannot be replayed in this boot; the durable sidecar
    // journal protects restarts.
    if (staticTrial)
    {
        static std::unordered_set<std::string> attemptedTrials;
        if (!attemptedTrials.insert(terms.trial).second)
            return result;
    }
    else if (!TradePermitRegistry().ConsumeExecution(terms.trial, BodyId(supplier), BodyId(recipient), stack32, terms.item,
                                                     terms.count, terms.price, terms.supplierReserve, terms.recipientGoldReserve, now))
        return result;
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    std::uint8_t const bagSlot = item->GetBagSlot(), itemSlot = item->GetSlot();
    ObjectGuid const stackGuid = item->GetGUID();
    result.attempted = true;
    Playerbot::API supplierApi(supplier), recipientApi(recipient);
    supplierApi.propose_trade(recipient->GetGUID());
    auto pair = [&] {
        return supplier->GetTradeData() && recipient->GetTradeData() && supplier->GetTradeData()->GetTrader() == recipient &&
               recipient->GetTradeData()->GetTrader() == supplier;
    };
    if (!pair())
        return result;
    auto cancel = [&] { if (pair()) supplier->TradeCancel(true); };
    result.completion = supplier->GetTradeData()->ObserveCommit();
    if (!result.completion)
    {
        cancel();
        return result;
    }
    recipientApi.open_trade();
    supplierApi.set_trade_item(0, bagSlot, itemSlot);
    recipientApi.set_trade_gold(terms.price);
    if (!pair())
        return result;
    TradeData* s = supplier->GetTradeData();
    TradeData* r = recipient->GetTradeData();
    bool exact = s->GetMoney() == 0 && r->GetMoney() == terms.price && !s->GetSpell() && !r->GetSpell();
    for (std::uint8_t slot = 0; slot < TRADE_SLOT_COUNT; ++slot)
        exact = exact && s->GetItem(TradeSlots(slot)) == (slot == 0 ? item : nullptr) && !r->GetItem(TradeSlots(slot));
    // No world-update yield between these checks and the ordinary acceptance handlers.
    Balances const current = Observe(supplier, recipient, terms.item);
    Item* currentItem = supplier->GetItemByGuid(stackGuid);
    if (!exact || !currentItem || currentItem != item || currentItem->GetCount() != terms.count || !(current == result.before))
    {
        cancel();
        return result;
    }
    supplierApi.accept_trade();
    if (!pair())
    {
        result.after = Observe(supplier, recipient, terms.item);
        return result;
    }
    recipientApi.accept_trade();
    result.after = Observe(supplier, recipient, terms.item);
    // The commit callback, both deltas and the independently recorded settlement are still required. Neither attempted
    // nor the disappearance of TradeData is success.
    cancel();
#endif
    return result;
}

AdmitResult Denied(char const* reason)
{
    AdmitResult r;
    r.admitted = false;
    r.native_reason = reason;
    return r;
}

// ---------- lease: material_trade --------------------------------------------------------

struct Permit
{
    std::string   operation, meetingOperation, meetingEvent;
    std::uint32_t spawn = 0;
    std::uint64_t expires = 0;
};

std::optional<Permit> ParsePermit(Json const& j, bool& malformed)
{
    malformed = false;
    rapidjson::Value const* v = j.ok ? j.Get(j.doc, "permit") : nullptr;
    if (!v || v->IsNull())
        return std::nullopt;
    malformed = true;
    if (!v->IsObject())
        return std::nullopt;
    Permit p;
    auto op = j.S(*v, "operation_id"), mo = j.S(*v, "meeting_operation_id"), me = j.S(*v, "meeting_event_id");
    auto spawn = j.U(*v, "meeting_spawn_id"), expires = j.U(*v, "expires_ms", 9007199254740991ull);
    if (!op || !mo || !me || !spawn || !*spawn || !expires || !*expires)
        return std::nullopt;
    malformed = false;
    p.operation = *op;
    p.meetingOperation = *mo;
    p.meetingEvent = *me;
    p.spawn = std::uint32_t(*spawn);
    p.expires = *expires;
    return p;
}

// InstallMaterialTradePermit: one dynamic transfer capability after the exact sidecar dispatch was durably authorized. It
// does not open a trade or mutate either inventory. "" = granted (never a duplicate), else the reject reason.
std::string InstallPermit(Player* supplier, Player* recipient, StackParams const& p, Permit const& permit, std::uint64_t now)
{
    if (!Configured("AI_MMO_DYNAMIC_MEETINGS_ENABLED", "1") || !Configured("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED", "1"))
        return "gate_disabled";
    if (!Ready(supplier) || !Ready(recipient) || supplier == recipient || supplier->GetTeamId() != recipient->GetTeamId() ||
        !supplier->IsWithinDistInMap(recipient, kTradeYards, false))
        return "actor_ineligible";
    if (!MeetingPermitted(supplier, permit.meetingOperation, permit.spawn, now) ||
        !MeetingPermitted(recipient, permit.meetingOperation, permit.spawn, now))
        return "meeting_permit_missing";
    TradePermit tp{ permit.operation, p.terms.trial, permit.meetingOperation, permit.meetingEvent,
                    std::uint32_t(supplier->GetGUID().GetCounter()), std::uint32_t(recipient->GetGUID().GetCounter()), permit.spawn,
                    std::uint32_t(std::min<std::uint64_t>(p.terms.stack, 0xFFFFFFFFull)), p.terms.item, p.terms.count, p.terms.price,
                    p.terms.supplierReserve, p.terms.recipientGoldReserve, BodyId(supplier), BodyId(recipient), permit.expires };
    TradePermits::GrantResult const granted = TradePermitRegistry().Grant(tp, now, [&] {
        return Uuid(permit.operation) && mkdir(ClaimPath("ai-mmo-trade-permit-" + permit.operation + ".once").c_str(), 0700) == 0;
    });
    if (granted == TradePermits::GrantResult::Rejected)
        return "permit_rejected";
    if (granted == TradePermits::GrantResult::Duplicate)
        return "permit_duplicate";   // 28_material_trade.lua asserts permit.duplicate == false
    return {};
}

class MaterialTradeLease : public SoulHeldLease
{
public:
    ~MaterialTradeLease() override { ReleasePeer(); }

    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Json j(paramsJson);
        std::optional<StackParams> p = ParseStack(j);
        if (!p || !p->stack || !Uuid(p->terms.trial))
            return Denied("invalid_lease");
        auto peerGeneration = j.U("peer_generation"), peerNative = j.U("peer_native_generation", ~0ull);
        bool malformed = false;
        std::optional<Permit> permit = ParsePermit(j, malformed);
        if (!peerGeneration || !peerNative || malformed)
            return Denied("invalid_lease");
        Player* supplier = call.body;
        Player* recipient = Adapter::Instance().FindPlayer(p->peer);
        if (!recipient || Adapter::Instance().GenerationOf(p->peer) != *peerGeneration ||
            Adapter::NativeGenerationOf(recipient) != *peerNative)
            return Denied("actor_changed");
        // The fence already recomputed measure() equal to the authorized observation; recheck it on the item itself.
        Item* item = supplier->GetItemByPos(std::uint8_t(p->bag), std::uint8_t(p->slot));
        if (!item)
            return Denied("stack_changed");
        // Hold both bodies so PlayerbotV2's own trade, vendor and errand rules stay out of the window.
        if (std::optional<AdmitResult> denied = TakeHold(call, kSoulTradeMask))
            return *denied;
        if (std::string held = AcquireSoulHold(recipient, *call.lease_id, "material_trade", kSoulTradeMask); !held.empty())
        {
            DropHold();
            return Denied(held.c_str());
        }
        peer_ = p->peer;
        peerHolder_ = *call.lease_id;
        peerBody_ = recipient;
        peerGeneration_ = std::uint32_t(*peerGeneration);
        peerNative_ = *peerNative;
        if (permit)
        {
            std::string const rejected = InstallPermit(supplier, recipient, *p, *permit, call.now_ms);
            if (!rejected.empty())
            {
                ReleaseAll();
                return Denied(rejected.c_str());
            }
        }
        Execution const e = Execute(supplier, recipient, item, p->terms, call.now_ms);
        if (!e.attempted)
        {
            ReleaseAll();
            return Denied("not_attempted");
        }
        completion_ = e.completion;
        before_ = e.before;
        after_ = e.after;
        AdmitResult r;
        r.admitted = true;
        r.native_reason = "trade_attempted";
        r.phase = "pending";
        if (!completion_)   // the window never reached an observed accept: persistence is unconfirmed at once
            r.outcome = Finish("failed", "persistence_unconfirmed");
        return r;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& call) override
    {
        // 28_material_trade.lua poll(): both actors current and the intent unexpired before any read.
        Player* recipient = Adapter::Instance().FindPlayer(peer_);
        if (!recipient || recipient != peerBody_ || Adapter::Instance().GenerationOf(peer_) != peerGeneration_ ||
            Adapter::NativeGenerationOf(recipient) != peerNative_)
            return Finish("failed", "actor_changed", false);
        if (call.now_ms >= call.expires_at_ms)
            return Finish("failed", "expired", false);
        if (!completion_)
            return Finish("failed", "persistence_unconfirmed");
        switch (completion_->Read())
        {
            case TradeCommitWitness::State::Committed: return Finish("completed", "trade_committed");
            case TradeCommitWitness::State::Failed:    return Finish("failed", "persistence_failed");
            default:                                   return std::nullopt;   // pending: keep polling
        }
    }

    void Cancel(LeaseCall const& /*call*/, std::string const& /*reason*/) override { ReleaseAll(); }

private:
    Persistence Read() const
    {
        if (!completion_)
            return Persistence::Unconfirmed;
        switch (completion_->Read())
        {
            case TradeCommitWitness::State::Committed: return Persistence::Committed;
            case TradeCommitWitness::State::Failed:    return Persistence::Failed;
            default:                                   return Persistence::Pending;
        }
    }

    // A terminal with the ReadMaterialTrade result verbatim (withResult), or without one when the poll stopped first.
    LeaseOutcome Finish(char const* phase, char const* reason, bool withResult = true)
    {
        std::string receipt = withResult ? "{\"material_trade\":" + ResultJson(true, Read(), before_, after_) + "}" : std::string("{}");
        ReleasePeer();
        std::optional<LeaseOutcome> out = Terminal(phase, reason, std::move(receipt));
        return *out;
    }

    void ReleasePeer()
    {
        if (peer_ && peerHolder_)
            ReleaseSoulHold(peer_, *peerHolder_);
        peerHolder_.reset();
    }

    void ReleaseAll()
    {
        ReleasePeer();
        DropHold();
    }

    std::uint64_t peer_ = 0;
    Player*       peerBody_ = nullptr;
    std::uint32_t peerGeneration_ = 0;
    std::uint64_t peerNative_ = 0;
    std::optional<std::string> peerHolder_;
    std::shared_ptr<TradeCommitWitness const> completion_;
    Balances before_, after_;
};

// ---------- lease: stack_prepare ---------------------------------------------------------

class StackPrepareLease : public NativeLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Json j(paramsJson);
        auto bag = j.U("bag", 255), slot = j.U("slot", 255), guid = j.U("guid"), item = j.U("item_id"), count = j.U("count", kMaxItems),
             reserve = j.U("reserve", kMaxItems);
        std::optional<std::string> trial = j.ok ? j.S(j.doc, "trial") : std::nullopt;
        if (!bag || !slot || !guid || !item || !count || !reserve || !trial)
            return Denied("invalid_lease");
        Player* supplier = call.body;
        // The scanned source stack, still the same item at the same position.
        Item* source = supplier->GetItemByPos(std::uint8_t(*bag), std::uint8_t(*slot));
        if (!source || source->GetGUID().GetCounter() != *guid || source->GetEntry() != *item)
            return Denied("source_changed");
        bool dynamicAuthorized = false;
        if (auto recipientGuid = j.U("recipient", 0xFFFFFFFFFFFFull))
        {
            auto spawn = j.U("meeting_spawn_id");
            Player* recipient = Adapter::Instance().FindPlayer(*recipientGuid);
            dynamicAuthorized = recipient && spawn && Configured("AI_MMO_DYNAMIC_MEETINGS_ENABLED", "1") &&
                                MeetingPermitted(supplier, *trial, std::uint32_t(*spawn), call.now_ms) &&
                                MeetingPermitted(recipient, *trial, std::uint32_t(*spawn), call.now_ms);
        }
        Item* prepared = PrepareStack(supplier, source, std::uint32_t(*count), std::uint32_t(*reserve), *trial, dynamicAuthorized);
        if (!prepared)
            return Denied("stack_preparation_unconfirmed");
        AdmitResult r;
        r.admitted = true;
        r.native_reason = "stack_prepared";
        r.phase = "prepared";
        r.immediate = true;
        r.outcome = LeaseOutcome{ "completed", true, "stack_prepared",
            "{\"bag\":" + std::to_string(prepared->GetBagSlot()) + ",\"slot\":" + std::to_string(prepared->GetSlot()) +
            ",\"guid\":" + std::to_string(prepared->GetGUID().GetCounter()) + ",\"count\":" + std::to_string(prepared->GetCount()) +
            ",\"item_id\":" + std::to_string(prepared->GetEntry()) + "}" };
        return r;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& /*call*/) override { return std::nullopt; }
    void Cancel(LeaseCall const& /*call*/, std::string const& /*reason*/) override { }
};

} // namespace

void RegisterMaterialTradeFamily(SoulProtocol& protocol)
{
    protocol.RegisterReader("material_trade", &ReadMaterialTrade);
    protocol.RegisterReader("body_ready", &ReadBodyReady);
    protocol.RegisterReader("item_holdings", &ReadItemHoldings);
    protocol.RegisterReader("stack_candidates", &ReadStackCandidates);
    protocol.RegisterReader("craft_recipe", &ReadCraftRecipe);
    {
        LeaseAdapterSpec spec;
        spec.reader = "material_trade";
        spec.make = [] { return std::make_unique<MaterialTradeLease>(); };
        protocol.RegisterLeaseAdapter("material_trade", std::move(spec));
    }
    {
        LeaseAdapterSpec spec;
        spec.make = [] { return std::make_unique<StackPrepareLease>(); };
        protocol.RegisterLeaseAdapter("stack_prepare", std::move(spec));
    }
}

} // namespace AiSoul
