import type {PoolConnection,RowDataPacket} from 'mysql2/promise';
import {z} from 'zod';
import {CraftProductionIntent} from './craft-production.ts';
import {payloadHash,WorkConflict} from './actions.ts';
import {craftObligationOutstanding} from './craft-delivery.ts';
type Intent=z.infer<typeof CraftProductionIntent>;
/** Caller owns the commitment transaction. No native actions here. */
export async function reserveCraftDemand(c:PoolConnection,i:Intent,cohort:ReadonlySet<number>,now:number){
 const [rows]=await c.execute<RowDataPacket[]>(`SELECT d.*,a.online,a.observed_ms actor_observed_ms,
   a.boot_id actor_boot,a.generation actor_generation,a.character_guid actor_guid,m.character_guid mapped_guid
   FROM soul_item_demand d JOIN soul_playerbot m ON m.soul_id=d.soul_id
   JOIN soul_native_actor_session a ON a.soul_id=d.soul_id WHERE d.demand_id=? FOR UPDATE`,[i.demand_id]);
 const d=rows[0];
 if(!Number.isSafeInteger(now)||rows.length!==1||!cohort.has(Number(d!.soul_id))
   ||d!.boot_id!==i.boot_id||d!.actor_boot!==i.boot_id||Number(d!.online)!==1
   ||Number(d!.generation)!==Number(d!.actor_generation)||Number(d!.character_guid)!==Number(d!.actor_guid)
   ||Number(d!.character_guid)!==Number(d!.mapped_guid)||Number(d!.version)!==i.demand_version
   ||Number(d!.item_id)!==i.output.item_id||Number(d!.expires_ms)<i.expires_ms
   ||Number(d!.expires_ms)<=now||now-Number(d!.observed_ms)>=30000||Number(d!.observed_ms)>now+5000
   ||now-Number(d!.actor_observed_ms)>=30000||Number(d!.actor_observed_ms)>now+5000)
   throw new WorkConflict('craft demand unavailable or changed');
 // The demand row lock serializes every claimant, including across revisions.
 // Produced stock holds capacity until delivery and newer demand are verified.
 // A locking current read is required under MySQL repeatable-read: an older
 // transaction snapshot may predate the claimant that just released the lock.
 // Delivery frees capacity only after a newer native inventory observation.
 // Otherwise stale pre-trade demand could manufacture a second production job.
 const [held]=await c.execute<RowDataPacket[]>('SELECT output_count,state,delivered_ms FROM soul_craft_demand_reservation WHERE demand_id=? FOR UPDATE',[i.demand_id]);
 const outstanding=held.filter(r=>craftObligationOutstanding(r,Number(d!.observed_ms)));
 const used=outstanding.reduce((sum,row)=>sum+Number(row.output_count),0),remaining=Number(d!.remaining);
 if(!Number.isSafeInteger(used)||!Number.isSafeInteger(remaining)||used<0||remaining-used<i.output.count)
   throw new WorkConflict('craft demand already reserved');
 await c.execute(`INSERT INTO soul_craft_demand_reservation(operation_id,commitment_id,demand_id,demand_version,item_id,output_count,intent_hash)
   VALUES(?,?,?,?,?,?,?)`,[i.operation_id,i.commitment_id,i.demand_id,i.demand_version,i.output.item_id,i.output.count,payloadHash(i)]);
}
/** Mark production, not delivery. Never silently free a shortage on expiry. */
export async function recordCraftProduction(c:PoolConnection,i:Intent){
 const [rows]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_craft_demand_reservation WHERE operation_id=? FOR UPDATE',[i.operation_id]);
 const r=rows[0];
 if(rows.length!==1||r!.state!=='reserved'||r!.commitment_id!==i.commitment_id||r!.demand_id!==i.demand_id
   ||Number(r!.demand_version)!==i.demand_version||Number(r!.item_id)!==i.output.item_id
   ||Number(r!.output_count)!==i.output.count||r!.intent_hash!==payloadHash(i))
   throw new WorkConflict('craft demand reservation changed');
 await c.execute("UPDATE soul_craft_demand_reservation SET state='produced' WHERE operation_id=?",[i.operation_id]);
}
