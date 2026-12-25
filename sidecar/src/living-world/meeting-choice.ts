import {z} from 'zod';
import type {Pool,PoolConnection} from 'mysql2/promise';
import {RendezvousScopeSchema,type RendezvousScope} from './rendezvous.ts';
import {currentRendezvousScope} from './native-rendezvous-evidence.ts';
import {verifyRendezvousObligation} from './rendezvous-obligation.ts';
import {readPlayerProfile} from './profiles.ts';
import {normalizePolicy} from './policy.ts';
import {meetingOutcomeMemory} from './meeting-outcome-memory.ts';
import {WorkConflict} from './actions.ts';
import {assertCurrentMeetingPlan} from './meeting-plan.ts';

export const MeetingChoice=z.object({choice:z.enum(['meet','decline','defer']),
  reason:z.enum(['honor_owed_work','need_item','prefer_other_work','uncertain'])}).strict();
export type Choice=z.infer<typeof MeetingChoice>;
export type ChoiceContext={role:'supplier'|'recipient';item_id:number;count:number;
  obligation:'produced_undelivered';preferences:ReturnType<typeof normalizePolicy>;own_meeting_history:string};
export const meetingChoiceSystem=[
 'Choose only for this synthetic player, never for their partner.',
 'The supplied item obligation was verified. Preferences are preferences, not capabilities.',
 'Consider honoring owed work, your own priorities, and uncertainty. Declining or deferring is valid.',
 'Own meeting history is dated evidence, not current position, friendship, payment or delivery.',
 'Use only these grounded pairs: supplier meet/honor_owed_work; recipient meet/need_item;',
 'decline/prefer_other_work; or defer/uncertain. Never swap the supplier and recipient reasons.',
 'No travel time or current free-time estimate was verified. Do not invent either.',
 'A meet choice is only a proposal to your native controller. It cannot consent for anyone else,',
 'move characters, transfer items, spend currency, or imply completion. Return the requested enums only.',
].join(' ');

/** Read-only grounding, not offer evidence. No model call runs inside a DB transaction. */
export async function assertMeetingChoiceScope(db:Pool,cohort:ReadonlySet<number>,scope:RendezvousScope,soulId:number,now=Date.now){
 const s=RendezvousScopeSchema.parse(scope);
 if(![s.supplier.soul_id,s.recipient.soul_id].includes(soulId))throw new WorkConflict('not a meeting participant');
 const c=await db.getConnection();
 try{
  await c.beginTransaction();
  await currentRendezvousScope(db,c,cohort,s,now);
  await assertCurrentMeetingPlan(c,s,now());
  await verifyRendezvousObligation(c,s,now());
  const [existing]=await c.execute<import('mysql2/promise').RowDataPacket[]>(
   'SELECT commitment_id FROM soul_commitment WHERE commitment_id=? FOR SHARE',[s.commitment_id]);
  if(existing.length)throw new WorkConflict('meeting choice is pre-proposal only');
  const [held]=await c.execute<import('mysql2/promise').RowDataPacket[]>(
   'SELECT reserved_soul_id FROM soul_commitment_participant WHERE reserved_soul_id IN (?,?) FOR SHARE',
   [s.supplier.soul_id,s.recipient.soul_id]);
  if(held.length)throw new WorkConflict('meeting participant already reserved');
 }finally{await c.rollback();c.release();}
}
export async function loadMeetingChoiceContext(db:Pool,cohort:ReadonlySet<number>,scope:RendezvousScope,soulId:number){
 await assertMeetingChoiceScope(db,cohort,scope,soulId);
 return readMeetingChoiceContext(db,scope,soulId);
}
/** Context-only reader for an authority transaction that already owns actor
 * locks. Does not acquire a second connection or assert pre-proposal state. */
export async function readMeetingChoiceContext(db:Pool|PoolConnection,scope:RendezvousScope,soulId:number,now=Date.now(),lockProfile=false){
 if(![scope.supplier.soul_id,scope.recipient.soul_id].includes(soulId))throw new WorkConflict('not a meeting participant');
 const peer=soulId===scope.supplier.soul_id?scope.recipient:scope.supplier;
 const profile=await readPlayerProfile(db,soulId,lockProfile);
 return {role:soulId===scope.supplier.soul_id?'supplier':'recipient',item_id:scope.terms.item_id,count:scope.terms.count,
  obligation:'produced_undelivered',preferences:normalizePolicy(profile),
  own_meeting_history:(await meetingOutcomeMemory(db,soulId,peer.character_guid,now)).slice(0,3000)} satisfies ChoiceContext;
}
/** Revalidation after inference rejects changed bodies, obligations and reservations.
 * Even a successful choice still needs new native readiness and offer evidence. */
export async function evaluateMeetingChoice(context:ChoiceContext,
 infer:(system:string,user:string)=>Promise<unknown>,revalidate:()=>Promise<void>){
 try{
  const choice=MeetingChoice.parse(await infer(meetingChoiceSystem,JSON.stringify(context)));
  if(choice.choice==='meet'&&choice.reason!==(context.role==='supplier'?'honor_owed_work':'need_item'))
   throw new WorkConflict('ungrounded meeting reason');
  if(choice.choice==='decline'&&choice.reason!=='prefer_other_work')throw new WorkConflict('ungrounded refusal');
  await revalidate();
  return {...choice,model_response_accepted:true,command_authorized:false as const,native_offer_required:true as const};
 }catch{
  return {choice:'defer' as const,reason:'uncertain' as const,model_response_accepted:false,
   command_authorized:false as const,native_offer_required:true as const};
 }
}
