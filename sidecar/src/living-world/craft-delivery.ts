import type {PoolConnection,RowDataPacket} from 'mysql2/promise';
import {z} from 'zod';
import {CraftProductionIntent} from './craft-production.ts';
import {MaterialTradeIntent,MaterialTradeReceipt,validateMaterialTrade} from './material-trade.ts';
import {payloadHash,WorkConflict} from './actions.ts';
type Intent=z.infer<typeof MaterialTradeIntent>;
type Receipt=z.infer<typeof MaterialTradeReceipt>;
const decode=(v:unknown)=>typeof v==='string'?JSON.parse(v):v;

export function craftObligationOutstanding(row:Record<string,unknown>,demandObservedMs:number){
 const delivered=Number(row.delivered_ms);
 return row.state!=='delivered'||!Number.isSafeInteger(delivered)||delivered<=0
  ||!Number.isSafeInteger(demandObservedMs)||demandObservedMs<=delivered;
}

/** Match an obligation, not item provenance: fungible stock may have changed
 * since production. Full obligation only; partial deliveries need a ledger. */
export function validateCraftDeliveryBinding(raw:unknown,trade:Intent,demand:Record<string,unknown>){
 const craft=CraftProductionIntent.parse(raw),t=trade.terms;
 if(t.craft_operation_id!==craft.operation_id||craft.soul_id!==trade.supplier.soul_id
  ||craft.character_guid!==trade.supplier.character_guid||craft.demand_id!==t.demand_id
  ||craft.output.item_id!==t.item_id||craft.output.count!==t.count
  ||Number(demand.soul_id)!==trade.recipient.soul_id||Number(demand.item_id)!==t.item_id)
  throw new WorkConflict('craft delivery obligation changed');
 return craft;
}

/** Called inside the trade transaction, after native offer authority and before
 * dispatch. An uncertain trade keeps its binding indefinitely; never replay. */
export async function bindCraftDelivery(c:PoolConnection,i:Intent){
 if(!i.terms.craft_operation_id)return;
 const [demands]=await c.execute<RowDataPacket[]>('SELECT soul_id,item_id FROM soul_item_demand WHERE demand_id=? FOR UPDATE',[i.terms.demand_id]);
 const [rows]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_craft_demand_reservation WHERE operation_id=? FOR UPDATE',[i.terms.craft_operation_id]);
 const r=rows[0];
 if(demands.length!==1||rows.length!==1||r!.state!=='produced'||r!.delivery_operation_id!==null)
  throw new WorkConflict('craft delivery unavailable');
 const [events]=await c.execute<RowDataPacket[]>('SELECT payload_json,payload_hash FROM soul_commitment_event WHERE operation_id=?',[i.terms.craft_operation_id]);
 const e=events[0],p=e&&decode(e.payload_json);
 if(events.length!==1||!e||payloadHash(p)!==e.payload_hash||p.kind!=='craft_production_dispatch')
  throw new WorkConflict('craft dispatch integrity');
 const craft=validateCraftDeliveryBinding(p.intent,i,demands[0]!);
 if(r!.intent_hash!==payloadHash(craft)||r!.commitment_id!==craft.commitment_id||r!.demand_id!==craft.demand_id
  ||Number(r!.item_id)!==craft.output.item_id||Number(r!.output_count)!==craft.output.count
  ||Number(r!.demand_version)!==craft.demand_version)throw new WorkConflict('craft reservation integrity');
 await c.execute('UPDATE soul_craft_demand_reservation SET delivery_operation_id=? WHERE operation_id=?',[i.operation_id,craft.operation_id]);
}

/** Only after mandatory native receipt AND saved trade custody/payment checks.
 * Part of the same transaction as trade settlement; no game-table mutation. */
export async function recordCraftDelivery(c:PoolConnection,i:Intent,r:Receipt,now:number){
 if(!i.terms.craft_operation_id)return;
 if(!validateMaterialTrade(i,r,now).acknowledged)throw new WorkConflict('craft delivery unconfirmed');
 await c.execute('SELECT demand_id FROM soul_item_demand WHERE demand_id=? FOR UPDATE',[i.terms.demand_id]);
 const [rows]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_craft_demand_reservation WHERE operation_id=? FOR UPDATE',[i.terms.craft_operation_id]);
 const held=rows[0];
 if(rows.length!==1||held!.state!=='produced'||held!.delivery_operation_id!==i.operation_id
  ||held!.demand_id!==i.terms.demand_id||Number(held!.item_id)!==i.terms.item_id||Number(held!.output_count)!==i.terms.count)
  throw new WorkConflict('craft delivery binding changed');
 await c.execute("UPDATE soul_craft_demand_reservation SET state='delivered',delivered_ms=? WHERE operation_id=?",[r.observed_ms,i.terms.craft_operation_id]);
}
