import {test,expect} from 'bun:test';
import {AuctionJournalSchema} from './auction-reconciliation.ts';
import {AuctionListingWitnessSchema,listingMatchesOrigin,validateListingContext} from './auction-listing.ts';

const boot='00000000-0000-4000-8000-000000000001';
export const listingFixture=()=>({format:'native-auction-listing-v1' as const,evidence_source:'native_auction_sell_item' as const,
  boot_id:boot,character_guid:10,native_generation:3,actor_generation:2,observed_at_ms:1_100_500,
  auction_id:30,item_guid:20,item_id:2589 as const,quantity:2,bid_copper:40,buyout_copper:80,
  deposit_copper:10,wallet_before_copper:2000,wallet_after_copper:1990,durability_verified:false as const});
const journal=()=>AuctionJournalSchema.parse(JSON.stringify({decision_id:crypto.randomUUID(),source:'native_loot_event',
  owner:10,item:20,entry:2589,count:2,bid:40,buyout:80,observed_at:1000,attempt_at:1100,money_before:2000,
  native_origin:{source:'native_loot_body',boot_id:boot,character_guid:10,native_generation:3,actor_generation:2,observed_at_ms:1_000_000}}));
const receipt=()=>({source:'native_listing_snapshot' as const,auction:30,owner:10,item:20,entry:2589,count:2,
  bid:40,buyout:80,deposit:10,observed_at:1101});
test('listing requires original earned body, native handler transfer and exact persisted listing',()=>{
  const w=AuctionListingWitnessSchema.parse(listingFixture()),j=journal(),r=receipt();
  expect(listingMatchesOrigin(w,j,r)).toBe(true);
  expect(listingMatchesOrigin(w,{...j,native_origin:undefined},r)).toBe(false);
  for(const change of [{owner:11},{item:21},{count:3},{bid:41},{buyout:81},{money_before:1999},
    {attempt_at:1101},{attempt_at:1040},{observed_at:999}])
    expect(listingMatchesOrigin(w,{...j,...change},r)).toBe(false);
  for(const change of [{boot_id:crypto.randomUUID()},{character_guid:11},{actor_generation:3},
    {native_generation:4},{observed_at_ms:999999}])
    expect(listingMatchesOrigin(w,{...j,native_origin:{...j.native_origin!,...change}},r)).toBe(false);
  for(const change of [{auction:31},{owner:11},{item:21},{entry:2590},{count:3},{bid:41},{buyout:81},{deposit:11}])
    expect(listingMatchesOrigin(w,j,{...r,...change})).toBe(false);
});
test('listing receipt cannot be invented from a row, wallet difference or current identity',()=>{
  const w=listingFixture();
  for(const change of [{wallet_after_copper:1991},{wallet_before_copper:2001},{deposit_copper:1001},
    {durability_verified:true},{evidence_source:'database_row'},{native_generation:0},{quantity:21},
    {bid_copper:81},{buyout_copper:10001},{wallet_before_copper:109,wallet_after_copper:99}])
    expect(AuctionListingWitnessSchema.safeParse({...w,...change}).success).toBe(false);
  const actor={boot_id:boot,generation:2,native_generation:3,online:1,observed_ms:1_100_000,now_ms:1_101_000};
  expect(()=>validateListingContext(w,actor)).not.toThrow();
  expect(()=>validateListingContext(w,null)).toThrow();
  for(const change of [{boot_id:crypto.randomUUID()},{generation:3},{native_generation:4},{online:0},
    {observed_ms:900000},{observed_ms:1_101_001},{now_ms:1_100_499},{now_ms:1_400_501}])
    expect(()=>validateListingContext(w,{...actor,...change})).toThrow();
});
