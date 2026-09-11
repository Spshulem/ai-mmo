#ifndef AI_MMO_MATERIAL_TRADE_H
#define AI_MMO_MATERIAL_TRADE_H

#include "Player.h"
#include "Item.h"
#include "Bag.h"
#include "TradeData.h"
#include "WorldSession.h"
#include "WorldPacket.h"
#include "Opcodes.h"
#include "AiMmoMaterialTradePermit.h"
#include <cstdlib>
#include <chrono>
#include <string>
#include <unordered_set>

namespace AiMmoMaterialTrade
{
struct Terms
{
    std::string trial;
    ObjectGuid stack;
    uint32 item, count, price, supplierReserve, recipientGoldReserve;
};
struct Snapshot
{
    uint32 supplierItems, recipientItems, supplierGold, recipientGold;
};
struct Result
{
    bool attempted = false;
    std::shared_ptr<AiMmoTradeCompletion const> completion;
    Snapshot before{}, after{};
};
inline bool Configured(char const* key, std::string const& expected)
{
    char const* value = std::getenv(key);
    return value && !expected.empty() && expected == value;
}
inline bool Ready(Player* p)
{
    return p && p->GetSession() && p->GetSession()->IsBot() && p->IsInWorld() && p->IsAlive() &&
        !p->IsInCombat() && !p->isMoving() && !p->IsInFlight() && !p->GetTradeData() &&
        !p->IsNonMeleeSpellCast(false);
}
inline Snapshot Observe(Player* supplier, Player* recipient, uint32 item)
{
    return {supplier->GetItemCount(item), recipient->GetItemCount(item), supplier->GetMoney(), recipient->GetMoney()};
}
// Prepare only the supplier's own inventory. This is not trade consent or
// dispatch. Use the ordinary core split operation, never SetCount/CreateItem.
inline Item* PrepareStack(Player* supplier, Item* item, uint32 count, uint32 reserve, std::string const& trial,
    bool dynamicAuthorized=false)
{
    if (!Ready(supplier) || !item || trial.size()!=36 ||
        !Configured("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED", "1") ||
        (!dynamicAuthorized&&(!Configured("LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID", trial) ||
        !Configured("LIVING_WORLD_MATERIAL_TRADE_SUPPLIER_GUID", std::to_string(supplier->GetGUID().GetCounter())) ||
        !Configured("LIVING_WORLD_MATERIAL_TRADE_ITEM_ID", std::to_string(item->GetEntry())))) ||
        item->GetOwnerGUID()!=supplier->GetGUID() || !count || count>20 || reserve>100000 ||
        !Player::IsInventoryPos(item->GetBagSlot(),item->GetSlot()) || item->IsInTrade() ||
        !item->CanBeTraded(false,true) || item->IsSoulBound() || item->IsBoundAccountWide() ||
        supplier->HasQuestForItem(item->GetEntry())) return nullptr;
    uint32 const total=supplier->GetItemCount(item->GetEntry()),gold=supplier->GetMoney();
    if (uint64(total)<uint64(count)+reserve || item->GetCount()<count) return nullptr;
    if (item->GetCount()==count) return item;
    uint16 destination=0;
    auto fits=[&](uint8 bag,uint8 slot)
    {
        if (supplier->GetItemByPos(bag,slot)) return false;
        ItemPosCountVec planned;
        uint16 const position=uint16(bag)<<8|slot;
        return supplier->CanStoreItem(bag,slot,planned,item->GetEntry(),count,item,false)==EQUIP_ERR_OK &&
            planned.size()==1 && planned[0].pos==position && planned[0].count==count;
    };
    for (uint8 slot=INVENTORY_SLOT_ITEM_START;slot<INVENTORY_SLOT_ITEM_END && !destination;++slot)
        if (fits(INVENTORY_SLOT_BAG_0,slot)) destination=uint16(INVENTORY_SLOT_BAG_0)<<8|slot;
    for (uint8 bag=INVENTORY_SLOT_BAG_START;bag<INVENTORY_SLOT_BAG_END && !destination;++bag)
    {
        auto* container=supplier->GetBagByPos(bag);
        if (!container) continue;
        for (uint32 slot=0;slot<container->GetBagSize() && slot<36 && !destination;++slot)
            if (fits(bag,uint8(slot))) destination=uint16(bag)<<8|uint16(slot);
    }
    if (!destination) return nullptr;
    uint32 const entry=item->GetEntry(),original=item->GetCount();
    auto const originalGuid=item->GetGUID();
    uint16 const source=uint16(item->GetBagSlot())<<8|item->GetSlot();
    supplier->SplitItem(source,destination,count);
    auto* prepared=supplier->GetItemByPos(destination);
    // A rejected core split or unexpected inventory effect is unconfirmed;
    // never fabricate compensation or issue a trade from this return value.
    if (!prepared || prepared->GetGUID()==originalGuid || prepared->GetOwnerGUID()!=supplier->GetGUID() ||
        prepared->GetEntry()!=entry || prepared->GetCount()!=count || item->GetCount()!=original-count ||
        supplier->GetItemCount(entry)!=total || supplier->GetMoney()!=gold) return nullptr;
    return prepared;
}
// Called only on the world thread AFTER the sidecar's durable one-shot dispatch
// authorization. Its Lua bridge is an internal trial primitive, not a model
// tool. Native env gates and the in-boot guard do not replace durable consent.
inline Result Execute(Player* supplier, Player* recipient, Terms const& terms)
{
    Result result;
    bool const staticTrial=Configured("LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID",terms.trial);
    auto const epoch=[](){return std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();};
    bool const dynamicTrial=TradePermitRegistry().AllowsExecution(terms.trial,reinterpret_cast<uintptr_t>(supplier),
        reinterpret_cast<uintptr_t>(recipient),terms.stack.GetCounter(),terms.item,terms.count,terms.price,
        terms.supplierReserve,terms.recipientGoldReserve,epoch());
    if (terms.trial.size() != 36 || (!staticTrial&&!dynamicTrial) ||
        !Configured("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED", "1") || !Ready(supplier) || !Ready(recipient) ||
        supplier == recipient || supplier->GetGUID() == recipient->GetGUID() ||
        (staticTrial&&(!Configured("LIVING_WORLD_MATERIAL_TRADE_SUPPLIER_GUID", std::to_string(supplier->GetGUID().GetCounter())) ||
        !Configured("LIVING_WORLD_MATERIAL_TRADE_RECIPIENT_GUID", std::to_string(recipient->GetGUID().GetCounter())))) ||
        !terms.item || !terms.count || terms.count > 100000 || terms.price > 2147483647 ||
        terms.supplierReserve > 100000 || terms.recipientGoldReserve > 2147483647 ||
        supplier->GetTeamId() != recipient->GetTeamId() || !supplier->IsWithinDistInMap(recipient, 5.0f, false))
        return result;
    Item* item = supplier->GetItemByGuid(terms.stack);
    result.before = Observe(supplier, recipient, terms.item);
    if (!item || item->GetOwnerGUID() != supplier->GetGUID() || item->GetEntry() != terms.item ||
        item->GetCount() != terms.count || !Player::IsInventoryPos(item->GetBagSlot(), item->GetSlot()) ||
        !item->CanBeTraded(false, true) || item->IsInTrade() ||
        uint64(result.before.supplierItems) < uint64(terms.count) + terms.supplierReserve ||
        uint64(result.before.recipientGold) < uint64(terms.price) + terms.recipientGoldReserve ||
        uint64(result.before.supplierGold) + terms.price > 2147483647)
        return result;

    // Mark before any native handler. A rejected/interrupted trial cannot be
    // replayed in this boot; the durable sidecar journal protects restarts.
    if(staticTrial){static std::unordered_set<std::string> attemptedTrials;if(!attemptedTrials.insert(terms.trial).second)return result;}
    else
    {
        if(!TradePermitRegistry().ConsumeExecution(terms.trial,reinterpret_cast<uintptr_t>(supplier),reinterpret_cast<uintptr_t>(recipient),
            terms.stack.GetCounter(),terms.item,terms.count,terms.price,terms.supplierReserve,terms.recipientGoldReserve,epoch()))return result;
    }
    uint8 const bagSlot = item->GetBagSlot(), itemSlot = item->GetSlot();
    result.attempted = true;
    WorldPacket begin(CMSG_INITIATE_TRADE);
    begin << recipient->GetGUID();
    supplier->GetSession()->HandleInitiateTradeOpcode(begin);
    auto pair = [&]() {
        return supplier->GetTradeData() && recipient->GetTradeData() &&
            supplier->GetTradeData()->GetTrader() == recipient && recipient->GetTradeData()->GetTrader() == supplier;
    };
    if (!pair()) return result;
    auto cancel = [&]() { if (pair()) supplier->TradeCancel(true); };
    result.completion = supplier->GetTradeData()->ObserveAiMmoCompletion();
    if (!result.completion) { cancel(); return result; }
    WorldPacket open(CMSG_BEGIN_TRADE);
    recipient->GetSession()->HandleBeginTradeOpcode(open);
    WorldPacket stock(CMSG_SET_TRADE_ITEM, 3);
    stock << uint8(0) << bagSlot << itemSlot;
    supplier->GetSession()->HandleSetTradeItemOpcode(stock);
    WorldPacket payment(CMSG_SET_TRADE_GOLD, 4);
    payment << terms.price;
    recipient->GetSession()->HandleSetTradeGoldOpcode(payment);
    if (!pair()) return result;
    auto* s = supplier->GetTradeData();
    auto* r = recipient->GetTradeData();
    bool exact = s->GetMoney() == 0 && r->GetMoney() == terms.price && !s->GetSpell() && !r->GetSpell();
    for (uint8 slot = 0; slot < TRADE_SLOT_COUNT; ++slot)
        exact = exact && s->GetItem(TradeSlots(slot)) == (slot == 0 ? item : nullptr) && !r->GetItem(TradeSlots(slot));
    // No event-loop yield between these checks and ordinary acceptance handlers.
    Snapshot current = Observe(supplier, recipient, terms.item);
    Item* currentItem = supplier->GetItemByGuid(terms.stack);
    if (!exact || !currentItem || currentItem != item || currentItem->GetCount() != terms.count || current.supplierItems != result.before.supplierItems ||
        current.recipientItems != result.before.recipientItems || current.supplierGold != result.before.supplierGold ||
        current.recipientGold != result.before.recipientGold) { cancel(); return result; }
    WorldPacket acceptSupplier(CMSG_ACCEPT_TRADE);
    supplier->GetSession()->HandleAcceptTradeOpcode(acceptSupplier);
    if (!pair()) { result.after = Observe(supplier, recipient, terms.item); return result; }
    WorldPacket acceptRecipient(CMSG_ACCEPT_TRADE);
    recipient->GetSession()->HandleAcceptTradeOpcode(acceptRecipient);
    result.after = Observe(supplier, recipient, terms.item);
    // Commit callback, both deltas and independently recorded settlement are
    // still required. Neither attempted nor disappearance of TradeData is success.
    cancel();
    return result;
}
}
#endif
