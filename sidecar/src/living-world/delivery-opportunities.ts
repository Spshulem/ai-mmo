import {z} from 'zod';
import type {Pool,RowDataPacket} from 'mysql2/promise';
import {payloadHash,WorkConflict} from './actions.ts';
import {CraftProductionIntent} from './craft-production.ts';
import {NativeSessionStore} from './native-sessions.ts';
import {verifyRendezvousObligation,type DeliveryObligationScope} from './rendezvous-obligation.ts';
import {reconcileRetiredMeetingOperation} from './meeting-restart-recovery.ts';

/** Discovery from verified production, never a manifest or movement lease. It
 * may terminally reconcile movement from a retired native boot before sampling.
 * Reuses the exact receipt verifier used at meeting acceptance. No new IDs,
 * reservations, provider requests or native commands are created here. */
export async function discoverDeliveryOpportunities(db:Pool,rawCohort:unknown,expectedBoot:string,now=Date.now){
 const cohort=z.array(z.number().int().positive().max(0xffffffff)).min(1).max(50)
  .refine(ids=>new Set(ids).size===ids.length).parse(rawCohort);
 z.string().uuid().parse(expectedBoot);
 const ids=cohort.map(()=>'?').join(','),members=new Set(cohort),native=new NativeSessionStore(db,members,now);
 async function assertBoot(){
  const c=await db.getConnection();
  try{await c.beginTransaction();if(await native.currentBoot(c)!==expectedBoot)throw new WorkConflict('retired runtime');}
  finally{try{await c.rollback();}finally{c.release();}}
 }
 await assertBoot();
 const [rows]=await db.execute<RowDataPacket[]>(`SELECT r.operation_id,d.soul_id recipient_soul_id,e.payload_json,e.payload_hash
  FROM soul_craft_demand_reservation r JOIN soul_item_demand d ON d.demand_id=r.demand_id
  JOIN soul_commitment_event e ON e.operation_id=r.operation_id
  WHERE r.state='produced' AND r.delivery_operation_id IS NULL AND r.delivered_ms IS NULL
   AND d.soul_id IN (${ids}) AND JSON_EXTRACT(e.payload_json,'$.intent.soul_id') IN (${ids})
  ORDER BY e.created_at ASC,r.operation_id ASC LIMIT 21`,[...cohort,...cohort]);
 const opportunities:(DeliveryObligationScope&{checked_ms:number})[]=[];let rejected=0;
 for(const row of rows.slice(0,20)){
  let intent:z.infer<typeof CraftProductionIntent>,recipient:number;
  try{
   const payload=typeof row.payload_json==='string'?JSON.parse(row.payload_json):row.payload_json;
   if(payloadHash(payload)!==row.payload_hash||payload?.kind!=='craft_production_dispatch')throw Error('integrity');
   intent=CraftProductionIntent.parse(payload.intent);recipient=z.coerce.number().int().positive().max(0xffffffff).parse(row.recipient_soul_id);
   if(!intent.demand_id||intent.operation_id!==row.operation_id||!members.has(intent.soul_id)||!members.has(recipient)||recipient===intent.soul_id)throw Error('actors');
  }catch{rejected++;continue;}
  await reconcileRetiredMeetingOperation(db,intent.operation_id,expectedBoot);
  const c=await db.getConnection();
  try{
   await c.beginTransaction();
   if(await native.currentBoot(c)!==expectedBoot)throw new WorkConflict('retired runtime');
   const actors=new Map<number,{soul_id:number;character_guid:number;generation:number}>();
   for(const soul of [intent.soul_id,recipient].sort((a,b)=>a-b)){
    const [mapping]=await c.execute<RowDataPacket[]>('SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR UPDATE',[soul]);
    const session=await native.currentActor(c,soul);
    if(mapping.length!==1||!session||session.boot_id!==expectedBoot||Number(mapping[0]!.character_guid)!==session.character_guid)
     throw new WorkConflict('actor unavailable');
    actors.set(soul,{soul_id:soul,character_guid:session.character_guid,generation:session.generation});
   }
   const scope:DeliveryObligationScope={boot_id:expectedBoot,supplier:actors.get(intent.soul_id)!,recipient:actors.get(recipient)!,
    terms:{craft_operation_id:intent.operation_id,demand_id:intent.demand_id!,item_id:intent.output.item_id,count:intent.output.count}};
   const [held]=await c.execute<RowDataPacket[]>('SELECT reserved_soul_id FROM soul_commitment_participant WHERE reserved_soul_id IN (?,?) FOR SHARE',[intent.soul_id,recipient]);
   if(held.length)throw new WorkConflict('participant reserved');
   const checked=now();await verifyRendezvousObligation(c,scope,checked);
   opportunities.push({...scope,checked_ms:checked});
  }catch(error){
   if(error instanceof WorkConflict||error instanceof z.ZodError||error instanceof SyntaxError)rejected++;else throw error;
  }finally{try{await c.rollback();}finally{c.release();}}
 }
 await assertBoot();
 const completed=now(),fresh=opportunities.filter(o=>o.checked_ms<=completed&&completed-o.checked_ms<5000);
 return {boot_id:expectedBoot,sample_completed_ms:completed,opportunities:fresh,sample_limit:20,truncated:rows.length>20,
  rejected_candidates:rejected,aged_out_candidates:opportunities.length-fresh.length,revalidation_required:true,
  command_authorized:false,destination_verified:false,current_stock_verified:false,delivery_verified:false};
}
