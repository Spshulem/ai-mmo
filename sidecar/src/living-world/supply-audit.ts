import {z} from 'zod';
import type {Pool,RowDataPacket} from 'mysql2/promise';

/** Read-only aggregate coverage. Never equates a row count with a transaction. */
export async function auditSupply(db:Pool,rawCohort:unknown,now=Date.now()){
 const cohort=z.array(z.number().int().positive().max(0xffffffff)).min(1).max(50)
  .refine(ids=>new Set(ids).size===ids.length).parse(rawCohort);
 z.number().int().positive().safe().max(Number.MAX_SAFE_INTEGER-5000).parse(now);
 const c=await db.getConnection();
 const placeholders=cohort.map(()=>'?').join(',');
 const count=(row:RowDataPacket|undefined,key:string)=>z.coerce.number().int().nonnegative().safe().parse(row?.[key]??0);
 try{
  await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  await c.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
  const [sessions]=await c.execute<RowDataPacket[]>(`SELECT COUNT(*) fresh_online
   FROM soul_native_actor_session a JOIN soul_native_runtime r ON r.boot_id=a.boot_id
   JOIN soul_playerbot m ON m.soul_id=a.soul_id AND m.character_guid=a.character_guid
   WHERE a.soul_id IN (${placeholders}) AND a.online=1 AND a.observed_ms>? AND a.observed_ms<=?`,[...cohort,now-30000,now+5000]);
  const [demands]=await c.execute<RowDataPacket[]>(`SELECT COUNT(*) active_demands,COALESCE(SUM(d.remaining),0) units
   FROM soul_item_demand d JOIN soul_native_runtime r ON r.boot_id=d.boot_id
   JOIN soul_native_actor_session a ON a.soul_id=d.soul_id AND a.character_guid=d.character_guid
    AND a.boot_id=d.boot_id AND a.generation=d.generation
   JOIN soul_playerbot m ON m.soul_id=d.soul_id AND m.character_guid=d.character_guid
   WHERE d.soul_id IN (${placeholders}) AND a.online=1 AND a.observed_ms>? AND a.observed_ms<=?
    AND d.observed_ms>? AND d.observed_ms<=? AND d.expires_ms>? AND d.remaining>0`,
   [...cohort,now-30000,now+5000,now-30000,now+5000,now]);
  const [held]=await c.execute<RowDataPacket[]>(`SELECT COUNT(*) reserved_actors
   FROM soul_commitment_participant WHERE reserved_soul_id IN (${placeholders})`,cohort);
  const fresh=count(sessions[0],'fresh_online'),active=count(demands[0],'active_demands');
  return {observed_ms:now,cohort_size:cohort.length,fresh_online:fresh,
   missing_or_stale_sessions:cohort.length-fresh,active_demands:active,
   demanded_units:count(demands[0],'units'),reserved_actors:count(held[0],'reserved_actors'),
   bottleneck:fresh===0?'no_fresh_actor_sessions':active===0?'no_current_demand':'requires_supply_and_native_outcome_verification',
   selected_jobs_verified:false,delivery_verified:false,earned_sale_verified:false,command_authorized:false};
 }finally{try{await c.rollback();}finally{c.release();}}
}
