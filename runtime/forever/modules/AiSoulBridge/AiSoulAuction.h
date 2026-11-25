// SPDX-License-Identifier: GPL-2.0-or-later
// F12 owned auctions on WoW Forever (docs/ADAPTER_PROTOCOL_V2.md, "F12 owned auctions").
//
//   reader  auction_listing_quote     04_owned_auction_trial.lua quote()/eligible()/economic_observation() + ReadOwnedAuctioneer
//   reader  auction_lot_route         AiMmoAuctionVisitLua.h ReadOwnedAuctioneerForLot
//   reader  mailbox_route             AiMmoAuctionVisitLua.h ReadOwnedMailboxForAuction
//   reader  auction_purchase_offer    AiMmoAuctionPurchaseNative.h Observe (ReadSoulAuctionPurchaseOffer)
//   reader  auction_pickup_offer      AiMmoAuctionPickupNative.h Observe (ReadSoulAuctionPickupOffer)
//   reader  auction_collection_offer  AiMmoAuctionCollectNative.h Observe (ReadSoulAuctionCollectionOffer)
//   reader  auction_witness           ReadSoulAuction{Listing,Purchase,Pickup,Collection}Witness
//   lease   auction_trip / mailbox_trip   AiMmoAuctionTravelNative.h Drive (Start/Read/EndOwned{Auction,Mailbox}Trip)
//   lease   auction_list              mod-ale-owned-auction.patch SubmitOwnedAuction (commodity listing)
//   lease   auction_buy               AiMmoAuctionPurchaseNative.h Submit (commodity quote + confirm)
//   lease   auction_pickup            AiMmoAuctionPickupNative.h Submit (CMSG_MAIL_TAKE_ITEM)
//   lease   auction_collect           AiMmoAuctionCollectNative.h Submit (CMSG_MAIL_TAKE_MONEY)
//   event   player.loot_item          04_owned_auction_trial.lua's loot event (RegisterPlayerEvent 32)
//
// Patch 0013 (TrinityCore): SoulAuctionWitness.h, the mail take witness (HandleMailTakeMoney / HandleMailTakeItem), the
// looted-stack hooks in Player::StoreLootItem (azerothcore-owned-auction-loot-stack) and
// AuctionHouseObject::GetCommodityPurchaseSlice (which lots a commodity buyout takes).

#pragma once

namespace AiSoul
{

class SoulProtocol;

void RegisterAuctionFamily(SoulProtocol& protocol);

} // namespace AiSoul
