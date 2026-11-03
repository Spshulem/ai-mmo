#pragma once
#include "AiMmoAuctionPickupNative.h"
#include "AiMmoAuctionPurchaseNative.h"
#include "AiMmoAuctionTravelLua.h"

namespace LuaPlayer
{
inline bool HasNearbyInteractableAuctioneer(Player* p)
{
    std::list<Creature*> nearby;
    ALEUtil::WorldObjectInRangeCheck check(false, p, 5.0f, TYPEMASK_UNIT, 0, 0, 1);
    Acore::CreatureListSearcher<ALEUtil::WorldObjectInRangeCheck> searcher(p, nearby, check);
    Cell::VisitObjects(p, searcher, 5.0f);
    for (auto* npc : nearby)
        if (npc && p->GetNPCIfCanInteractWith(npc->GetGUID(), UNIT_NPC_FLAG_AUCTIONEER) == npc)
            return true;
    return false;
}
inline bool HasNearbyInteractableMailbox(Player* p)
{
    std::list<GameObject*> nearby;
    ALEUtil::WorldObjectInRangeCheck check(false, p, 5.0f, TYPEMASK_GAMEOBJECT, 0, 0);
    Acore::GameObjectListSearcher<ALEUtil::WorldObjectInRangeCheck> searcher(p, nearby, check);
    Cell::VisitObjects(p, searcher, 5.0f);
    for (auto* box : nearby)
        if (box && p->GetGameObjectIfCanInteractWith(box->GetGUID(), GAMEOBJECT_TYPE_MAILBOX) == box)
            return true;
    return false;
}
inline int ReadOwnedAuctioneerForLot(lua_State* L, Player* p)
{
    auto auction = ALE::CHECKVAL<uint32>(L, 2);
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    if (!AiMmoAuctionPurchase::Enabled() || !auction || !AiMmoAuctionTravel::Safe(ai) ||
        ai->auctionTravel.Active() || !AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter()) ||
        p->soulGathering.Active() || p->GetLootGUID() || p->isMoving() || !p->HasSkill(129) ||
        HasNearbyInteractableAuctioneer(p))
    { lua_pushnil(L); return 1; }
    auto tombstone = "/azerothcore/env/dist/logs/ai-mmo-auction-purchase-" + std::to_string(auction) + ".once";
    if (access(tombstone.c_str(), F_OK) == 0) { lua_pushnil(L); return 1; }
    uint32 recipeSpell = p->HasSpell(3275) ? 3275 : (p->HasSpell(3276) ? 3276 : 0);
    uint32 outputItem = recipeSpell == 3275 ? 1251 : (recipeSpell == 3276 ? 2581 : 0);
    uint32 expectedRequired = recipeSpell == 3275 ? 1u : 2u;
    auto const* spell = recipeSpell ? sSpellMgr->GetSpellInfo(recipeSpell) : nullptr;
    auto const* output = outputItem ? sObjectMgr->GetItemTemplate(outputItem) : nullptr;
    if (!spell || !output || p->CanUseItem(output) != EQUIP_ERR_OK) { lua_pushnil(L); return 1; }
    uint32 required = 0, outputs = 0;
    for (std::size_t i = 0; i < spell->Reagent.size(); ++i)
    {
        if (spell->Reagent[i] <= 0) continue;
        if (spell->Reagent[i] != 2589 || !spell->ReagentCount[i] || spell->ReagentCount[i] > 20) { lua_pushnil(L); return 1; }
        required += spell->ReagentCount[i];
    }
    for (auto const& effect : spell->GetEffects())
        if (effect.Effect == SPELL_EFFECT_CREATE_ITEM)
        { if (effect.ItemType != outputItem) { lua_pushnil(L); return 1; } ++outputs; }
    auto const* spawn = AiMmoAuctionTravel::Find(ai);
    auto const* info = spawn ? sObjectMgr->GetCreatureTemplate(spawn->id1) : nullptr;
    auto* house = info ? sAuctionMgr->GetAuctionsMap(info->faction) : nullptr;
    auto* lot = house ? house->GetAuction(auction) : nullptr;
    auto* item = lot ? sAuctionMgr->GetAItem(lot->item_guid) : nullptr;
    uint32 carried = p->GetItemCount(2589, false), outputCarried = p->GetItemCount(outputItem, false);
    if (outputs != 1 || required != expectedRequired || carried || outputCarried || !lot || !item ||
        lot->item_template != 2589 || lot->itemCount < required - carried || lot->itemCount > 20 ||
        item->GetEntry() != 2589 || item->GetCount() != lot->itemCount || item->GetOwnerGUID() != lot->owner ||
        !lot->owner || lot->owner == p->GetGUID() || !AiMmoContinuousDuel::Selected(lot->owner.GetCounter()) ||
        lot->bidder || lot->bid || !lot->startbid || !lot->buyout || lot->startbid > lot->buyout ||
        lot->buyout > 10000 || lot->expire_time <= GameTime::GetGameTime().count() + 120 ||
        uint64(p->GetMoney()) < uint64(lot->buyout) + 1000)
    { lua_pushnil(L); return 1; }
    auto sellerAccount = sCharacterCache->GetCharacterAccountIdByGuid(lot->owner);
    ItemPosCountVec destinations;
    if (!sellerAccount || sellerAccount == p->GetSession()->GetAccountId() ||
        p->CanStoreNewItem(NULL_BAG, NULL_SLOT, destinations, 2589, lot->itemCount) != EQUIP_ERR_OK)
    { lua_pushnil(L); return 1; }
    lua_newtable(L);
    lua_pushnumber(L, spawn->spawnId); lua_setfield(L, -2, "spawn_id");
    lua_pushnumber(L, p->GetDistance(spawn->posX, spawn->posY, spawn->posZ)); lua_setfield(L, -2, "distance_yards");
    lua_pushstring(L, AiMmoAuctionTravel::Snapshot(p, spawn).c_str()); lua_setfield(L, -2, "snapshot");
    lua_pushnumber(L, lot->itemCount); lua_setfield(L, -2, "quantity");
    lua_pushnumber(L, lot->buyout); lua_setfield(L, -2, "buyout_copper");
    lua_pushnumber(L, p->GetMoney()); lua_setfield(L, -2, "wallet_copper");
    lua_pushnumber(L, recipeSpell); lua_setfield(L, -2, "recipe_spell_id");
    return 1;
}
inline int ReadOwnedMailboxForAuction(lua_State* L, Player* p)
{
    auto auction = ALE::CHECKVAL<uint32>(L, 2);
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    if (!auction || !AiMmoAuctionTravel::Safe(ai) || ai->auctionTravel.Active() ||
        !AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter()) || p->soulGathering.Active() ||
        p->GetLootGUID() || p->isMoving() || p->GetMails().size() > 128 || HasNearbyInteractableMailbox(p))
    { lua_pushnil(L); return 1; }
    auto const* spawn = AiMmoAuctionTravel::FindMailbox(ai);
    if (!spawn) { lua_pushnil(L); return 1; }
    uint32 matchedMail = 0, matchedQuantity = 0, matchedCopper = 0;
    char const* role = nullptr;
    for (auto const* mail : p->GetMails())
    {
        if (!mail || mail->messageType != MAIL_AUCTION || mail->state == MAIL_STATE_DELETED ||
            mail->receiver != p->GetGUID().GetCounter() || mail->COD ||
            mail->deliver_time > GameTime::GetGameTime().count() ||
            mail->expire_time <= GameTime::GetGameTime().count())
            continue;
        if (AiMmoAuctionPickup::Enabled() && !mail->money && mail->items.size() == 1)
        {
            auto parsed = AiMmoAuctionPickup::Parse(mail->subject, mail->body);
            if (!parsed || parsed->auction != auction) continue;
            auto tombstone = "/azerothcore/env/dist/logs/ai-mmo-auction-pickup-" + std::to_string(mail->messageID) + ".once";
            if (access(tombstone.c_str(), F_OK) == 0 || matchedMail ||
                parsed->seller == p->GetGUID().GetCounter() || !AiMmoContinuousDuel::Selected(parsed->seller))
            { lua_pushnil(L); return 1; }
            auto* item = p->GetMItem(mail->items[0].item_guid);
            ItemPosCountVec destinations;
            if (!item || item->GetGUID().GetCounter() != mail->items[0].item_guid || item->GetEntry() != 2589 ||
                item->GetOwnerGUID() != p->GetGUID() || item->GetCount() != parsed->quantity ||
                p->CanStoreItem(NULL_BAG, NULL_SLOT, destinations, item, false) != EQUIP_ERR_OK ||
                destinations.size() != 1 || destinations[0].count != parsed->quantity || p->GetItemByPos(destinations[0].pos))
            { lua_pushnil(L); return 1; }
            matchedMail = mail->messageID; matchedQuantity = parsed->quantity; role = "buyer";
        }
        else if (AiMmoAuctionCollect::Enabled() && mail->money && mail->items.empty())
        {
            auto sale = AiMmoAuctionCollection::Parse(mail->subject, mail->body);
            if (!sale || sale->auction != auction) continue;
            auto tombstone = "/azerothcore/env/dist/logs/ai-mmo-auction-collection-" + std::to_string(mail->messageID) + ".once";
            if (access(tombstone.c_str(), F_OK) == 0 || matchedMail || mail->money != sale->amount ||
                sale->buyer == p->GetGUID().GetCounter() || uint64(p->GetMoney()) + sale->amount > MAX_MONEY_AMOUNT)
            { lua_pushnil(L); return 1; }
            matchedMail = mail->messageID; matchedCopper = sale->amount; role = "seller";
        }
    }
    if (!matchedMail || !role) { lua_pushnil(L); return 1; }
    lua_newtable(L);
    lua_pushnumber(L, spawn->spawnId); lua_setfield(L, -2, "spawn_id");
    lua_pushnumber(L, p->GetDistance(spawn->posX, spawn->posY, spawn->posZ)); lua_setfield(L, -2, "distance_yards");
    lua_pushstring(L, AiMmoAuctionTravel::MailboxSnapshot(p, spawn).c_str()); lua_setfield(L, -2, "snapshot");
    lua_pushnumber(L, matchedMail); lua_setfield(L, -2, "mail_id");
    lua_pushstring(L, role); lua_setfield(L, -2, "role");
    lua_pushnumber(L, matchedQuantity); lua_setfield(L, -2, "quantity");
    lua_pushnumber(L, matchedCopper); lua_setfield(L, -2, "collect_copper");
    return 1;
}
inline int StartOwnedMailboxTrip(lua_State* L, Player* p)
{
    auto id = ALE::CHECKVAL<std::string>(L, 2), snapshot = ALE::CHECKVAL<std::string>(L, 3);
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    auto const* spawn = AiMmoAuctionTravel::FindMailbox(ai);
    if (!spawn || !AiMmoSoulAuthority::ValidId(id) || snapshot != AiMmoAuctionTravel::MailboxSnapshot(p, spawn) ||
        mkdir(("/azerothcore/env/dist/logs/ai-mmo-mailbox-trip-" + id + ".once").c_str(), 0700) != 0)
    { ALE::Push(L, false); return 1; }
    auto now = AiMmoInstanceExit::Now();
    ai->auctionTravel = {id, "walking", spawn->spawnId, p->GetMapId(), p->GetPhaseMask(), 0,
        p->soulChatAuthority.Generation(), now + 300000, now, p->GetPositionX(), p->GetPositionY(), p->GetPositionZ(), 0, "mailbox"};
    ai->rpgInfo.ChangeToIdle(); p->StopMoving(); p->GetMotionMaster()->Clear(); ai->SetNextCheckDelay(0);
    ALE::Push(L, true); return 1;
}
inline int ReadOwnedMailboxTrip(lua_State* L, Player* p)
{
    auto id = ALE::CHECKVAL<std::string>(L, 2);
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    if (!ai || !p->IsInWorld() || ai->auctionTravel.id != id || ai->auctionTravel.targetKind != "mailbox" ||
        (ai->auctionTravel.phase == "arrived" && !AiMmoAuctionTravel::Safe(ai)) ||
        ai->auctionTravel.generation != p->soulChatAuthority.Generation())
    { lua_pushnil(L); return 1; }
    lua_newtable(L);
    lua_pushstring(L, ai->auctionTravel.phase.c_str()); lua_setfield(L, -2, "phase");
    lua_pushnumber(L, ai->auctionTravel.arrivalGuid); lua_setfield(L, -2, "mailbox_guid");
    return 1;
}
inline int EndOwnedMailboxTrip(lua_State* L, Player* p)
{
    auto id = ALE::CHECKVAL<std::string>(L, 2);
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    if (!ai || ai->auctionTravel.id != id || ai->auctionTravel.targetKind != "mailbox" || !ai->auctionTravel.Active() ||
        ai->auctionTravel.generation != p->soulChatAuthority.Generation())
    { ALE::Push(L, false); return 1; }
    AiMmoAuctionTravel::Stop(ai, ai->auctionTravel.phase == "arrived" ? "finished" : "cancelled");
    ALE::Push(L, true); return 1;
}
inline int SelectSoulChatPeer(lua_State* L, Player* p)
{
    auto* peer = ALE::CHECKOBJ<Player>(L, 2);
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    auto* peerAi = peer ? GET_PLAYERBOT_AI(peer) : nullptr;
    if (!p || !peer || p == peer || !ai || !peerAi || ai->IsRealPlayer() || peerAi->IsRealPlayer() ||
        !p->IsInWorld() || !peer->IsInWorld() || !p->IsAlive() || !peer->IsAlive() ||
        p->IsInCombat() || peer->IsInCombat() || p->GetTeamId() != peer->GetTeamId() ||
        p->GetMapId() != peer->GetMapId() || p->GetInstanceId() != peer->GetInstanceId() ||
        !(p->GetPhaseMask() & peer->GetPhaseMask()) || !p->IsWithinDistInMap(peer, 25.0f))
    { ALE::Push(L, false); return 1; }
    p->SetSelection(peer->GetGUID());
    ALE::Push(L, true); return 1;
}
}
