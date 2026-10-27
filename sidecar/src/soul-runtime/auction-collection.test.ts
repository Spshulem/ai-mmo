import { expect, test } from "bun:test";
import { AuctionCollectionWitnessSchema, validateCollectionContext } from "./auction-collection.ts";
import { reconcileOwnedAuction, type AuctionSnapshot } from "../owned-auction-receipt.ts";

const boot="00000000-0000-4000-8000-000000000001";
export const collectionFixture=()=>({format:"native-auction-collection-v1" as const,evidence_source:"native_mail_take_money" as const,
  boot_id:boot,character_guid:10,actor_generation:2,native_generation:3,observed_at_ms:5_000_000,
  mail_id:41,auction_id:30,item_id:2589 as const,quantity:2,buyer_character_guid:11,sale_copper:80,buyout_copper:80,
  deposit_returned_copper:10,fee_copper:4,collected_copper:86,wallet_before_copper:1000,wallet_after_copper:1086,
  durability_verified:false as const});
const intent={source:"native_loot_event",owner:10,item:20,entry:2589,count:2,bid:40,buyout:80,observed_at:1000,attempt_at:1100};
const prior={source:"native_listing_snapshot",auction:30,owner:10,item:20,entry:2589,count:2,bid:40,buyout:80,deposit:10,observed_at:1200};
const snapshot=():AuctionSnapshot=>({now:5001,nowMs:5_001_100,auctions:[],
  item:{guid:20,owner_guid:11,itemEntry:2589,count:2},inventoryOwners:[11],attachments:[],sellerWalletCopper:1086,
  mails:[{id:40,messageType:2,receiver:11,subject:"2589:0:1:30:2",body:"a:80:80:0:0:0:0",money:0,deliver_time:1300},
    {id:41,messageType:2,receiver:10,subject:"2589:0:2:30:2",body:"b:80:80:10:4:0:0",money:0,deliver_time:4900}]});

test("collection needs an exact native mail transfer AND persisted custody/wallet",()=>{
  const s=snapshot(),w=collectionFixture(),before=JSON.stringify(s);
  expect(reconcileOwnedAuction(intent,s,prior).state).toBe("settlement_unconfirmed");
  expect(reconcileOwnedAuction(intent,s,prior,w)).toMatchObject({state:"seller_wallet_collected",
    wallet_collection_verified:true,seller_collected_copper:86,fee_copper:4});
  expect(JSON.stringify(s)).toBe(before);
  for(const change of [{sellerWalletCopper:null},{sellerWalletCopper:1085},{sellerWalletCopper:1087},
    {mails:s.mails.map(m=>m.id===41?{...m,money:86}:m)}])
    expect(reconcileOwnedAuction(intent,{...s,...change},prior,w).state).toBe("collection_persistence_unconfirmed");
  for(const change of [{mail_id:42},{auction_id:31},{quantity:3},{buyer_character_guid:12},
    {observed_at_ms:4_899_999},{observed_at_ms:5_001_101},{observed_at_ms:4_000_000}])
    expect(reconcileOwnedAuction(intent,s,prior,{...w,...change}).state).toBe("evidence_conflict");
});
test("native collection cannot be manufactured from a zero mail, generic wallet delta or wrong epoch",()=>{
  const w=collectionFixture(),ctx={boot,body:10,generation:2,online:true,actorObservedMs:5_000_000,nowMs:5_001_000};
  expect(validateCollectionContext(AuctionCollectionWitnessSchema.parse(w),ctx)).toEqual(w);
  for(const change of [{boot:crypto.randomUUID()},{body:11},{generation:3},{online:false},
    {nowMs:4_999_999},{nowMs:5_300_001},{actorObservedMs:4_800_000},{actorObservedMs:5_001_001}])
    expect(()=>validateCollectionContext(w,{...ctx,...change})).toThrow();
  for(const change of [{wallet_after_copper:1087},{collected_copper:85},{fee_copper:81},{durability_verified:true},
    {buyer_character_guid:10},{format:"wallet_delta"},{deposit_returned_copper:1001},{native_generation:0}])
    expect(AuctionCollectionWitnessSchema.safeParse({...w,...change}).success).toBe(false);
});
test("millisecond native receipt is not rejected by the DB seconds projection",()=>{
  const s=snapshot();s.now=5000;s.nowMs=5_000_900;
  expect(reconcileOwnedAuction(intent,s,prior,{...collectionFixture(),observed_at_ms:5_000_800}).state).toBe("seller_wallet_collected");
});
