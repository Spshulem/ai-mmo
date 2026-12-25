// SPDX-License-Identifier: GPL-2.0-or-later
// F12 owned auctions on WoW Forever. See AiSoulAuction.h for the reader / lease map.
//
// Ported from the 3.3.5 realm's runtime/native/AiMmoAuction{Listing,Travel,Visit,Purchase,Pickup,Collect,Collection}*.h and
// the azerothcore-auction-* / mod-ale-auction-* / mod-ale-owned-auction / mod-ale-mailbox-travel /
// mod-playerbots-auction-travel / azerothcore-owned-auction-loot-stack patches. The sidecar (adapter/owned-auction.ts)
// owns every choice, claim and reconciliation exactly as lua/scripts/04_owned_auction_*.lua did; the engine measures,
// walks, runs the one claimed native command through the normal handler and witnesses what that handler did.
//
// Classic substitutions (Classic 1.60 on TrinityCore master):
//   - linen is a commodity: listing is CMSG_AUCTION_SELL_COMMODITY for the whole earned stack at one unit price (no
//     starting bid; buyout total = 3.3.5's buyout), buying the exact lot is CMSG_AUCTION_GET_COMMODITY_QUOTE +
//     CMSG_AUCTION_CONFIRM_COMMODITIES_PURCHASE for its whole quantity, admitted only when that buyout would take exactly
//     this lot (AuctionHouseObject::GetCommodityPurchaseSlice, patch 0013);
//   - commodity Won / Sold mails carry auction 0: the caller names the auction, the exact lot binds the mail (the bought
//     item's GUID for the buyer, the quantity and full price for the seller);
//   - the listing deposit is a pending deposit on TrinityCore master (AuctionHouseMgr::PendingAuctionAdd, charged on a later
//     world update); the listing lease charges it at once with the core's own PendingAuctionProcess and saves the wallet
//     like the 3.3.5 listing transaction did, so the witness carries the charged wallet;
//   - the body epoch in snapshots and witnesses is the PlayerbotV2 native generation, the phase the lowest phase id;
//   - the 3.3.5 mutual exclusion between native motors is the PlayerbotV2 soul lease (one holder per body).

#include "AiSoulAuction.h"
#include "AiSoulAdapter.h"
#include "AiSoulAuctionCore.h"
#include "AiSoulChat.h"
#include "AiSoulLeaseGate.h"

#include "AuctionHouseMgr.h"
#include "AuctionHousePackets.h"
#include "Bag.h"
#include "CharacterCache.h"
#include "Config.h"
#include "Creature.h"
#include "CreatureData.h"
#include "DB2Stores.h"
#include "DatabaseEnv.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "GameObject.h"
#include "GameObjectData.h"
#include "GameTime.h"
#include "GridDefines.h"
#include "Item.h"
#include "ItemTemplate.h"
#include "Log.h"
#include "Mail.h"
#include "MailPackets.h"
#include "Map.h"
#include "MotionMaster.h"
#include "ObjectMgr.h"
#include "PathGenerator.h"
#include "PhasingHandler.h"
#include "Player.h"
#include "SoulAuctionWitness.h"
#include "SpellInfo.h"
#include "SpellMgr.h"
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
#include <fcntl.h>
#include <list>
#include <mutex>
#include <set>
#include <sys/stat.h>
#include <unistd.h>
#include <unordered_map>

namespace AiSoul
{

namespace
{

using namespace Auction;

// ---------- gates and body facts ---------------------------------------------------------

bool Env(char const* key)
{
    char const* value = std::getenv(key);
    return value && std::string(value) == "1";
}

// AiMmo.OwnedAuctionEnabled (3.3.5 worldserver.conf, set from AI_MMO_OWNED_AUCTION_ENABLED by the 3.3.5 compose overlay).
bool Enabled()
{
    return Env("AI_MMO_OWNED_AUCTION_ENABLED") || sConfigMgr->GetBoolDefault("AiSoulBridge.OwnedAuction.Enable", false);
}

bool PurchaseEnabled() { return Env("AI_MMO_SOUL_AUCTION_PURCHASE_ENABLED"); }
bool PickupEnabled() { return Env("AI_MMO_SOUL_AUCTION_PICKUP_ENABLED"); }
bool CollectionEnabled() { return Env("AI_MMO_SOUL_AUCTION_COLLECTION_ENABLED"); }

bool BotSession(Player const* p)
{
    return p && p->GetSession() && p->GetSession()->IsBot();
}

// A PlayerbotV2 bot body that no player owns (3.3.5: !IsRealPlayer && !HasRealPlayerMaster && a bot session).
bool WorldBot(Player* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return BotSession(p) && p->IsInWorld() && Playerbot::Services::Initialized() &&
           Playerbot::Services::Registry().ai(p->GetGUID().GetCounter()) != nullptr &&
           Playerbot::Services::Owners().GetOwner(p->GetGUID().GetCounter()).account_id == 0;
#else
    (void)p;
    return false;
#endif
}

// AiMmoContinuousDuel::Selected: the fixed soul cohort.
bool Selected(std::uint64_t guid)
{
    return Chat::InChatCohort(guid);
}

std::uint64_t Native(Player const* p)
{
    return Adapter::NativeGenerationOf(p);
}

std::uint32_t PhaseOf(WorldObject const* o)
{
    auto const& phases = o->GetPhaseShift().GetPhases();
    return phases.empty() ? 0u : static_cast<std::uint32_t>(phases.begin()->Id);
}

std::uint32_t Body(Player const* p)
{
    return std::uint32_t(p->GetGUID().GetCounter());
}

std::string const& Boot()
{
    return Adapter::Instance().BootId();
}

// ---------- trips (AiMmoAuctionTravel::Lease on the 3.3.5 PlayerbotAI) ------------------------------

struct Trip
{
    std::string id, phase = "idle";
    bool mailbox = false;
    std::uint64_t spawn = 0, native = 0, expires = 0, progressAt = 0, arrival = 0;
    std::uint32_t map = 0, phaseId = 0;
    float x = 0, y = 0, z = 0;
    unsigned segments = 0;
    bool Active() const { return phase == "walking" || phase == "arrived"; }
};

std::unordered_map<std::uint64_t, Trip> g_trips;   // world thread

Trip* TripOf(Player const* p)
{
    auto it = g_trips.find(p->GetGUID().GetCounter());
    return it != g_trips.end() && it->second.native == Native(p) ? &it->second : nullptr;
}

bool TripActive(Player const* p)
{
    Trip const* t = TripOf(p);
    return t && t->Active();
}

// AiMmoAuctionTravel::Safe (AiMmoInstanceExit::Safe + no teleport, cast, flight, dungeon). `holder` may hold the body's
// soul lease (a trip's own lease); anyone else's hold is another native commitment.
bool Safe(Player* p, std::string const& holder = {})
{
    return Enabled() && WorldBot(p) && p->IsAlive() && !p->IsInCombat() && !p->duel && !p->GetGroup() && !p->GetTradeData() &&
           !p->IsInFlight() && !p->InBattleground() && !p->InBattlegroundQueue() &&
           !SoulHeldByOther(p->GetGUID().GetCounter(), holder) && !p->IsBeingTeleported() && !p->IsNonMeleeSpellCast(false) &&
           !p->IsFlying() && p->GetMap() && !p->GetMap()->IsDungeon() && !p->GetInstanceId();
}

// The 3.3.5 observer gates shared by every buyer / seller reader.
bool Idle(Player* p)
{
    return Safe(p) && !TripActive(p) && Selected(p->GetGUID().GetCounter()) && p->GetLootGUID().IsEmpty() && !p->isMoving();
}

// ---------- spawn knowledge (WorldPosition::getCreaturesNear / getGameObjectsNear) -------------------

template <class Fn>
void ForSpawnGrids(Player* p, float range, Fn&& fn)
{
    GridObjectGuidsMap const* grids = sObjectMgr->GetMapObjectGuids(p->GetMapId(), p->GetMap()->GetDifficultyID());
    if (!grids)
        return;
    GridCoord const center = Trinity::ComputeGridCoord(p->GetPositionX(), p->GetPositionY());
    int const reach = int(std::ceil(range / SIZE_OF_GRIDS));
    for (int dx = -reach; dx <= reach; ++dx)
        for (int dy = -reach; dy <= reach; ++dy)
        {
            int const gx = int(center.x_coord) + dx, gy = int(center.y_coord) + dy;
            if (gx < 0 || gy < 0 || gx >= MAX_NUMBER_OF_GRIDS || gy >= MAX_NUMBER_OF_GRIDS)
                continue;
            auto it = grids->find(GridCoord(gx, gy).GetId());
            if (it != grids->end())
                fn(it->second);
        }
}

// AiMmoAuctionTravel::Compatible: an auctioneer spawn on this map and phase whose faction tolerates the body.
bool CompatibleAuctioneer(Player* p, CreatureData const* spawn)
{
    if (!spawn || spawn->mapId != p->GetMapId() || !PhasingHandler::InDbPhaseShift(p, spawn->phaseUseFlags, spawn->phaseId, spawn->phaseGroup))
        return false;
    CreatureTemplate const* info = sObjectMgr->GetCreatureTemplate(spawn->id);
    FactionTemplateEntry const* faction = info ? sFactionTemplateStore.LookupEntry(info->faction) : nullptr;
    return faction && (info->npcflag & UNIT_NPC_FLAG_AUCTIONEER) && WorldObject::GetFactionReactionTo(faction, p) >= REP_NEUTRAL;
}

bool CompatibleMailbox(Player* p, GameObjectData const* spawn)
{
    if (!spawn || spawn->mapId != p->GetMapId() || !PhasingHandler::InDbPhaseShift(p, spawn->phaseUseFlags, spawn->phaseId, spawn->phaseGroup))
        return false;
    GameObjectTemplate const* info = sObjectMgr->GetGameObjectTemplate(spawn->id);
    return info && info->type == GAMEOBJECT_TYPE_MAILBOX;
}

// AiMmoAuctionTravel::Find / FindMailbox: the nearest compatible spawn 5..1500 yd away. World spawn knowledge is a route
// hint, not proof of a live NPC. Read only when an opportunity is being considered, never per tick.
SpawnData const* FindSpawn(Player* p, bool mailbox)
{
    if (!Safe(p) || TripActive(p) || !WorldLoadReady())
        return nullptr;
    SpawnData const* best = nullptr;
    float nearest = kTripRange;
    ForSpawnGrids(p, kTripRange, [&](GridObjectGuids const& cell) {
        for (ObjectGuid::LowType id : mailbox ? cell.gameobjects : cell.creatures)
        {
            SpawnData const* spawn = mailbox ? static_cast<SpawnData const*>(sObjectMgr->GetGameObjectData(id))
                                             : static_cast<SpawnData const*>(sObjectMgr->GetCreatureData(id));
            if (!spawn || !(mailbox ? CompatibleMailbox(p, static_cast<GameObjectData const*>(spawn))
                                    : CompatibleAuctioneer(p, static_cast<CreatureData const*>(spawn))))
                continue;
            float const distance = p->GetDistance(spawn->spawnPoint.GetPositionX(), spawn->spawnPoint.GetPositionY(), spawn->spawnPoint.GetPositionZ());
            if (distance > kInteractRange && distance < nearest)
            {
                nearest = distance;
                best = spawn;
            }
        }
    });
    return best;
}

std::string RouteOf(Player* p, SpawnData const* spawn, bool mailbox)
{
    return RouteSnapshot(mailbox, Native(p), p->GetMapId(), PhaseOf(p), spawn->spawnId);
}

float DistanceTo(Player* p, SpawnData const* spawn)
{
    return p->GetDistance(spawn->spawnPoint.GetPositionX(), spawn->spawnPoint.GetPositionY(), spawn->spawnPoint.GetPositionZ());
}

// ---------- live objects in reach (ALE GetCreaturesInRange / GetGameObjectsInRange) ----------------------

std::vector<Creature*> CreaturesInReach(Player* p)
{
    std::list<Creature*> found;
    p->GetCreatureListWithEntryInGrid(found, 0, kInteractRange);
    return { found.begin(), found.end() };
}

std::vector<GameObject*> GameObjectsInReach(Player* p)
{
    std::list<GameObject*> found;
    p->GetGameObjectListWithEntryInGrid(found, 0, kInteractRange);
    return { found.begin(), found.end() };
}

bool InteractableAuctioneer(Player* p, Creature* npc)
{
    return npc && npc->IsInWorld() && p->GetNPCIfCanInteractWith(npc->GetGUID(), UNIT_NPC_FLAG_AUCTIONEER, UNIT_NPC_FLAG_2_NONE) == npc;
}

bool InteractableMailbox(Player* p, GameObject* box)
{
    return box && box->IsInWorld() && p->GetGameObjectIfCanInteractWith(box->GetGUID(), GAMEOBJECT_TYPE_MAILBOX) == box;
}

bool HasInteractableAuctioneer(Player* p)
{
    for (Creature* npc : CreaturesInReach(p))
        if (InteractableAuctioneer(p, npc))
            return true;
    return false;
}

bool HasInteractableMailbox(Player* p)
{
    for (GameObject* box : GameObjectsInReach(p))
        if (InteractableMailbox(p, box))
            return true;
    return false;
}

Creature* CreatureInReach(Player* p, std::uint64_t counter)
{
    for (Creature* npc : CreaturesInReach(p))
        if (npc->GetGUID().GetCounter() == counter)
            return npc;
    return nullptr;
}

GameObject* GameObjectInReach(Player* p, std::uint64_t counter)
{
    for (GameObject* box : GameObjectsInReach(p))
        if (box->GetGUID().GetCounter() == counter)
            return box;
    return nullptr;
}

// ---------- params -----------------------------------------------------------------------

struct Json
{
    rapidjson::Document doc;
    bool ok = false;

    explicit Json(std::string const* text) { ok = text && !doc.Parse(text->c_str()).HasParseError() && doc.IsObject(); }
    explicit Json(std::string const& text) : Json(&text) { }

    std::optional<std::uint64_t> U(char const* key, std::uint64_t max = kMaxU32) const
    {
        if (!ok)
            return std::nullopt;
        auto it = doc.FindMember(key);
        if (it == doc.MemberEnd() || !it->value.IsUint64() || it->value.GetUint64() > max)
            return std::nullopt;
        return it->value.GetUint64();
    }
    /** A positive id given as a JSON number or a decimal string (the sidecar keeps object GUIDs as strings). */
    std::optional<std::uint64_t> Id(char const* key) const
    {
        if (!ok)
            return std::nullopt;
        auto it = doc.FindMember(key);
        if (it == doc.MemberEnd())
            return std::nullopt;
        std::uint64_t v = 0;
        if (it->value.IsUint64())
            v = it->value.GetUint64();
        else if (!it->value.IsString() || !Number(std::string_view(it->value.GetString(), it->value.GetStringLength()), v, 10, ~0ULL))
            return std::nullopt;
        return v ? std::optional<std::uint64_t>(v) : std::nullopt;
    }
    std::optional<std::string> S(char const* key) const
    {
        if (!ok)
            return std::nullopt;
        auto it = doc.FindMember(key);
        if (it == doc.MemberEnd() || !it->value.IsString())
            return std::nullopt;
        return std::string(it->value.GetString(), it->value.GetStringLength());
    }
};

ReaderResult ReaderError(char const* error)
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

// ---------- durable one-shot claims (the 3.3.5 *.once markers next to the worldserver logs) -------------------

std::string LogsPath(std::string const& name)
{
    std::string dir = sLog->GetLogsDir();
    if (!dir.empty() && dir.back() != '/')
        dir += '/';
    return dir + name;
}

std::string LogsDir()
{
    std::string dir = sLog->GetLogsDir();
    if (dir.empty())
        dir = ".";
    return dir;
}

bool Claimed(std::string const& name)
{
    return access(LogsPath(name).c_str(), F_OK) == 0;
}

// AiMmoAuction{Purchase,Pickup,Collect}::Consume: an exclusive, fsync'd record. A write or sync failure is uncertain and
// never deletes the marker, so a crash cannot rearm the command.
bool Consume(std::string const& name, std::string const& id, std::string const& snapshot)
{
    int fd = open(LogsPath(name).c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0600);
    if (fd < 0)
        return false;
    std::string const record = id + "\n" + snapshot + "\n";
    bool ok = write(fd, record.data(), record.size()) == static_cast<ssize_t>(record.size());
    if (fsync(fd) != 0)
        ok = false;
    if (close(fd) != 0)
        ok = false;
    int dir = open(LogsDir().c_str(), O_RDONLY | O_DIRECTORY);
    if (dir < 0)
        return false;
    if (fsync(dir) != 0)
        ok = false;
    if (close(dir) != 0)
        ok = false;
    return ok;
}

// ---------- ledgers --------------------------------------------------------------------------

Ledger<ListingReceipt>& Listings()
{
    static Ledger<ListingReceipt> l([](ListingReceipt const& r) { return r.auction; }, [](ListingReceipt const& r) { return r.itemGuid; });
    return l;
}
Ledger<PurchaseReceipt>& Purchases()
{
    static Ledger<PurchaseReceipt> l([](PurchaseReceipt const& r) { return r.auction; }, [](PurchaseReceipt const& r) { return r.auction; });
    return l;
}
Ledger<PickupReceipt>& Pickups()
{
    static Ledger<PickupReceipt> l([](PickupReceipt const& r) { return r.mail; }, [](PickupReceipt const& r) { return r.auction; });
    return l;
}
Ledger<CollectionReceipt>& Collections()
{
    static Ledger<CollectionReceipt> l([](CollectionReceipt const& r) { return r.mail; }, [](CollectionReceipt const& r) { return r.sale.auction; });
    return l;
}
MailPermits& CollectionPermits()
{
    static MailPermits p;
    return p;
}
MailPermits& PickupPermits()
{
    static MailPermits p;
    return p;
}

struct PickupQuote
{
    PickupReceipt receipt;
    std::uint16_t position = 0;
};

std::mutex g_pickupMtx;
std::unordered_map<std::uint32_t, PickupQuote> g_pickupQuotes;   // the claimed pickup per body, for the mail take observer

// ---------- the earned linen recipe deficit (ReadOwnedAuctioneerForLot / AiMmoAuctionPurchase::Observe) ------------

struct Recipe
{
    std::uint32_t spell = 0, output = 0, required = 0;
};

std::optional<Recipe> LearnedLinenRecipe(Player* p)
{
    std::uint32_t const spellId = p->HasSpell(kLinenBandageSpell) ? kLinenBandageSpell : p->HasSpell(kHeavyLinenBandageSpell) ? kHeavyLinenBandageSpell : 0;
    SpellInfo const* spell = spellId ? sSpellMgr->GetSpellInfo(spellId, DIFFICULTY_NONE) : nullptr;
    ItemTemplate const* output = spellId ? sObjectMgr->GetItemTemplate(RecipeOutput(spellId)) : nullptr;
    if (!spell || !output || p->CanUseItem(output) != EQUIP_ERR_OK)
        return std::nullopt;
    std::vector<Reagent> reagents;
    for (std::size_t i = 0; i < spell->Reagent.size(); ++i)
        reagents.push_back({ spell->Reagent[i], spell->ReagentCount[i] > 0 ? std::uint32_t(spell->ReagentCount[i]) : 0u });
    std::vector<std::uint32_t> created;
    for (SpellEffectInfo const& effect : spell->GetEffects())
        if (effect.Effect == SPELL_EFFECT_CREATE_ITEM)
            created.push_back(effect.ItemType);
    std::uint32_t const required = RequiredLinen(spellId, reagents, created);
    if (!required)
        return std::nullopt;
    return Recipe{ spellId, RecipeOutput(spellId), required };
}

/** The exact lot facts both the route and the offer need. Null when this lot is not an exact, fundable buyout now. */
struct Lot
{
    std::uint32_t auction = 0, itemGuid = 0, quantity = 0, price = 0, seller = 0, sellerAccount = 0;
    std::uint64_t expires = 0;
};

std::optional<Lot> ExactLot(Player* p, AuctionHouseObject* house, std::uint32_t auctionId, Recipe const& recipe, std::uint64_t minLeft)
{
    AuctionPosting* lot = house ? house->GetAuction(auctionId) : nullptr;
    if (!lot || lot->Items.size() != 1 || !lot->Items[0])
        return std::nullopt;
    Item* item = lot->Items[0];
    std::uint32_t const carried = p->GetItemCount(kLinen, false), outputCarried = p->GetItemCount(recipe.output, false);
    std::uint32_t const quantity = item->GetCount();
    // A commodity has no starting bid: its price is the whole buyout (unit price x quantity).
    std::uint64_t const price = lot->IsCommodity() ? lot->BuyoutOrUnitPrice * quantity : lot->BuyoutOrUnitPrice;
    std::uint64_t const startbid = lot->IsCommodity() ? price : lot->MinBid;
    std::uint64_t const ends = std::uint64_t(std::chrono::system_clock::to_time_t(lot->EndTime));
    if (carried || outputCarried || item->GetEntry() != kLinen || quantity < recipe.required - carried || quantity > 20 ||
        item->GetOwnerGUID() != lot->Owner || lot->Owner.IsEmpty() || lot->Owner == p->GetGUID() ||
        !Selected(lot->Owner.GetCounter()) || !lot->Bidder.IsEmpty() || lot->BidAmount || !startbid || !price ||
        startbid > price || price > 10000 || ends <= std::uint64_t(GameTime::GetGameTime()) + minLeft ||
        p->GetMoney() < price + 1000)
        return std::nullopt;
    std::uint32_t const sellerAccount = sCharacterCache->GetCharacterAccountIdByGuid(lot->Owner);
    ItemPosCountVec destinations;
    if (!sellerAccount || sellerAccount == p->GetSession()->GetAccountId() ||
        p->CanStoreNewItem(NULL_BAG, NULL_SLOT, destinations, kLinen, quantity) != EQUIP_ERR_OK)
        return std::nullopt;
    // The buyout of this quantity must take exactly this lot, whole: the commodity house fills a purchase from the cheapest
    // lots, so another seller's cheaper linen would make it a different purchase.
    if (lot->IsCommodity())
    {
        auto const slice = house->GetCommodityPurchaseSlice(p, kLinen, quantity);
        if (slice.size() != 1 || slice[0].first != lot || slice[0].second != quantity)
            return std::nullopt;
    }
    Lot l;
    l.auction = lot->Id;
    l.itemGuid = std::uint32_t(item->GetGUID().GetCounter());
    l.quantity = quantity;
    l.price = std::uint32_t(price);
    l.seller = std::uint32_t(lot->Owner.GetCounter());
    l.sellerAccount = sellerAccount;
    l.expires = ends;
    return l;
}

// ---------- reader: auction_listing_quote --------------------------------------------------------

// The backpack, then the four equipped bags (the 3.3.5 bag occupancy over 255:23..38 and bags 19..22).
std::optional<std::string> BagsJson(Player* p)
{
    std::uint32_t total = p->GetInventorySlotCount(), occupied = 0;
    std::uint8_t const backpackEnd = std::uint8_t(std::min<unsigned>(INVENTORY_SLOT_ITEM_END, INVENTORY_SLOT_ITEM_START + p->GetInventorySlotCount()));
    for (std::uint8_t slot = INVENTORY_SLOT_ITEM_START; slot < backpackEnd; ++slot)
        if (p->GetItemByPos(INVENTORY_SLOT_BAG_0, slot))
            ++occupied;
    for (std::uint8_t bag = INVENTORY_SLOT_BAG_START; bag < INVENTORY_SLOT_BAG_END; ++bag)
        if (Bag* container = p->GetBagByPos(bag))
        {
            std::uint32_t const size = container->GetBagSize();
            if (size > 36)
                return std::nullopt;
            total += size;
            for (std::uint32_t slot = 0; slot < size; ++slot)
                if (p->GetItemByPos(bag, std::uint8_t(slot)))
                    ++occupied;
        }
    return JsonObject().N("bag_slots", total).N("occupied_slots", occupied).N("free_slots", total - occupied).Done();
}

std::string NpcJson(Player* p, Creature* npc)
{
    return JsonObject().N("guid", npc->GetGUID().GetCounter()).B("auctioneer", (npc->GetNpcFlags() & UNIT_NPC_FLAG_AUCTIONEER) != 0)
        .B("interactable", InteractableAuctioneer(p, npc)).N("spawn_id", npc->GetSpawnId()).Done();
}

ReaderResult ReadListingQuote(ReaderCall const& call)
{
    Json j(call.params);
    auto bag = j.U("bag", 255), slot = j.U("slot", 255), itemGuid = j.U("item_guid");
    std::optional<std::uint64_t> auctioneer = j.Id("auctioneer_guid");
    if (!bag || !slot || !itemGuid)
        return ReaderError("invalid_params");
    Player* p = call.body;
    JsonObject o;
    o.N("observed_at_ms", call.now_ms).B("bot", WorldBot(p)).B("alive", p->IsAlive()).B("in_combat", p->IsInCombat())
        .B("cohort", Selected(p->GetGUID().GetCounter()))
        .Raw("tailoring", p->HasSkill(kTailoring) ? std::to_string(p->GetSkillValue(kTailoring)) : "null")
        .Raw("first_aid", p->HasSkill(kFirstAid) ? std::to_string(p->GetSkillValue(kFirstAid)) : "null")
        .B("quest_for_item", p->HasQuestForItem(kLinen)).N("carried", p->GetItemCount(kLinen, false)).N("money", p->GetMoney());
    Item* item = p->GetItemByPos(std::uint8_t(*bag), std::uint8_t(*slot));
    if (item && item->GetGUID().GetCounter() == *itemGuid)
        o.Raw("item", JsonObject().N("guid", item->GetGUID().GetCounter()).N("entry", item->GetEntry()).N("count", item->GetCount())
                          .B("owned", item->GetOwnerGUID() == p->GetGUID()).N("sell_price", item->GetTemplate()->GetSellPrice()).Done());
    else
        o.Raw("item", "null");
    // The 3.3.5 poll offers each creature within 5 yd (at most 12) as an auctioneer candidate.
    std::string nearby;
    std::size_t n = 0;
    for (Creature* npc : CreaturesInReach(p))
    {
        if (++n > 12)
            break;
        nearby += (nearby.empty() ? "" : ",") + NpcJson(p, npc);
    }
    o.Raw("nearby", "[" + nearby + "]");
    if (auctioneer)
    {
        Creature* npc = CreatureInReach(p, *auctioneer);
        o.Raw("auctioneer", npc ? NpcJson(p, npc) : "null");
    }
    // ReadOwnedAuctioneer: the known route when no auctioneer is in reach.
    if (SpawnData const* spawn = FindSpawn(p, false))
        o.Raw("route", JsonObject().N("spawn_id", spawn->spawnId).Raw("distance_yards", std::to_string(DistanceTo(p, spawn)))
                           .S("snapshot", RouteOf(p, spawn, false)).Done());
    else
        o.Raw("route", "null");
    std::optional<std::string> bags = BagsJson(p);
    o.Raw("bags", bags ? *bags : "null");
    ReaderResult r;
    r.json = o.Done();
    return r;
}

// ---------- reader: auction_lot_route (ReadOwnedAuctioneerForLot) -----------------------------------

ReaderResult Unavailable(std::uint64_t now)
{
    ReaderResult r;
    r.json = JsonObject().N("observed_at_ms", now).B("available", false).Done();
    return r;
}

ReaderResult ReadLotRoute(ReaderCall const& call)
{
    Json j(call.params);
    auto auction = j.U("auction_id");
    if (!auction || !*auction)
        return ReaderError("invalid_params");
    Player* p = call.body;
    if (!PurchaseEnabled() || !Idle(p) || !p->HasSkill(kFirstAid) || HasInteractableAuctioneer(p) ||
        Claimed("ai-mmo-auction-purchase-" + std::to_string(*auction) + ".once"))
        return Unavailable(call.now_ms);
    std::optional<Recipe> recipe = LearnedLinenRecipe(p);
    SpawnData const* spawn = recipe ? FindSpawn(p, false) : nullptr;
    CreatureTemplate const* info = spawn ? sObjectMgr->GetCreatureTemplate(spawn->id) : nullptr;
    AuctionHouseObject* house = info ? sAuctionMgr->GetAuctionsMap(info->faction) : nullptr;
    std::optional<Lot> lot = house ? ExactLot(p, house, std::uint32_t(*auction), *recipe, 120) : std::nullopt;
    if (!lot)
        return Unavailable(call.now_ms);
    ReaderResult r;
    r.snapshot = RouteOf(p, spawn, false);
    r.json = JsonObject().N("observed_at_ms", call.now_ms).B("available", true).N("spawn_id", spawn->spawnId)
        .Raw("distance_yards", std::to_string(DistanceTo(p, spawn))).S("snapshot", r.snapshot).N("quantity", lot->quantity)
        .N("buyout_copper", lot->price).N("wallet_copper", p->GetMoney()).N("recipe_spell_id", recipe->spell).Done();
    return r;
}

// ---------- the buyer's won mail and the seller's sold mail -----------------------------------------------

bool MailCurrent(Mail const* mail, Player* p)
{
    time_t const now = GameTime::GetGameTime();
    return mail && mail->messageType == MAIL_AUCTION && mail->state != MAIL_STATE_DELETED &&
           mail->receiver == p->GetGUID().GetCounter() && !mail->COD && mail->deliver_time <= now && mail->expire_time > now;
}

/** The won mail of lot `auction`: a commodity mail is bound by the lot's own item GUID. */
std::optional<Won> WonMailOf(Mail const* mail, std::uint32_t auction, std::uint64_t lotItem)
{
    if (mail->money || mail->items.size() != 1)
        return std::nullopt;
    std::optional<Subject> s = ParseSubject(mail->subject);
    std::optional<Won> won = ParseWon(mail->subject, mail->body, auction);
    if (!s || !won || (s->auction == 0 && (!lotItem || mail->items[0].item_guid != lotItem)))
        return std::nullopt;
    return won;
}

/** The sold mail of lot `auction`: a commodity mail is bound by the lot's quantity and full price. */
std::optional<Sale> SoldMailOf(Mail const* mail, std::uint32_t auction, std::uint64_t quantity, std::uint64_t price)
{
    if (!mail->money || !mail->items.empty())
        return std::nullopt;
    std::optional<Subject> s = ParseSubject(mail->subject);
    std::optional<Sale> sale = ParseSold(mail->subject, mail->body, auction);
    if (!s || !sale || (s->auction == 0 && (sale->count != quantity || sale->bid != price)))
        return std::nullopt;
    return sale;
}

// ---------- reader: mailbox_route (ReadOwnedMailboxForAuction) -------------------------------------------

ReaderResult ReadMailboxRoute(ReaderCall const& call)
{
    Json j(call.params);
    auto auction = j.U("auction_id");
    std::uint64_t const lotItem = j.U("item_guid").value_or(0), quantity = j.U("quantity", 20).value_or(0),
                        price = j.U("buyout_copper", 10000).value_or(0);
    if (!auction || !*auction)
        return ReaderError("invalid_params");
    Player* p = call.body;
    if (!Idle(p) || p->GetMails().size() > 128 || HasInteractableMailbox(p))
        return Unavailable(call.now_ms);
    SpawnData const* spawn = FindSpawn(p, true);
    if (!spawn)
        return Unavailable(call.now_ms);
    std::uint64_t matchedMail = 0;
    std::uint32_t matchedQuantity = 0, matchedCopper = 0;
    char const* role = nullptr;
    for (Mail const* mail : p->GetMails())
    {
        if (!MailCurrent(mail, p))
            continue;
        if (PickupEnabled() && !mail->money && mail->items.size() == 1)
        {
            std::optional<Won> won = WonMailOf(mail, std::uint32_t(*auction), lotItem);
            if (!won)
                continue;
            if (Claimed("ai-mmo-auction-pickup-" + std::to_string(mail->messageID) + ".once") || matchedMail ||
                won->seller == p->GetGUID().GetCounter() || !Selected(won->seller))
                return Unavailable(call.now_ms);
            Item* item = p->GetMItem(mail->items[0].item_guid);
            ItemPosCountVec destinations;
            if (!item || item->GetGUID().GetCounter() != mail->items[0].item_guid || item->GetEntry() != kLinen ||
                item->GetOwnerGUID() != p->GetGUID() || item->GetCount() != won->quantity ||
                p->CanStoreItem(NULL_BAG, NULL_SLOT, destinations, item, false) != EQUIP_ERR_OK || destinations.size() != 1 ||
                destinations[0].count != won->quantity || p->GetItemByPos(destinations[0].pos))
                return Unavailable(call.now_ms);
            matchedMail = mail->messageID;
            matchedQuantity = won->quantity;
            role = "buyer";
        }
        else if (CollectionEnabled() && mail->money && mail->items.empty())
        {
            std::optional<Sale> sale = SoldMailOf(mail, std::uint32_t(*auction), quantity, price);
            if (!sale)
                continue;
            if (Claimed("ai-mmo-auction-collection-" + std::to_string(mail->messageID) + ".once") || matchedMail ||
                mail->money != sale->amount || sale->buyer == p->GetGUID().GetCounter() || p->GetMoney() + sale->amount > MAX_MONEY_AMOUNT)
                return Unavailable(call.now_ms);
            matchedMail = mail->messageID;
            matchedCopper = sale->amount;
            role = "seller";
        }
    }
    if (!matchedMail || !role)
        return Unavailable(call.now_ms);
    ReaderResult r;
    r.snapshot = RouteOf(p, spawn, true);
    r.json = JsonObject().N("observed_at_ms", call.now_ms).B("available", true).N("spawn_id", spawn->spawnId)
        .Raw("distance_yards", std::to_string(DistanceTo(p, spawn))).S("snapshot", r.snapshot).N("mail_id", matchedMail)
        .S("role", role).N("quantity", matchedQuantity).N("collect_copper", matchedCopper).Done();
    return r;
}

// ---------- reader: auction_purchase_offer (AiMmoAuctionPurchase::Observe) --------------------------------

std::optional<PurchaseReceipt> ObservePurchase(Player* p, Creature* npc, std::uint32_t auction, std::uint64_t now)
{
    if (!PurchaseEnabled() || !auction || !Idle(p) || !InteractableAuctioneer(p, npc) || !p->HasSkill(kFirstAid))
        return std::nullopt;
    std::optional<Recipe> recipe = LearnedLinenRecipe(p);
    AuctionHouseObject* house = recipe ? sAuctionMgr->GetAuctionsMap(npc->GetFaction()) : nullptr;
    std::optional<Lot> lot = house ? ExactLot(p, house, auction, *recipe, 60) : std::nullopt;
    if (!lot || !ValidId(Boot()))
        return std::nullopt;
    PurchaseReceipt r;
    r.boot = Boot();
    r.body = Body(p);
    r.generation = Native(p);
    r.observed = now;
    r.seller = lot->seller;
    r.auction = lot->auction;
    r.itemGuid = lot->itemGuid;
    r.quantity = lot->quantity;
    r.price = lot->price;
    r.walletBefore = p->GetMoney();
    r.required = recipe->required;
    r.carried = p->GetItemCount(kLinen, false);
    r.outputCarried = p->GetItemCount(recipe->output, false);
    r.recipeSpell = recipe->spell;
    r.outputItem = recipe->output;
    r.auctioneer = std::to_string(npc->GetGUID().GetCounter());
    r.snapshot = r.boot + ":" + std::to_string(r.generation) + ":" + std::to_string(r.body) + ":" + std::to_string(p->GetMapId()) +
                 ":" + std::to_string(p->GetInstanceId()) + ":" + std::to_string(PhaseOf(p)) + ":" + r.auctioneer + ":" +
                 std::to_string(PhaseOf(npc));
    r.snapshot = Join(r.snapshot, { r.seller, r.auction, r.itemGuid, r.quantity, r.price, r.walletBefore, r.required, r.carried,
                                     r.outputCarried, r.recipeSpell, r.outputItem, lot->expires, r.price,
                                     std::uint64_t(p->GetSkillValue(kFirstAid)), lot->sellerAccount,
                                     std::uint64_t(p->GetSession()->GetAccountId()) });
    return r;
}

template <class Object, class Fn>
std::string OffersJson(std::vector<Object*> const& objects, std::optional<std::uint64_t> pinned, Fn&& offer)
{
    std::string out;
    std::size_t n = 0;
    for (Object* o : objects)
    {
        if (pinned ? o->GetGUID().GetCounter() != *pinned : ++n > 12)
            continue;
        if (std::optional<std::string> json = offer(o))
            out += (out.empty() ? "" : ",") + *json;
    }
    return "[" + out + "]";
}

ReaderResult ReadPurchaseOffer(ReaderCall const& call)
{
    Json j(call.params);
    auto auction = j.U("auction_id");
    if (!auction || !*auction)
        return ReaderError("invalid_params");
    Player* p = call.body;
    std::string const offers = OffersJson(CreaturesInReach(p), j.Id("auctioneer_guid"), [&](Creature* npc) -> std::optional<std::string> {
        std::optional<PurchaseReceipt> r = ObservePurchase(p, npc, std::uint32_t(*auction), call.now_ms);
        return r ? std::optional<std::string>(PurchaseJson(*r, false)) : std::nullopt;
    });
    ReaderResult r;
    r.json = JsonObject().N("observed_at_ms", call.now_ms).Raw("offers", offers).Done();
    return r;
}

// ---------- reader: auction_pickup_offer (AiMmoAuctionPickup::Observe) ------------------------------------

std::optional<PickupQuote> ObservePickup(Player* p, GameObject* box, std::uint32_t auction, std::uint64_t lotItem, std::uint64_t now)
{
    if (!PickupEnabled() || !auction || !Idle(p) || !InteractableMailbox(p, box) || !p->GetSession()->CanOpenMailBox(box->GetGUID()) ||
        p->GetMails().size() > 128 || !ValidId(Boot()))
        return std::nullopt;
    std::optional<PickupQuote> result;
    for (Mail const* mail : p->GetMails())
    {
        if (!MailCurrent(mail, p))
            continue;
        std::optional<Won> won = WonMailOf(mail, auction, lotItem);
        if (!won)
            continue;
        if (result || won->seller == p->GetGUID().GetCounter() || !Selected(won->seller))
            return std::nullopt;
        Item* item = p->GetMItem(mail->items[0].item_guid);
        if (!item || item->GetGUID().GetCounter() != mail->items[0].item_guid || item->GetEntry() != kLinen ||
            item->GetOwnerGUID() != p->GetGUID() || item->GetCount() != won->quantity)
            return std::nullopt;
        // The exact item GUID is kept: stack merges and splits are not supported (never invent custody for them).
        ItemPosCountVec destinations;
        if (p->CanStoreItem(NULL_BAG, NULL_SLOT, destinations, item, false) != EQUIP_ERR_OK || destinations.size() != 1 ||
            destinations[0].count != won->quantity || p->GetItemByPos(destinations[0].pos))
            return std::nullopt;
        std::uint8_t const bag = std::uint8_t(destinations[0].pos >> 8), slot = std::uint8_t(destinations[0].pos);
        std::uint32_t bagGuid = 0;
        if (bag == INVENTORY_SLOT_BAG_0)
        {
            if (slot < INVENTORY_SLOT_ITEM_START || slot >= INVENTORY_SLOT_ITEM_END)
                return std::nullopt;
        }
        else
        {
            Item* container = p->GetItemByPos(INVENTORY_SLOT_BAG_0, bag);
            if (bag < INVENTORY_SLOT_BAG_START || bag >= INVENTORY_SLOT_BAG_END || !container || !container->IsBag())
                return std::nullopt;
            bagGuid = std::uint32_t(container->GetGUID().GetCounter());
        }
        PickupReceipt r;
        r.boot = Boot();
        r.body = Body(p);
        r.generation = Native(p);
        r.seller = won->seller;
        r.auction = won->auction;
        r.quantity = won->quantity;
        r.price = won->price;
        r.mail = std::uint32_t(mail->messageID);
        r.itemGuid = std::uint32_t(item->GetGUID().GetCounter());
        r.wallet = p->GetMoney();
        r.carriedBefore = p->GetItemCount(kLinen, false);
        r.bagGuid = bagGuid;
        r.slot = slot;
        if (std::uint64_t(r.carriedBefore) + r.quantity > kMaxU32 || mail->messageID > kMaxU32)
            return std::nullopt;
        r.observed = now;
        r.mailbox = std::to_string(box->GetGUID().GetCounter());
        r.snapshot = r.boot + ":" + std::to_string(r.generation) + ":" + std::to_string(r.body) + ":" + std::to_string(p->GetMapId()) +
                     ":" + std::to_string(p->GetInstanceId()) + ":" + std::to_string(PhaseOf(p)) + ":" + r.mailbox + ":" +
                     std::to_string(PhaseOf(box));
        r.snapshot = Join(r.snapshot, { r.seller, r.mail, r.auction, r.itemGuid, r.quantity, r.price, r.wallet, r.carriedBefore,
                                         r.bagGuid, r.slot });
        result = PickupQuote{ r, destinations[0].pos };
    }
    return result;
}

ReaderResult ReadPickupOffer(ReaderCall const& call)
{
    Json j(call.params);
    auto auction = j.U("auction_id"), lotItem = j.U("item_guid");
    if (!auction || !*auction || !lotItem || !*lotItem)
        return ReaderError("invalid_params");
    Player* p = call.body;
    std::string const offers = OffersJson(GameObjectsInReach(p), j.Id("mailbox_guid"), [&](GameObject* box) -> std::optional<std::string> {
        std::optional<PickupQuote> q = ObservePickup(p, box, std::uint32_t(*auction), *lotItem, call.now_ms);
        return q ? std::optional<std::string>(PickupJson(q->receipt, false)) : std::nullopt;
    });
    ReaderResult r;
    r.json = JsonObject().N("observed_at_ms", call.now_ms).Raw("offers", offers).Done();
    return r;
}

// ---------- reader: auction_collection_offer (AiMmoAuctionCollect::Observe) -------------------------------

struct CollectionQuote
{
    CollectionReceipt sale;
    std::string snapshot, mailbox;
    std::uint64_t now = 0;
};

std::optional<CollectionQuote> ObserveCollection(Player* p, GameObject* box, std::uint32_t auction, std::uint64_t quantity,
                                                 std::uint64_t price, std::uint64_t now)
{
    if (!CollectionEnabled() || !auction || !Idle(p) || !InteractableMailbox(p, box) || !p->GetSession()->CanOpenMailBox(box->GetGUID()) ||
        p->GetMails().size() > 128 || !ValidId(Boot()))
        return std::nullopt;
    std::optional<CollectionQuote> result;
    for (Mail const* mail : p->GetMails())
    {
        if (!MailCurrent(mail, p) || !mail->items.empty())
            continue;
        std::optional<Sale> sale = SoldMailOf(mail, auction, quantity, price);
        if (!sale)
            continue;
        if (result || !mail->money || mail->money != sale->amount || sale->buyer == p->GetGUID().GetCounter() ||
            p->GetMoney() + sale->amount > MAX_MONEY_AMOUNT || mail->messageID > kMaxU32 || p->GetMoney() > kMaxU32)
            return std::nullopt;
        CollectionQuote q;
        q.sale.sale = *sale;
        q.sale.boot = Boot();
        q.sale.body = Body(p);
        q.sale.generation = Native(p);
        q.sale.mail = std::uint32_t(mail->messageID);
        q.sale.moneyBefore = p->GetMoney();
        q.mailbox = std::to_string(box->GetGUID().GetCounter());
        q.now = now;
        Sale const& s = q.sale.sale;
        q.snapshot = q.sale.boot + ":" + std::to_string(q.sale.generation) + ":" + std::to_string(q.sale.body) + ":" +
                     std::to_string(p->GetMapId()) + ":" + std::to_string(p->GetInstanceId()) + ":" + std::to_string(PhaseOf(p)) +
                     ":" + q.mailbox + ":" + std::to_string(PhaseOf(box));
        q.snapshot = Join(q.snapshot, { q.sale.mail, s.auction, s.item, s.count, s.buyer, s.bid, s.buyout, s.deposit, s.fee, s.amount,
                                         q.sale.moneyBefore });
        result = q;
    }
    return result;
}

ReaderResult ReadCollectionOffer(ReaderCall const& call)
{
    Json j(call.params);
    auto auction = j.U("auction_id"), quantity = j.U("quantity", 20), price = j.U("buyout_copper", 10000);
    if (!auction || !*auction || !quantity || !*quantity || !price || !*price)
        return ReaderError("invalid_params");
    Player* p = call.body;
    std::string const offers = OffersJson(GameObjectsInReach(p), j.Id("mailbox_guid"), [&](GameObject* box) -> std::optional<std::string> {
        std::optional<CollectionQuote> q = ObserveCollection(p, box, std::uint32_t(*auction), *quantity, *price, call.now_ms);
        return q ? std::optional<std::string>(CollectionOfferJson(q->sale, q->snapshot, q->mailbox, q->now)) : std::nullopt;
    });
    ReaderResult r;
    r.json = JsonObject().N("observed_at_ms", call.now_ms).Raw("offers", offers).Done();
    return r;
}

// ---------- reader: auction_witness --------------------------------------------------------------

ReaderResult ReadWitness(ReaderCall const& call)
{
    Json j(call.params);
    std::optional<std::string> kind = j.S("kind");
    if (!kind)
        return ReaderError("invalid_params");
    Player* p = call.body;
    std::uint32_t const body = Body(p);
    std::uint64_t const generation = Native(p);
    std::string witness = "null";
    // Listing and collection: any in-world soul cohort bot (Read{Listing,Collection}Witness); purchase and pickup also need
    // the auction gates (Read{Purchase,Pickup}Witness check AiMmoAuctionTravel::Safe).
    bool const cohortBot = WorldBot(p) && Selected(body);
    if (*kind == "listing")
    {
        auto item = j.U("item_guid");
        if (!item || !*item)
            return ReaderError("invalid_params");
        if (cohortBot)
            if (auto r = Listings().Read(std::uint32_t(*item), body, generation, Boot(), call.now_ms))
                witness = ListingJson(*r);
    }
    else if (*kind == "purchase" || *kind == "pickup" || *kind == "collection")
    {
        auto auction = j.U("auction_id");
        if (!auction || !*auction)
            return ReaderError("invalid_params");
        std::uint32_t const key = std::uint32_t(*auction);
        if (*kind == "collection")
        {
            if (cohortBot)
                if (auto r = Collections().Read(key, body, generation, Boot(), call.now_ms))
                    witness = CollectionJson(*r);
        }
        else if (Safe(p) && Selected(body))
        {
            if (*kind == "purchase")
            {
                if (auto r = Purchases().Read(key, body, generation, Boot(), call.now_ms))
                    witness = PurchaseJson(*r, true);
            }
            else if (auto r = Pickups().Read(key, body, generation, Boot(), call.now_ms))
                witness = PickupJson(*r, true);
        }
    }
    else
        return ReaderError("invalid_params");
    ReaderResult r;
    r.json = JsonObject().N("observed_at_ms", call.now_ms).Raw("witness", witness).Done();
    return r;
}

// ---------- the mail take witness (patch 0013) and the loot hooks -------------------------------------------

void OnMailTake(Player* p, SoulAuctionWitness::MailTake const& take)
{
    if (!p || take.messageType != MAIL_AUCTION || !BotSession(p) || !Selected(p->GetGUID().GetCounter()) || !take.subject || !take.body)
        return;
    std::uint64_t const now = Adapter::EpochMs();
    std::uint32_t const body = Body(p);
    if (take.money)
    {
        // AiMmoAuctionCollection::Ledger::Record: any witnessed auction-money transfer of a cohort body. A commodity sold mail
        // names no auction; only the claimed collection that named it can bind one.
        std::optional<MailPermit> permit = CollectionPermits().For(body, take.mailId, now);
        std::optional<Subject> s = ParseSubject(*take.subject);
        std::uint32_t const auction = permit ? permit->auction : s ? s->auction : 0;
        std::optional<Sale> sale = auction ? ParseSold(*take.subject, *take.body, auction) : std::nullopt;
        if (!sale || take.mailMoney != sale->amount || take.mailId > kMaxU32)
            return;
        CollectionReceipt r;
        r.boot = Boot();
        r.generation = Native(p);
        r.body = body;
        r.mail = std::uint32_t(take.mailId);
        r.observed = now;
        r.sale = *sale;
        r.moneyBefore = take.moneyBefore;
        r.moneyAfter = take.moneyAfter;
        if (permit)
        {
            r.collectionDecision = permit->id;
            r.collectionSnapshot = permit->snapshot;
        }
        if (CollectionValid(r))
            Collections().Record(r);
        return;
    }
    // AiMmoAuctionPickup::Submit's post-handler check, from inside the handler: only the claimed pickup of this exact mail.
    std::optional<MailPermit> permit = PickupPermits().For(body, take.mailId, now);
    if (!permit)
        return;
    std::optional<PickupQuote> quote;
    {
        std::lock_guard<std::mutex> lock(g_pickupMtx);
        auto it = g_pickupQuotes.find(body);
        if (it != g_pickupQuotes.end() && it->second.receipt.mail == take.mailId)
            quote = it->second;
    }
    if (!quote)
        return;
    PickupReceipt r = quote->receipt;
    Item* item = p->GetItemByPos(quote->position);
    Mail* mail = p->GetMail(take.mailId);
    r.decision = permit->id;
    r.observed = now;
    r.carriedAfter = p->GetItemCount(kLinen, false);
    if (take.position == quote->position && take.itemGuid == r.itemGuid && take.mailItemsEmpty && item && mail && mail->items.empty() &&
        !p->GetMItem(r.itemGuid) && item->GetGUID().GetCounter() == r.itemGuid && item->GetOwnerGUID() == p->GetGUID() &&
        item->GetEntry() == kLinen && item->GetCount() == r.quantity && p->GetMoney() == r.wallet && take.moneyAfter == r.wallet &&
        r.boot == Boot() && r.generation == Native(p) && now < permit->deadline && PickupValid(r))
        Pickups().Record(r);
}

// azerothcore-owned-auction-loot-stack: a soul cohort body that already carries linen keeps a newly looted linen stack whole
// in an empty backpack slot, so the earned stack stays its own item.
bool LootSeparateStack(Player* p, std::uint32_t itemId, std::uint32_t count)
{
    return p && itemId == kLinen && count >= 2 && Selected(p->GetGUID().GetCounter()) && p->GetItemCount(kLinen, false) >= 2;
}

// player.loot_item for soul bodies (04_owned_auction_trial.lua's RegisterPlayerEvent 32).
void OnLooted(Player* p, Item* item, std::uint32_t count)
{
    if (!p || !item || !BotSession(p))
        return;
    std::uint64_t const guid = p->GetGUID().GetCounter();
    if (!Selected(guid) && !Adapter::Instance().InCohort(guid))
        return;
    Adapter::Instance().EmitEvent(JsonObject().S("kind", "player.loot_item").Raw("player", Adapter::PlayerRefJson(p))
        .N("item_guid", item->GetGUID().GetCounter()).N("entry", item->GetEntry()).N("count", count).N("stack_count", item->GetCount())
        .N("bag", item->GetBagSlot()).N("slot", item->GetSlot()).Done());
}

// ---------- lease: auction_trip / mailbox_trip (AiMmoAuctionTravel::Drive) -------------------------------------

class TripLease : public SoulHeldLease
{
public:
    explicit TripLease(bool mailbox) : mailbox_(mailbox) { }

    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Json j(paramsJson);
        std::optional<std::string> route = j.S("route_snapshot"), decision = j.S("decision_id");
        Player* p = call.body;
        SpawnData const* spawn = FindSpawn(p, mailbox_);
        if (!route || !decision || !ValidId(*decision))
            return Denied("invalid_lease");
        if (!spawn || *route != RouteOf(p, spawn, mailbox_))
            return Denied("route_changed");
        // Durable per decision: a restart cannot rearm the same trip.
        if (mkdir(LogsPath(std::string(mailbox_ ? "ai-mmo-mailbox-trip-" : "ai-mmo-auction-trip-") + *decision + ".once").c_str(), 0700) != 0)
            return Denied("trip_claimed");
        if (std::optional<AdmitResult> denied = TakeHold(call, SoulClass::kLeaseDefault | SoulClass::kMotor))
            return *denied;
        Trip t;
        t.id = *call.lease_id;
        t.phase = "walking";
        t.mailbox = mailbox_;
        t.spawn = spawn->spawnId;
        t.map = p->GetMapId();
        t.phaseId = PhaseOf(p);
        t.native = Native(p);
        t.expires = std::min(call.expires_at_ms, call.now_ms + kTripMs);
        t.progressAt = call.now_ms;
        t.x = p->GetPositionX();
        t.y = p->GetPositionY();
        t.z = p->GetPositionZ();
        g_trips[call.guid] = t;
        StopMotion(p);
        AdmitResult r;
        r.admitted = true;
        r.native_reason = "walking";
        r.phase = "walking";
        return r;
    }

    StepResult Step(LeaseCall const& call, std::string const& step, std::string const& /*paramsJson*/) override
    {
        StepResult r;
        Trip* t = Mine(call);
        if (step != "end_trip" || !t || !t->Active())
        {
            r.ok = false;
            r.error = step != "end_trip" ? "unknown_step" : "wrong_phase";
            return r;
        }
        // EndOwned{Auction,Mailbox}Trip: arrival releases the motor as "finished", anything earlier is "cancelled".
        bool const arrived = t->phase == "arrived";
        Stop(call.body, *t, arrived ? "finished" : "cancelled");
        r.outcome = Terminal(arrived ? "completed" : "cancelled", arrived ? "finished" : "cancelled", ReceiptOf(*t));
        return r;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& call) override
    {
        Trip* t = Mine(call);
        if (!t)
            return Terminal("failed", "trip_lost", "{}");
        if (t->Active())
            Drive(call.body, *t, call.now_ms, *call.lease_id);
        if (t->phase == "failed")
            return Terminal("failed", "trip_failed", ReceiptOf(*t));
        if (t->phase == "arrived")
            return LeaseOutcome{ "arrived", false, {}, ReceiptOf(*t) };
        return std::nullopt;
    }

    void Cancel(LeaseCall const& call, std::string const& /*reason*/) override
    {
        if (Trip* t = Mine(call); t && t->Active() && call.body)
            Stop(call.body, *t, "cancelled");
        DropHold();
    }

private:
    Trip* Mine(LeaseCall const& call)
    {
        auto it = g_trips.find(call.guid);
        return it != g_trips.end() && it->second.id == *call.lease_id ? &it->second : nullptr;
    }

    std::string ReceiptOf(Trip const& t) const
    {
        return JsonObject().S("phase", t.phase).N(mailbox_ ? "mailbox_guid" : "auctioneer_guid", t.arrival).N("spawn_id", t.spawn).Done();
    }

    static void StopMotion(Player* p)
    {
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
        Playerbot::API(p).stop_movement(true);
#endif
        p->StopMoving();
        p->GetMotionMaster()->Clear();
    }

    static void Stop(Player* p, Trip& t, char const* phase)
    {
        t.phase = phase;
        if (p)
            StopMotion(p);
    }

    void Drive(Player* p, Trip& t, std::uint64_t now, std::string const& holder)
    {
        SpawnData const* spawn = mailbox_ ? static_cast<SpawnData const*>(sObjectMgr->GetGameObjectData(t.spawn))
                                          : static_cast<SpawnData const*>(sObjectMgr->GetCreatureData(t.spawn));
        bool const compatible = mailbox_ ? CompatibleMailbox(p, static_cast<GameObjectData const*>(spawn))
                                         : CompatibleAuctioneer(p, static_cast<CreatureData const*>(spawn));
        if (now >= t.expires || Native(p) != t.native || p->GetMapId() != t.map || PhaseOf(p) != t.phaseId || !Safe(p, holder) || !compatible)
        {
            Stop(p, t, "failed");
            return;
        }
        if (t.phase == "arrived")
            return;   // hold the scope until the sidecar revalidates and ends the trip
        if (mailbox_)
        {
            for (GameObject* box : GameObjectsInReach(p))
                if (box->GetSpawnId() == t.spawn && InteractableMailbox(p, box))
                {
                    t.arrival = box->GetGUID().GetCounter();
                    Stop(p, t, "arrived");
                    return;
                }
        }
        else
        {
            for (Creature* npc : CreaturesInReach(p))
                if (npc->GetSpawnId() == t.spawn && InteractableAuctioneer(p, npc))
                {
                    t.arrival = npc->GetGUID().GetCounter();
                    Stop(p, t, "arrived");   // no item or currency mutation
                    return;
                }
        }
        if (p->GetDistance(t.x, t.y, t.z) > 2.0f)
        {
            t.x = p->GetPositionX();
            t.y = p->GetPositionY();
            t.z = p->GetPositionZ();
            t.progressAt = now;
        }
        if (now - t.progressAt > 60000)
        {
            Stop(p, t, "failed");
            return;
        }
        if (p->isMoving())
            return;
        PathGenerator path(p);
        Position const& target = spawn->spawnPoint;
        if (++t.segments > 32 || !path.CalculatePath(target.GetPositionX(), target.GetPositionY(), target.GetPositionZ(), false) ||
            (path.GetPathType() & (PATHFIND_NOPATH | PATHFIND_SHORTCUT | PATHFIND_NOT_USING_PATH | PATHFIND_FARFROMPOLY)) ||
            path.GetPath().size() < 2 || path.GetPathLength() < 1)
        {
            Stop(p, t, "failed");
            return;
        }
        G3D::Vector3 const end = path.GetActualEndPosition();
        if (p->GetDistance(end.x, end.y, end.z) < 1)
        {
            Stop(p, t, "failed");
            return;
        }
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
        if (Playerbot::API(p).move_to(end.x, end.y, end.z, true) != Playerbot::Result::Ok)
#endif
            p->GetMotionMaster()->MovePoint(0, end.x, end.y, end.z);
    }

    bool mailbox_ = false;
};

// ---------- immediate command leases ------------------------------------------------------------

/**
 * The one claimed native command of list / buy / pickup / collect runs inside Admit (one world-thread call), holding the
 * body's errand class for that call; the terminal is immediate. A listing may run under the trial's own auction trip.
 */
class CommandLease : public SoulHeldLease
{
public:
    std::optional<LeaseOutcome> Poll(LeaseCall const& /*call*/) override { return std::nullopt; }
    void Cancel(LeaseCall const& /*call*/, std::string const& /*reason*/) override { DropHold(); }

protected:
    std::optional<AdmitResult> Hold(LeaseCall const& call, std::string const& trip)
    {
        if (!trip.empty() && SoulHeldByOther(call.guid, {}) && !SoulHeldByOther(call.guid, trip))
            return std::nullopt;   // the body's own trip holds it
        return TakeHold(call, SoulClass::kErrand);
    }

    AdmitResult Done(char const* reason, std::string receipt)
    {
        AdmitResult r;
        r.admitted = true;
        r.native_reason = reason;
        r.phase = "submitted";
        r.immediate = true;
        r.outcome = Terminal("completed", reason, std::move(receipt));
        return r;
    }
};

// mod-ale-owned-auction.patch SubmitOwnedAuction, commodity-aware: the whole earned stack through
// HandleAuctionSellCommodity. True means submitted, not a durable listing.
class ListLease : public CommandLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Json j(paramsJson);
        auto bag = j.U("bag", 255), slot = j.U("slot", 255), itemGuid = j.U("item_guid"), count = j.U("count", 1000),
             unit = j.U("unit_price", 10000);
        std::optional<std::uint64_t> auctioneer = j.Id("auctioneer_guid");
        std::string const trip = j.S("trip_lease_id").value_or("");
        if (!bag || !slot || !itemGuid || !count || !*count || !unit || !*unit || !auctioneer)
            return Denied("invalid_lease");
        Player* p = call.body;
        if (!Enabled() || !BotSession(p) || !p->IsInWorld() || !p->IsAlive() || p->IsInCombat() || p->InBattleground() ||
            !p->GetMap() || p->GetMap()->IsDungeon())
            return Denied("body_ineligible");
        Creature* npc = CreatureInReach(p, *auctioneer);
        Item* item = p->GetItemByPos(std::uint8_t(*bag), std::uint8_t(*slot));
        std::uint64_t const total = *unit * *count;
        if (!npc || !npc->GetSpawnId() || !InteractableAuctioneer(p, npc) || !item || item->GetGUID().GetCounter() != *itemGuid ||
            p->GetItemByGuid(item->GetGUID()) != item || !Player::IsInventoryPos(std::uint8_t(*bag), std::uint8_t(*slot)) ||
            item->GetTemplate()->GetClass() != ITEM_CLASS_TRADE_GOODS || !item->CanBeTraded() || p->HasQuestForItem(item->GetEntry()) ||
            item->GetCount() != *count || item->GetTemplate()->GetMaxStackSize() <= 1 || total > 10000)
            return Denied("listing_rejected");
        std::uint32_t houseId = 0;
        AuctionHouseEntry const* entry = AuctionHouseMgr::GetAuctionHouseEntry(npc->GetFaction(), &houseId);
        AuctionHouseObject* house = sAuctionMgr->GetAuctionsMap(npc->GetFaction());
        if (!entry || !house)
            return Denied("listing_rejected");
        std::uint64_t const deposit = AuctionHouseMgr::GetCommodityAuctionDeposit(item->GetTemplate(), Minutes(kListingMinutes),
                                                                                  std::uint32_t(*count), entry->DepositRate);
        // Retain one silver for ordinary play; never fund the deposit.
        if (deposit > 1000 || p->GetMoney() < deposit + 100)
            return Denied("reserve_blocked");
        if (std::optional<AdmitResult> denied = Hold(call, trip))
            return *denied;
        std::uint64_t const before = p->GetMoney();
        ObjectGuid const itemObject = item->GetGUID();
        std::vector<std::uint32_t> owned = house->GetOwnedAuctionIds(p->GetGUID());
        std::set<std::uint32_t> const prior(owned.begin(), owned.end());
        WorldPackets::AuctionHouse::AuctionSellCommodity sell{ WorldPacket(CMSG_AUCTION_SELL_COMMODITY) };
        sell.Auctioneer = npc->GetGUID();
        sell.UnitPrice = *unit;
        sell.RunTime = kListingMinutes;
        WorldPackets::AuctionHouse::AuctionItemForSale forSale;
        forSale.Guid = itemObject;
        forSale.UseCount = std::uint32_t(*count);
        sell.Items.push_back(forSale);
        // The complete-stack path moves this item; the handler owns validation, the deposit and the DB transaction.
        p->GetSession()->HandleAuctionSellCommodity(sell);
        // Never dereference the item after the native inventory transfer.
        std::uint32_t listed = 0;
        for (std::uint32_t id : house->GetOwnedAuctionIds(p->GetGUID()))
            if (!prior.count(id))
                if (AuctionPosting* a = house->GetAuction(id); a && a->Items.size() == 1 && a->Items[0]->GetGUID() == itemObject)
                    listed = id;
        bool recorded = false;
        if (listed)
        {
            // TrinityCore charges a listing deposit on a later world update; charge this one now with the core's own step and
            // save the wallet, as the 3.3.5 listing transaction did.
            sAuctionMgr->PendingAuctionProcess(p);
            CharacterDatabaseTransaction trans = CharacterDatabase.BeginTransaction();
            p->SaveInventoryAndGoldToDB(trans);
            CharacterDatabase.CommitTransaction(trans);
            AuctionPosting const* a = house->GetAuction(listed);
            ListingReceipt r;
            r.boot = Boot();
            r.generation = Native(p);
            r.observed = Adapter::EpochMs();
            r.body = Body(p);
            r.auction = listed;
            r.itemGuid = std::uint32_t(itemObject.GetCounter());
            r.item = a ? a->Items[0]->GetEntry() : 0;
            r.count = a ? a->Items[0]->GetCount() : 0;
            r.bid = std::uint32_t(total);
            r.buyout = std::uint32_t(total);
            r.deposit = a ? std::uint32_t(std::min<std::uint64_t>(a->Deposit, kMaxU32)) : 0;
            r.moneyBefore = before;
            r.moneyAfter = p->GetMoney();
            if (BotSession(p) && Selected(r.body) && ListingValid(r))
                recorded = Listings().Record(r);
        }
        return Done("submitted_unconfirmed", JsonObject().B("submitted", true).Raw("auction_id", listed ? std::to_string(listed) : "null")
                                                 .B("listing_recorded", recorded).Done());
    }
};

// AiMmoAuctionPurchase::Submit, commodity-aware: one exact, funded buyout of the whole lot through the commodity quote and
// confirm handlers. Submitted is not success.
class BuyLease : public CommandLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Json j(paramsJson);
        auto auction = j.U("auction_id"), deadline = j.U("deadline_ms", kMaxSafe);
        std::optional<std::uint64_t> auctioneer = j.Id("auctioneer_guid");
        std::optional<std::string> snapshot = j.S("snapshot"), decision = j.S("decision_id");
        if (!auction || !*auction || !deadline || !auctioneer || !snapshot || !decision || !ValidId(*decision))
            return Denied("invalid_lease");
        Player* p = call.body;
        Creature* npc = CreatureInReach(p, *auctioneer);
        std::optional<PurchaseReceipt> r = npc ? ObservePurchase(p, npc, std::uint32_t(*auction), call.now_ms) : std::nullopt;
        if (!r || r->snapshot != *snapshot || *deadline <= r->observed || *deadline - r->observed > 60000)
            return Denied("offer_changed");
        // Per auction, not per decision or boot: uncertainty never rearms a buyout.
        if (!Consume("ai-mmo-auction-purchase-" + std::to_string(*auction) + ".once", *decision, *snapshot))
            return Denied("purchase_claimed");
        if (std::optional<AdmitResult> denied = Hold(call, {}))
            return *denied;
        AuctionHouseObject* house = sAuctionMgr->GetAuctionsMap(npc->GetFaction());
        WorldPackets::AuctionHouse::AuctionGetCommodityQuote quote{ WorldPacket(CMSG_AUCTION_GET_COMMODITY_QUOTE) };
        quote.Auctioneer = npc->GetGUID();
        quote.ItemID = std::int32_t(kLinen);
        quote.Quantity = r->quantity;
        p->GetSession()->HandleAuctionGetCommodityQuote(quote);
        WorldPackets::AuctionHouse::AuctionConfirmCommoditiesPurchase confirm{ WorldPacket(CMSG_AUCTION_CONFIRM_COMMODITIES_PURCHASE) };
        confirm.Auctioneer = npc->GetGUID();
        confirm.ItemID = std::int32_t(kLinen);
        confirm.Quantity = r->quantity;
        // All core interaction, quote, account, wallet and transaction gates remain. Never retain the AuctionPosting across
        // the handler: a whole buyout removes and frees it.
        p->GetSession()->HandleAuctionConfirmCommoditiesPurchase(confirm);
        r->decision = *decision;
        r->walletAfter = p->GetMoney();
        r->observed = Adapter::EpochMs();
        bool recorded = false;
        if (house && !house->GetAuction(std::uint32_t(*auction)) && r->boot == Boot() && r->generation == Native(p) && r->observed < *deadline &&
            PurchaseValid(*r))
            recorded = Purchases().Record(*r);
        // Persistence, the delivered mail, usable inventory and seller settlement are separate evidence stages.
        return Done("submitted", JsonObject().B("submitted", true).B("purchase_recorded", recorded).Done());
    }
};

// AiMmoAuctionPickup::Submit: the exact already-paid item through HandleMailTakeItem; the mail take witness records it.
class PickupLease : public CommandLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Json j(paramsJson);
        auto auction = j.U("auction_id"), lotItem = j.U("item_guid"), deadline = j.U("deadline_ms", kMaxSafe);
        std::optional<std::uint64_t> mailbox = j.Id("mailbox_guid");
        std::optional<std::string> snapshot = j.S("snapshot"), decision = j.S("decision_id");
        if (!auction || !*auction || !lotItem || !*lotItem || !deadline || !mailbox || !snapshot || !decision || !ValidId(*decision))
            return Denied("invalid_lease");
        Player* p = call.body;
        GameObject* box = GameObjectInReach(p, *mailbox);
        std::optional<PickupQuote> q = box ? ObservePickup(p, box, std::uint32_t(*auction), *lotItem, call.now_ms) : std::nullopt;
        if (!q || q->receipt.snapshot != *snapshot || *deadline <= q->receipt.observed || *deadline - q->receipt.observed > 60000)
            return Denied("offer_changed");
        if (!Consume("ai-mmo-auction-pickup-" + std::to_string(q->receipt.mail) + ".once", *decision, *snapshot))
            return Denied("pickup_claimed");
        if (std::optional<AdmitResult> denied = Hold(call, {}))
            return *denied;
        std::uint32_t const body = Body(p);
        if (!PickupPermits().Begin(body, MailPermit{ *decision, *snapshot, q->receipt.mail, q->receipt.auction, *deadline }))
            return Denied("permit_busy");
        {
            std::lock_guard<std::mutex> lock(g_pickupMtx);
            g_pickupQuotes[body] = *q;
        }
        WorldPackets::Mail::MailTakeItem take{ WorldPacket(CMSG_MAIL_TAKE_ITEM) };
        take.Mailbox = box->GetGUID();
        take.MailID = q->receipt.mail;
        take.AttachID = q->receipt.itemGuid;
        p->GetSession()->HandleMailTakeItem(take);
        {
            std::lock_guard<std::mutex> lock(g_pickupMtx);
            g_pickupQuotes.erase(body);
        }
        PickupPermits().End(body, *decision);
        bool const recorded = Pickups().Read(q->receipt.auction, body, q->receipt.generation, q->receipt.boot, Adapter::EpochMs()).has_value();
        // Dispatch only. Exact persisted custody is a separate check.
        return Done("submitted", JsonObject().B("submitted", true).B("pickup_recorded", recorded).Done());
    }
};

// AiMmoAuctionCollect::Submit: the exact sale proceeds through HandleMailTakeMoney; the mail take witness records it with
// this claimed decision.
class CollectLease : public CommandLease
{
public:
    AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) override
    {
        Json j(paramsJson);
        auto auction = j.U("auction_id"), quantity = j.U("quantity", 20), price = j.U("buyout_copper", 10000), deadline = j.U("deadline_ms", kMaxSafe);
        std::optional<std::uint64_t> mailbox = j.Id("mailbox_guid");
        std::optional<std::string> snapshot = j.S("snapshot"), decision = j.S("decision_id");
        if (!auction || !*auction || !quantity || !price || !deadline || !mailbox || !snapshot || !decision || !ValidId(*decision))
            return Denied("invalid_lease");
        Player* p = call.body;
        GameObject* box = GameObjectInReach(p, *mailbox);
        std::optional<CollectionQuote> q = box ? ObserveCollection(p, box, std::uint32_t(*auction), *quantity, *price, call.now_ms) : std::nullopt;
        if (!q || q->snapshot != *snapshot || *deadline <= q->now || *deadline - q->now > 60000)
            return Denied("offer_changed");
        // A mail-based durable tombstone also blocks a new decision id after a crash.
        if (!Consume("ai-mmo-auction-collection-" + std::to_string(q->sale.mail) + ".once", *decision, *snapshot))
            return Denied("collection_claimed");
        if (std::optional<AdmitResult> denied = Hold(call, {}))
            return *denied;
        std::uint32_t const body = Body(p);
        if (!CollectionPermits().Begin(body, MailPermit{ *decision, *snapshot, q->sale.mail, q->sale.sale.auction, *deadline }))
            return Denied("permit_busy");
        // The real handler: its mailbox, delivery, money-cap and DB transaction checks remain authoritative.
        WorldPackets::Mail::MailTakeMoney take{ WorldPacket(CMSG_MAIL_TAKE_MONEY) };
        take.Mailbox = box->GetGUID();
        take.MailID = q->sale.mail;
        take.Money = q->sale.sale.amount;
        p->GetSession()->HandleMailTakeMoney(take);
        CollectionPermits().End(body, *decision);
        bool const recorded = Collections().Read(q->sale.sale.auction, body, q->sale.generation, q->sale.boot, Adapter::EpochMs()).has_value();
        return Done("submitted", JsonObject().B("submitted", true).B("collection_recorded", recorded).Done());
    }
};

template <class T, class... Args>
LeaseAdapterSpec Spec(std::map<std::string, std::vector<std::string>> steps, Args... args)
{
    LeaseAdapterSpec spec;
    spec.steps = std::move(steps);
    spec.make = [args...] { return std::make_unique<T>(args...); };
    return spec;
}

} // namespace

void RegisterAuctionFamily(SoulProtocol& protocol)
{
    protocol.RegisterReader("auction_listing_quote", &ReadListingQuote);
    protocol.RegisterReader("auction_lot_route", &ReadLotRoute);
    protocol.RegisterReader("mailbox_route", &ReadMailboxRoute);
    protocol.RegisterReader("auction_purchase_offer", &ReadPurchaseOffer);
    protocol.RegisterReader("auction_pickup_offer", &ReadPickupOffer);
    protocol.RegisterReader("auction_collection_offer", &ReadCollectionOffer);
    protocol.RegisterReader("auction_witness", &ReadWitness);
    protocol.RegisterLeaseAdapter("auction_trip", Spec<TripLease>({ { "end_trip", { "walking", "arrived" } } }, false));
    protocol.RegisterLeaseAdapter("mailbox_trip", Spec<TripLease>({ { "end_trip", { "walking", "arrived" } } }, true));
    protocol.RegisterLeaseAdapter("auction_list", Spec<ListLease>({}));
    protocol.RegisterLeaseAdapter("auction_buy", Spec<BuyLease>({}));
    protocol.RegisterLeaseAdapter("auction_pickup", Spec<PickupLease>({}));
    protocol.RegisterLeaseAdapter("auction_collect", Spec<CollectLease>({}));
    SoulAuctionWitness::SetMailTakeObserver(&OnMailTake);
    SoulAuctionWitness::SetLootSeparateStack(&LootSeparateStack);
    SoulAuctionWitness::SetLootObserver(&OnLooted);
}

} // namespace AiSoul
