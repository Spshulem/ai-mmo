import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {payloadHash,WorkConflict} from './actions.ts';
import {OperationSchema} from './commitments.ts';
import {readRendezvousDispatch} from './rendezvous-dispatch.ts';
import {currentRendezvousScope} from './native-rendezvous-evidence.ts';
import {RendezvousResult,validateRendezvousResult} from './rendezvous-result.ts';
import type {RendezvousScope} from './rendezvous.ts';

/** Caller holds the commitment lock. A fresh paired terminal observation can
 * fail the meeting only, never its produced craft obligation or a trade.
 * Old boots, missing legs and waiting actors keep their reservations. */
export async function verifyRendezvousFailure(db:Pool,c:PoolConnection,cohort:ReadonlySet<number>,scope:RendezvousScope,
  raw:unknown,now=Date.now){
  const op=OperationSchema.parse(raw);
  if(op.action!=='fail'||op.commitment_id!==scope.commitment_id)
    throw new WorkConflict('unsupported rendezvous failure');
  const [rows]=await c.execute<RowDataPacket[]>(
    'SELECT actor_soul_id,occurred_at_ms,payload_hash,payload_json,payload_exact_text FROM soul_world_event WHERE event_id=? FOR SHARE',[op.evidence_id]);
  if(rows.length!==1)throw new WorkConflict('rendezvous terminal evidence missing');
  const row=rows[0]!,source=row.payload_exact_text??row.payload_json;
  const body=typeof source==='string'?JSON.parse(source):source;
  const result=RendezvousResult.parse(body);
  if(result.event_id!==op.evidence_id||result.commitment_id!==op.commitment_id||payloadHash(body)!==row.payload_hash||
    Number(row.actor_soul_id)!==result.actors[0]!.actor.soul_id||Number(row.occurred_at_ms)!==result.observed_ms)
    throw new WorkConflict('rendezvous terminal evidence integrity');
  const {dispatch,version}=await readRendezvousDispatch(c,result.operation_id);
  if(version!==op.expected_version||payloadHash(dispatch.scope)!==payloadHash(scope))
    throw new WorkConflict('rendezvous failure dispatch changed');
  await currentRendezvousScope(db,c,cohort,scope,now);
  if(validateRendezvousResult(dispatch,result,now()).status!=='both_legs_ended')
    throw new WorkConflict('rendezvous actors still active');
}
