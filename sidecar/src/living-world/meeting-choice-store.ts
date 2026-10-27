import {randomUUID} from 'node:crypto';
import type {Pool,RowDataPacket} from 'mysql2/promise';
import {z} from 'zod';
import {payloadHash,WorkConflict} from './actions.ts';
import {RendezvousScopeSchema,type RendezvousScope} from './rendezvous.ts';
import {MeetingChoice,evaluateMeetingChoice,type ChoiceContext} from './meeting-choice.ts';
import {MEETING_EXECUTION_TTL_MS} from './meeting-plan.ts';

const Result=MeetingChoice.extend({model_response_accepted:z.boolean(),command_authorized:z.literal(false),native_offer_required:z.literal(true)});
/** One model request per exact meeting/participant. An uncertain request remains
 * pending; retries never invoke inference again or extend a decision's lifetime.
 * This journal is model intent, never native evidence or reservation authority. */
export class MeetingChoiceStore {
 constructor(private db:Pool,private now=Date.now){}
 async evaluate(scope:RendezvousScope,soulId:number,context:ChoiceContext,
  infer:(system:string,user:string)=>Promise<unknown>,revalidate:()=>Promise<void>){
  const frozen=RendezvousScopeSchema.parse(scope),input=structuredClone(context);
  if(![frozen.supplier.soul_id,frozen.recipient.soul_id].includes(soulId)||
   input.role!==(soulId===frozen.supplier.soul_id?'supplier':'recipient')||
   input.item_id!==frozen.terms.item_id||input.count!==frozen.terms.count||input.obligation!=='produced_undelivered')
   throw new WorkConflict('meeting choice context changed');
  await revalidate();
  const scopeHash=payloadHash(frozen),contextHash=payloadHash(input),request=randomUUID(),at=this.now(),expires=at+MEETING_EXECUTION_TTL_MS;
  if(!Number.isSafeInteger(at)||at<=0||!Number.isSafeInteger(expires))throw new WorkConflict('invalid choice clock');
  const c=await this.db.getConnection();let row:RowDataPacket;
  try{
   await c.beginTransaction();
   await c.execute(`INSERT INTO soul_meeting_choice(commitment_id,soul_id,request_id,scope_hash,context_hash,created_ms,expires_ms)
    VALUES(?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE commitment_id=commitment_id`,
    [frozen.commitment_id,soulId,request,scopeHash,contextHash,at,expires]);
   const [rows]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_meeting_choice WHERE commitment_id=? AND soul_id=? FOR UPDATE',[frozen.commitment_id,soulId]);
   row=rows[0]!;
   if(!row||row.scope_hash!==scopeHash||row.context_hash!==contextHash)throw new WorkConflict('meeting choice identity reused');
   await c.commit();
  }catch(e){await c.rollback();throw e;}finally{c.release();}
  const project=(r:RowDataPacket)=>{
   if(this.now()>=Number(r.expires_ms))return {state:'expired' as const,decision:null,command_authorized:false as const};
   if(r.state==='pending')return {state:'pending' as const,decision:null,command_authorized:false as const};
   const raw=typeof r.result_json==='string'?JSON.parse(r.result_json):r.result_json;
   if(r.state!=='complete'||payloadHash(raw)!==r.result_hash||!Number.isSafeInteger(Number(r.completed_ms))||
    Number(r.completed_ms)<Number(r.created_ms))throw new WorkConflict('meeting choice result integrity');
   return {state:'complete' as const,decision:Result.parse(raw),command_authorized:false as const};
  };
  if(row.request_id!==request)return {...project(row),duplicate:true};
  // Durable claim is committed before the billable call. No DB lock spans it.
  const decision=await evaluateMeetingChoice(input,infer,revalidate),completed=this.now();
  const [updated]=await this.db.execute<import('mysql2/promise').ResultSetHeader>(
   "UPDATE soul_meeting_choice SET state='complete',result_json=CAST(? AS JSON),result_hash=?,completed_ms=? WHERE commitment_id=? AND soul_id=? AND request_id=? AND state='pending'",
   [JSON.stringify(decision),payloadHash(decision),completed,frozen.commitment_id,soulId,request]);
  if(updated.affectedRows!==1)throw new WorkConflict('meeting choice completion uncertain');
  return {...project({...row,state:'complete',result_json:decision,result_hash:payloadHash(decision),completed_ms:completed}),duplicate:false};
 }
}
