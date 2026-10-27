import type {Pool,RowDataPacket} from 'mysql2/promise';
import {z} from 'zod';
import {MeetingChoice} from './meeting-choice.ts';
import {payloadHash} from './actions.ts';
import {MEETING_EXECUTION_TTL_MS} from './meeting-plan.ts';
const resultSchema=MeetingChoice.extend({model_response_accepted:z.boolean(),command_authorized:z.literal(false),native_offer_required:z.literal(true)});
/** Operator-only intent projection. Never use it as native consent or soul memory. */
export async function inspectMeetingChoices(db:Pick<Pool,'execute'>,soulId:number,now=Date.now()){
 const [rows]=await db.execute<RowDataPacket[]>(`SELECT state,result_json,result_hash,created_ms,expires_ms,completed_ms
 FROM soul_meeting_choice WHERE soul_id=? ORDER BY created_ms DESC,commitment_id DESC LIMIT 3`,[soulId]);
 let rejected=0;
 const records=rows.flatMap(row=>{
  try{
   const created=Number(row.created_ms),expires=Number(row.expires_ms);
   if(!Number.isSafeInteger(created)||created<=0||created>now||![60000,MEETING_EXECUTION_TTL_MS].includes(expires-created))throw Error('clock');
   let decision=null;
   if(row.state==='complete'){
    const raw=typeof row.result_json==='string'?JSON.parse(row.result_json):row.result_json;
    const parsed=resultSchema.parse(raw),completed=Number(row.completed_ms);
    if(payloadHash(raw)!==row.result_hash||!Number.isSafeInteger(completed)||completed<created||completed>now)throw Error('integrity');
    decision={choice:parsed.choice,reason:parsed.reason,model_response_accepted:parsed.model_response_accepted};
   }else if(row.state!=='pending'||row.result_json!==null||row.result_hash!==null||row.completed_ms!==null)throw Error('pending');
   return [{state:expires<=now?'expired':row.state,created_ms:created,expires_ms:expires,decision}];
  }catch{rejected++;return [];}
 });
 return {available:true,source:'model_intent_only',records,rejected_records:rejected,sample_limit:3,
  command_authorized:false,consent_verified:false,delivery_verified:false};
}
