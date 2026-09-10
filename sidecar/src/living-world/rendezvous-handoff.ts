import {z} from 'zod';
import type {Pool,RowDataPacket} from 'mysql2/promise';
import {payloadHash,WorkConflict} from './actions.ts';
import {OperationSchema,ProposalSchema} from './commitments.ts';
import {readRendezvousDispatch} from './rendezvous-dispatch.ts';
import {currentRendezvousScope} from './native-rendezvous-evidence.ts';
import {verifyRendezvousObligation} from './rendezvous-obligation.ts';
import {RendezvousResult,validateRendezvousResult} from './rendezvous-result.ts';
import {materialTradeCommitmentAuthority} from './native-material-trade-authority.ts';
import {RendezvousScopeSchema,type RendezvousScope} from './rendezvous.ts';
import {projectMeetingPlan} from './meeting-plan.ts';
import {projectDynamicDeliveryPlan} from './dynamic-delivery-plan.ts';
const uuid=z.string().uuid();
export const RendezvousHandoff=z.object({operation_id:uuid,meeting_operation_id:uuid,meeting_event_id:uuid,
  trade_commitment_id:uuid,supplier_acceptance:OperationSchema,recipient_acceptance:OperationSchema}).strict();
const decode=(v:unknown)=>typeof v==='string'?JSON.parse(v):v;

/** No native effects. Transfers reservation ownership atomically, never through
 * an unreserved gap. Both trade offers must already be independently recorded.
 * The regular trade issuer remains the only authority to mutate inventory. */
export async function handoffRendezvous(db:Pool,cohort:ReadonlySet<number>,configured:RendezvousScope,
  tradeTrial:string,raw:unknown,now=Date.now){
  return performHandoff(db,cohort,raw,now,{scope:RendezvousScopeSchema.parse(configured),trade:tradeTrial});
}

/** Dynamic handoff resolves both commitments from immutable server records
 * while holding their rows. No environment-provided scope participates. */
export async function handoffDynamicRendezvous(db:Pool,cohort:ReadonlySet<number>,raw:unknown,now=Date.now){
  return performHandoff(db,cohort,raw,now);
}

async function performHandoff(db:Pool,cohort:ReadonlySet<number>,raw:unknown,now:()=>number,
 configured?:{scope:RendezvousScope;trade:string}){
  const q=RendezvousHandoff.parse(raw);
  const payload={kind:'rendezvous_trade_handoff',request:q},hash=payloadHash(payload),c=await db.getConnection();
  try{
    await c.beginTransaction();
    let scope:RendezvousScope,tradeTrial:string;
    if(configured){scope=configured.scope;tradeTrial=configured.trade;}
    else{
      const [deliveries]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_dynamic_delivery_plan WHERE trade_commitment_id=? FOR UPDATE',[q.trade_commitment_id]);
      if(deliveries.length!==1)throw new WorkConflict('dynamic delivery plan missing');
      const delivery=projectDynamicDeliveryPlan(deliveries[0]!,now());
      if(delivery.state!=='current'||delivery.meeting_operation_id!==q.meeting_operation_id||delivery.meeting_event_id!==q.meeting_event_id)
        throw new WorkConflict('dynamic delivery plan changed');
      const [meetings]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_meeting_plan WHERE commitment_id=? FOR UPDATE',[delivery.meeting_commitment_id]);
      if(meetings.length!==1)throw new WorkConflict('meeting plan missing');
      const meeting=projectMeetingPlan(meetings[0]!,now());
      if(meeting.state!=='current'||payloadHash(delivery.terms)!==String(deliveries[0]!.terms_hash))
        throw new WorkConflict('dynamic handoff scope changed');
      scope=meeting.scope;tradeTrial=delivery.trade_commitment_id;
    }
    if(q.trade_commitment_id!==tradeTrial||tradeTrial===scope.commitment_id||
      new Set([q.operation_id,q.supplier_acceptance.operation_id,q.recipient_acceptance.operation_id]).size!==3)
      throw new WorkConflict('rendezvous handoff scope changed');
    for(const [index,op] of [q.supplier_acceptance,q.recipient_acceptance].entries()){
      const actor=index===0?scope.supplier:scope.recipient;
      if(op.action!=='accept'||op.commitment_id!==tradeTrial||op.expected_version!==index||op.actor_soul_id!==actor.soul_id)
        throw new WorkConflict('rendezvous handoff acceptance changed');
    }
    const [rows]=await c.execute<RowDataPacket[]>(
      'SELECT * FROM soul_commitment WHERE commitment_id IN (?,?) ORDER BY commitment_id FOR UPDATE',[scope.commitment_id,tradeTrial]);
    if(rows.length!==2)throw new WorkConflict('rendezvous handoff commitments missing');
    const [prior]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_commitment_event WHERE operation_id=?',[q.operation_id]);
    if(prior.length){
      const p=prior[0]!;
      if(p.commitment_id!==scope.commitment_id||p.payload_hash!==hash||payloadHash(decode(p.payload_json))!==hash||
        p.resulting_state!=='fulfilled'||Number(p.resulting_version)!==4)
        throw new WorkConflict('rendezvous handoff identity reused');
      await c.commit();return {duplicate:true,command_authorized:false as const,trade_version:2};
    }
    const {dispatch,version}=await readRendezvousDispatch(c,q.meeting_operation_id);
    if(version!==3||payloadHash(dispatch.scope)!==payloadHash(scope))throw new WorkConflict('rendezvous handoff dispatch changed');
    const [events]=await c.execute<RowDataPacket[]>(
      'SELECT * FROM soul_world_event WHERE event_id=? FOR SHARE',[q.meeting_event_id]);
    if(events.length!==1)throw new WorkConflict('rendezvous meeting evidence missing');
    const e=events[0]!,body=decode(e.payload_exact_text??e.payload_json),result=RendezvousResult.parse(body);
    if(result.event_id!==q.meeting_event_id||payloadHash(body)!==e.payload_hash||
      Number(e.actor_soul_id)!==result.actors[0]!.actor.soul_id||Number(e.occurred_at_ms)!==result.observed_ms||
      validateRendezvousResult(dispatch,result,now()).status!=='meeting_observed')
      throw new WorkConflict('rendezvous meeting unconfirmed');
    await currentRendezvousScope(db,c,cohort,scope,now);
    await verifyRendezvousObligation(c,scope,now());
    const trade=rows.find(r=>r.commitment_id===tradeTrial)!,p=ProposalSchema.parse(decode(trade.proposal_exact_text??trade.proposal_json));
    const t=p.terms,m=scope.terms;
    if(trade.state!=='proposed'||Number(trade.version)!==0||payloadHash(p)!==trade.proposal_hash||p.commitment_id!==tradeTrial||
      Number(trade.deadline_ms)!==p.deadline_ms||t.kind!=='material_trade'||t.supplier_soul_id!==m.supplier_soul_id||
      t.recipient_soul_id!==m.recipient_soul_id||t.craft_operation_id!==m.craft_operation_id||t.demand_id!==m.demand_id||
      t.item_id!==m.item_id||t.count!==m.count)throw new WorkConflict('rendezvous delivery terms changed');
    const authority=materialTradeCommitmentAuthority(db,cohort,tradeTrial,now);
    await authority(c,p,q.supplier_acceptance);await authority(c,p,q.recipient_acceptance);
    const [members]=await c.execute<RowDataPacket[]>(
      'SELECT soul_id,accepted,reserved_soul_id FROM soul_commitment_participant WHERE commitment_id=? FOR UPDATE',[tradeTrial]);
    if(members.length!==2||members.some(a=>Number(a.accepted)!==0||a.reserved_soul_id!==null||!p.participants.includes(Number(a.soul_id))))
      throw new WorkConflict('rendezvous trade already reserved');
    await c.execute('UPDATE soul_commitment_participant SET reserved_soul_id=NULL WHERE commitment_id=?',[scope.commitment_id]);
    await c.execute('UPDATE soul_commitment_participant SET accepted=TRUE,reserved_soul_id=soul_id WHERE commitment_id=?',[tradeTrial]);
    await c.execute("UPDATE soul_commitment SET state='fulfilled',version=4,updated_at=CURRENT_TIMESTAMP(3) WHERE commitment_id=?",[scope.commitment_id]);
    await c.execute("UPDATE soul_commitment SET state='accepted',version=2,updated_at=CURRENT_TIMESTAMP(3) WHERE commitment_id=?",[tradeTrial]);
    for(const [index,op] of [q.supplier_acceptance,q.recipient_acceptance].entries())
      await c.execute('INSERT INTO soul_commitment_event(operation_id,commitment_id,payload_hash,payload_json,resulting_state,resulting_version) VALUES(?,?,?,CAST(? AS JSON),?,?)',
        [op.operation_id,tradeTrial,payloadHash(op),JSON.stringify(op),index===0?'proposed':'accepted',index+1]);
    await c.execute('INSERT INTO soul_commitment_event(operation_id,commitment_id,payload_hash,payload_json,resulting_state,resulting_version) VALUES(?,?,?,CAST(? AS JSON),?,4)',
      [q.operation_id,scope.commitment_id,hash,JSON.stringify(payload),'fulfilled']);
    await c.commit();return {duplicate:false,command_authorized:false as const,trade_version:2};
  }catch(error){await c.rollback();throw error;}finally{c.release();}
}
