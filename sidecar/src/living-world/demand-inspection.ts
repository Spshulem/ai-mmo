import {z} from 'zod';
import type {Pool,RowDataPacket} from 'mysql2/promise';
const integer=z.coerce.number().int().nonnegative().safe();
const saved=z.object({demand_id:z.string().uuid(),item_id:integer.positive().max(0xffffffff),
  version:integer.positive(),remaining:integer.max(20),observed_ms:integer.positive(),expires_ms:integer.positive(),
  current_session:z.coerce.number().int().min(0).max(1)});
export function inspectDemandRow(raw:unknown,now:number){
  const r=saved.parse(raw);
  if(!Number.isSafeInteger(now)||r.observed_ms>now+5000||r.expires_ms!==r.observed_ms+30000)
    throw Error('invalid demand evidence');
  return {demand_id:r.demand_id,item_id:r.item_id,version:r.version,remaining:r.remaining,
    observed_ms:r.observed_ms,expires_ms:r.expires_ms,
    state:r.expires_ms<=now?'expired':!r.current_session?'session_unavailable':
      r.remaining===0?'no_shortage_observed':'active_at_sample'};
}
export async function readDemandInspection(db:Pick<Pool,'execute'>,soulId:number,now=Date.now()){
  z.number().int().positive().safe().parse(soulId);
  const [rows]=await db.execute<RowDataPacket[]>(`SELECT d.demand_id,d.item_id,d.version,d.remaining,d.observed_ms,d.expires_ms,
    CASE WHEN m.character_guid=d.character_guid AND a.character_guid=d.character_guid AND a.online=1
      AND a.boot_id=d.boot_id AND a.generation=d.generation AND r.boot_id=d.boot_id
      AND a.observed_ms>? AND a.observed_ms<=? THEN 1 ELSE 0 END AS current_session
    FROM soul_item_demand d LEFT JOIN soul_playerbot m ON m.soul_id=d.soul_id
    LEFT JOIN soul_native_actor_session a ON a.soul_id=d.soul_id
    LEFT JOIN soul_native_runtime r ON r.singleton=1
    WHERE d.soul_id=? ORDER BY d.item_id LIMIT 17`,[now-30000,now+5000,soulId]);
  if(rows.length>16)throw Error('demand catalog exceeded');
  return {available:true,soul_id:soulId,sampled_ms:now,demands:rows.map(row=>inspectDemandRow(row,now)),
    source:'native_demand_observations',command_authorized:false,completion_certified:false};
}
