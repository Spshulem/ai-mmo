// Operator-only reconciliation. Read-only by default; --apply is required.
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {RowDataPacket} from 'mysql2/promise';
import {pool,closePool} from '../src/db.ts';
import {CraftProductionReconciliationStore} from '../src/living-world/craft-production-reconciliation.ts';

const uuid=z.string().uuid(),version=z.coerce.number().int().nonnegative().safe();
const args=process.argv.slice(2),value=(flag:string)=>{const at=args.indexOf(flag);return at<0?undefined:args[at+1]};
async function main(){
 const operationId=uuid.parse(value('--operation-id')),commitmentId=uuid.parse(value('--commitment-id'));
 const expectedVersion=version.parse(value('--expected-version')),apply=args.includes('--apply');
 const db=pool();
 const [rows]=await db.execute<RowDataPacket[]>(`SELECT c.state,c.version,r.state reservation_state,r.delivery_operation_id,r.delivered_ms,
   p.reserved_soul_id,(SELECT COUNT(*) FROM soul_world_event w WHERE w.event_id=r.operation_id) native_receipts,
   (SELECT COUNT(*) FROM soul_craft_production_reconciliation q WHERE q.operation_id=r.operation_id) reconciliations
   FROM soul_craft_demand_reservation r JOIN soul_commitment c ON c.commitment_id=r.commitment_id
   JOIN soul_commitment_participant p ON p.commitment_id=c.commitment_id
   WHERE r.operation_id=? AND r.commitment_id=?`,[operationId,commitmentId]);
 const row=rows[0];
 const eligible=rows.length===1&&row?.state==='indeterminate'&&Number(row.version)===expectedVersion
  &&row.reservation_state==='reserved'&&row.delivery_operation_id===null&&row.delivered_ms===null
  &&Number(row.native_receipts)===0&&Number(row.reconciliations)===0&&row.reserved_soul_id!==null;
 console.log(JSON.stringify({mode:apply?'apply':'preview',operation_id:operationId,commitment_id:commitmentId,
  expected_version:expectedVersion,eligible_for_authoritative_recheck:eligible,rows:rows.length,
  current_state:row?.state??null,reservation_state:row?.reservation_state??null,native_receipt_present:Number(row?.native_receipts??0)>0,
  already_reconciled:Number(row?.reconciliations??0)>0,production_credited:false,delivery_credited:false,replay_authorized:false}));
 if(!apply)return;
 if(!eligible)throw new Error('reconciliation preview is not eligible');
 const result=await new CraftProductionReconciliationStore(db).quarantine({kind:'craft_production_reconciliation',
  reconciliation_id:uuid.parse(value('--reconciliation-id')??randomUUID()),operation_id:operationId,commitment_id:commitmentId,
  expected_version:expectedVersion,outcome:'quarantined_unknown',observed_ms:Date.now()});
 console.log(JSON.stringify(result));
}
try{await main();}catch{console.error('Craft reconciliation refused: inspect the exact operation and durable evidence privately.');process.exitCode=1;}
finally{await closePool();}
