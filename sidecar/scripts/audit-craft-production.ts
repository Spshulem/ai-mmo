// Read-only operator diagnostic. A matching saved balance is corroboration,
// not a cast transaction callback, earned provenance, or buyer delivery.
import {z} from 'zod';
import {pool,closePool} from '../src/db.ts';
import {payloadHash} from '../src/living-world/actions.ts';
import {CraftProductionIntent,validateCraftProduction} from '../src/living-world/craft-production.ts';
import {reconcileCraftStock} from '../src/living-world/craft-stock.ts';
import type {RowDataPacket} from 'mysql2/promise';

async function main(){
 const commitment=z.string().uuid().parse(process.argv[2]);
 const schema=z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/).parse(process.env.CHARACTERS_DATABASE??'acore_characters');
 const c=await pool().getConnection();
 const decode=(v:any)=>typeof v==='string'?JSON.parse(v):v;
 try{
  await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  await c.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
  const [rows]=await c.execute<RowDataPacket[]>('SELECT payload_json,payload_hash,UNIX_TIMESTAMP(created_at)*1000 at_ms FROM soul_commitment_event WHERE commitment_id=? ORDER BY resulting_version',[commitment]);
  const dispatch=rows.filter(e=>decode(e.payload_json).kind==='craft_production_dispatch');
  const settlement=rows.filter(e=>decode(e.payload_json).kind==='craft_production_settlement');
  if(dispatch.length!==1||settlement.length!==1)throw new Error('unconfirmed');
  const d=dispatch[0]!,s=settlement[0]!,intent=CraftProductionIntent.parse(decode(d.payload_json).intent),receipt=decode(s.payload_json).receipt;
  const [native]=await c.execute<RowDataPacket[]>('SELECT payload_hash,payload_json FROM soul_world_event WHERE event_id=?',[intent.operation_id]);
  const n=native[0],e=n&&decode(n.payload_json);
  if(intent.commitment_id!==commitment||payloadHash(decode(d.payload_json))!==d.payload_hash
   ||payloadHash(decode(s.payload_json))!==s.payload_hash
   ||!validateCraftProduction(intent,receipt,Number(s.at_ms)).acknowledged
   ||native.length!==1||!n||payloadHash(e)!==n.payload_hash||e.kind!=='craft_production_result'
   ||payloadHash(e.receipt)!==payloadHash(receipt))throw new Error('unconfirmed');
  const ids=[...intent.inputs.map(v=>v.item_id),intent.output.item_id];
  const [items]=await c.execute<RowDataPacket[]>(`SELECT ii.guid,ii.itemEntry item_id,ii.count,ii.owner_guid
   FROM \`${schema}\`.character_inventory ci JOIN \`${schema}\`.item_instance ii ON ii.guid=ci.item
   LEFT JOIN \`${schema}\`.character_inventory bag ON bag.guid=ci.guid AND bag.item=ci.bag AND bag.bag=0
   WHERE ci.guid=? AND ii.itemEntry IN (${ids.map(()=>'?').join(',')}) AND (
    (ci.bag=0 AND (ci.slot<39 OR (ci.slot>=86 AND ci.slot<150)))
    OR (ci.bag<>0 AND bag.slot>=19 AND bag.slot<23))`,[intent.character_guid,...ids]);
  const result=reconcileCraftStock(intent,receipt,Number(s.at_ms),items);
  console.log(JSON.stringify({validated_native_production:true,...result,
   persistence_callback_verified:false,delivery_verified:false,earned_sale_verified:false}));
 }finally{try{await c.rollback();}finally{c.release();}}
}
try{await main();}catch{
 // DB errors may contain deployment details; do not dump them into public logs.
 console.error('Craft audit unconfirmed: check configuration, receipt integrity and database access privately.');
 process.exitCode=1;
}finally{await closePool();}
