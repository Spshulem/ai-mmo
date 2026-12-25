import {z} from 'zod';
import type {Pool,RowDataPacket} from 'mysql2/promise';
import {payloadHash,WorkConflict} from './actions.ts';
import {RendezvousScopeSchema,type RendezvousScope} from './rendezvous.ts';
import {MeetingChoice,loadMeetingChoiceContext,assertMeetingChoiceScope,type ChoiceContext} from './meeting-choice.ts';
import {MEETING_EXECUTION_TTL_MS} from './meeting-plan.ts';
const Result=MeetingChoice.extend({model_response_accepted:z.boolean(),command_authorized:z.literal(false),native_offer_required:z.literal(true)});
export function projectMeetingChoice(row:RowDataPacket,scope:RendezvousScope,soulId:number,context:ChoiceContext,now:number){
 const raw=typeof row.result_json==='string'?JSON.parse(row.result_json):row.result_json;
 const result=Result.parse(raw),created=Number(row.created_ms),expires=Number(row.expires_ms),completed=Number(row.completed_ms);
 if(Number(row.soul_id)!==soulId||row.commitment_id!==scope.commitment_id||row.scope_hash!==payloadHash(scope)||
  row.context_hash!==payloadHash(context)||row.state!=='complete'||row.result_hash!==payloadHash(raw)||
  !Number.isSafeInteger(created)||created<=0||expires!==created+MEETING_EXECUTION_TTL_MS||expires<=now+5000||
  !Number.isSafeInteger(completed)||completed<created||completed>now)
  throw new WorkConflict('meeting intent unavailable');
 z.string().uuid().parse(row.request_id);
 if(result.choice==='meet'&&(!result.model_response_accepted||result.reason!==(context.role==='supplier'?'honor_owed_work':'need_item'))||
  result.choice==='decline'&&result.reason!=='prefer_other_work')throw new WorkConflict('meeting intent invalid');
 return {soul_id:soulId,choice:result.choice,expires_ms:expires};
}
/** Reads two independent choices, never generates one or grants native consent. */
export async function consumeMeetingChoices(getDb:()=>Pool,cohort:ReadonlySet<number>,configured:RendezvousScope,raw:unknown,now=Date.now){
 const scope=RendezvousScopeSchema.parse(raw);
 if(payloadHash(scope)!==payloadHash(RendezvousScopeSchema.parse(configured)))throw new WorkConflict('meeting intent outside scope');
 const db=getDb();
 const choices=[];
 for(const actor of [scope.supplier,scope.recipient]){
  const context=await loadMeetingChoiceContext(db,cohort,scope,actor.soul_id);
  const [rows]=await db.execute<RowDataPacket[]>('SELECT * FROM soul_meeting_choice WHERE commitment_id=? AND soul_id=?',[scope.commitment_id,actor.soul_id]);
  if(rows.length!==1)throw new WorkConflict('meeting intent missing');
  choices.push(projectMeetingChoice(rows[0]!,scope,actor.soul_id,context,now()));
 }
 // No transaction spans native work; the downstream evidence flow checks again.
 for(const actor of [scope.supplier,scope.recipient])await assertMeetingChoiceScope(db,cohort,scope,actor.soul_id,now);
 const expires=Math.min(...choices.map(c=>c.expires_ms));
 if(expires<=now()+5000)throw new WorkConflict('meeting intent expired');
 return {commitment_id:scope.commitment_id,boot_id:scope.boot_id,expires_ms:expires,choices,
  command_authorized:false,native_offer_required:true};
}
