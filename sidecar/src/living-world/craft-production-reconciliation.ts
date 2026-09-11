import {z} from 'zod';
import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {payloadHash,WorkConflict} from './actions.ts';
import {CraftProductionIntent} from './craft-production.ts';

const Request=z.object({
  kind:z.literal('craft_production_reconciliation'),
  reconciliation_id:z.string().uuid(),operation_id:z.string().uuid(),commitment_id:z.string().uuid(),
  expected_version:z.number().int().nonnegative().safe(),outcome:z.literal('quarantined_unknown'),
  observed_ms:z.number().int().positive().safe(),
}).strict();
export type CraftProductionReconciliationRequest=z.infer<typeof Request>;
const decode=(v:unknown)=>typeof v==='string'?JSON.parse(v):v;

/** Operator-only terminal quarantine. It records uncertainty; it does not
 * infer inventory, retry a command, certify production, or authorize delivery. */
export class CraftProductionReconciliationStore{
 constructor(private db:Pool,private now=Date.now,private minimumAgeMs=60000){}
 private async tx<T>(fn:(c:PoolConnection)=>Promise<T>){
  const c=await this.db.getConnection();
  try{await c.beginTransaction();const result=await fn(c);await c.commit();return result;}
  catch(error){await c.rollback();throw error;}finally{c.release();}
 }
 async quarantine(raw:unknown){
  const request=Request.parse(raw);
  if(request.observed_ms>this.now()||this.now()-request.observed_ms>300000)throw new WorkConflict('reconciliation observation stale');
  return this.tx(async c=>{
   // Commitment-first ordering serializes identical operator requests without
   // competing missing-row gap locks on the reconciliation journal.
   const [commitments]=await c.execute<RowDataPacket[]>('SELECT state,version FROM soul_commitment WHERE commitment_id=? FOR UPDATE',[request.commitment_id]);
   const commitment=commitments[0];
   if(!commitment)throw new WorkConflict('commitment not reconcilable');
   const [prior]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_craft_production_reconciliation WHERE reconciliation_id=? FOR UPDATE',[request.reconciliation_id]);
   if(prior[0]){
    const evidence=decode(prior[0].evidence_json);
    if(prior[0].evidence_hash!==payloadHash(evidence)||evidence?.request_hash!==payloadHash(request))throw new WorkConflict('reconciliation identity reused');
    return {state:'quarantined' as const,outcome:'quarantined_unknown' as const,duplicate:true,production_credited:false,delivery_credited:false,replay_authorized:false};
   }
   if(commitment.state!=='indeterminate'||Number(commitment.version)!==request.expected_version)throw new WorkConflict('commitment not reconcilable');
   const [reservations]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_craft_demand_reservation WHERE operation_id=? FOR UPDATE',[request.operation_id]);
   const reservation=reservations[0];
   if(!reservation||reservation.commitment_id!==request.commitment_id||reservation.state!=='reserved'||reservation.delivery_operation_id!==null||reservation.delivered_ms!==null)
    throw new WorkConflict('production reservation not reconcilable');
   const [events]=await c.execute<RowDataPacket[]>(`SELECT operation_id,payload_hash,payload_json,resulting_state,resulting_version,
      UNIX_TIMESTAMP(created_at)*1000 created_ms FROM soul_commitment_event WHERE commitment_id=? ORDER BY resulting_version FOR UPDATE`,[request.commitment_id]);
   const dispatches=events.filter(row=>{
    const value=decode(row.payload_json);return value?.kind==='craft_production_dispatch'&&value?.intent?.operation_id===request.operation_id;
   });
   if(dispatches.length!==1)throw new WorkConflict('production dispatch missing');
   const dispatch=dispatches[0]!,payload=decode(dispatch.payload_json),intent=CraftProductionIntent.parse(payload.intent);
   if(payloadHash(payload)!==dispatch.payload_hash||dispatch.operation_id!==request.operation_id||intent.commitment_id!==request.commitment_id
    ||intent.expected_version+1!==request.expected_version||dispatch.resulting_state!=='indeterminate'||Number(dispatch.resulting_version)!==request.expected_version)
    throw new WorkConflict('production dispatch integrity');
   if(reservation.intent_hash!==payloadHash(intent)||reservation.demand_id!==intent.demand_id
    ||Number(reservation.demand_version)!==intent.demand_version||Number(reservation.item_id)!==intent.output.item_id
    ||Number(reservation.output_count)!==intent.output.count)throw new WorkConflict('production reservation integrity');
   const [participants]=await c.execute<RowDataPacket[]>('SELECT soul_id,accepted,reserved_soul_id FROM soul_commitment_participant WHERE commitment_id=? FOR UPDATE',[request.commitment_id]);
   if(participants.length!==1||Number(participants[0]!.soul_id)!==intent.soul_id||Number(participants[0]!.accepted)!==1
    ||Number(participants[0]!.reserved_soul_id)!==intent.soul_id)throw new WorkConflict('production participant reservation changed');
   if(this.now()-Number(dispatch.created_ms)<this.minimumAgeMs)throw new WorkConflict('production dispatch still within receipt window');
   const settlements=events.filter(row=>decode(row.payload_json)?.kind==='craft_production_settlement');
   const [native]=await c.execute<RowDataPacket[]>('SELECT payload_hash,payload_json FROM soul_world_event WHERE event_id=? FOR SHARE',[request.operation_id]);
   if(settlements.length!==0||native.length!==0)throw new WorkConflict('native receipt requires authoritative settlement');
   const [byOperation]=await c.execute<RowDataPacket[]>('SELECT reconciliation_id FROM soul_craft_production_reconciliation WHERE operation_id=? FOR UPDATE',[request.operation_id]);
   if(byOperation.length)throw new WorkConflict('production operation already reconciled');
   const evidence={kind:'craft_production_reconciliation',outcome:request.outcome,reconciliation_id:request.reconciliation_id,
    operation_id:request.operation_id,commitment_id:request.commitment_id,request_hash:payloadHash(request),dispatch_hash:dispatch.payload_hash,
    observed_ms:request.observed_ms,native_receipt_present:false,production_credited:false,delivery_credited:false,replay_authorized:false};
   await c.execute(`INSERT INTO soul_craft_production_reconciliation
    (reconciliation_id,operation_id,commitment_id,outcome,evidence_hash,evidence_json,observed_ms)
    VALUES(?,?,?,?,?,CAST(? AS JSON),?)`,[request.reconciliation_id,request.operation_id,request.commitment_id,request.outcome,payloadHash(evidence),JSON.stringify(evidence),request.observed_ms]);
   await c.execute("UPDATE soul_commitment SET state='quarantined',version=version+1,updated_at=CURRENT_TIMESTAMP(3) WHERE commitment_id=?",[request.commitment_id]);
   await c.execute('UPDATE soul_commitment_participant SET reserved_soul_id=NULL WHERE commitment_id=?',[request.commitment_id]);
   await c.execute(`INSERT INTO soul_commitment_event(operation_id,commitment_id,payload_hash,payload_json,resulting_state,resulting_version)
    VALUES(?,?,?,CAST(? AS JSON),'quarantined',?)`,[request.reconciliation_id,request.commitment_id,payloadHash(evidence),JSON.stringify(evidence),request.expected_version+1]);
   return {state:'quarantined' as const,outcome:'quarantined_unknown' as const,duplicate:false,production_credited:false,delivery_credited:false,replay_authorized:false};
  });
 }
}
