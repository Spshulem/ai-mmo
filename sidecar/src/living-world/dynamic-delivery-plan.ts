import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {payloadHash,WorkConflict} from './actions.ts';
import {MaterialTradeTerms} from './material-trade.ts';
import {projectMeetingPlan} from './meeting-plan.ts';
import {readRendezvousDispatch} from './rendezvous-dispatch.ts';
import {RendezvousResult,validateRendezvousResult} from './rendezvous-result.ts';
import {currentRendezvousScope} from './native-rendezvous-evidence.ts';
import {verifyRendezvousObligation} from './rendezvous-obligation.ts';

const uuid=z.string().uuid(),amount=z.number().int().nonnegative().max(100000);
const copper=z.number().int().nonnegative().max(2147483647);
export const DynamicDeliveryPrepare=z.object({meeting_operation_id:uuid,meeting_event_id:uuid,
  stack_guid:z.number().int().positive().max(0xffffffff),stack_count:z.number().int().positive().max(100000),
  supplier_item_count:z.number().int().positive().max(100000),recipient_item_count:amount,
  supplier_money:z.number().int().nonnegative().max(2147483647),
  recipient_money:z.number().int().nonnegative().max(2147483647)}).strict();
const decode=(v:unknown)=>typeof v==='string'?JSON.parse(v):v;

/** Price is operator policy, never supplied by the native caller. Preserve a
 * precise post-trade reserve and reject arithmetic that cannot be represented
 * by the authoritative character-money field. */
export function dynamicDeliveryPayment(rawPrice:unknown,supplierMoney:number,recipientMoney:number){
  const price=copper.parse(rawPrice),supplier=copper.parse(supplierMoney),recipient=copper.parse(recipientMoney);
  if(recipient<price||supplier>2147483647-price)throw new WorkConflict('delivery payment unavailable');
  return {price_copper:price,recipient_gold_reserve:recipient-price};
}

export function projectDynamicDeliveryPlan(row:Record<string,unknown>,now:number){
  const terms=MaterialTradeTerms.parse(decode(row.terms_exact_text));
  const created=Number(row.created_ms),expires=Number(row.expires_ms);
  if(!Number.isSafeInteger(now)||now<=0||payloadHash(terms)!==row.terms_hash||
    terms.craft_operation_id!==row.craft_operation_id||terms.demand_id!==row.demand_id||
    !Number.isSafeInteger(created)||created<=0||!Number.isSafeInteger(expires)||expires<=created||expires>created+30000)
    throw new WorkConflict('dynamic delivery plan integrity');
  return {meeting_commitment_id:uuid.parse(row.meeting_commitment_id),trade_commitment_id:uuid.parse(row.trade_commitment_id),
    meeting_operation_id:uuid.parse(row.meeting_operation_id),meeting_event_id:uuid.parse(row.meeting_event_id),terms,
    created_ms:created,expires_ms:expires,state:expires>now?'current' as const:'expired' as const};
}

async function verifiedArrival(db:Pool,c:PoolConnection,meetingCommitment:string,operation:string,event:string,
  cohort:ReadonlySet<number>,now:()=>number){
  const [plans]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_meeting_plan WHERE commitment_id=? FOR UPDATE',[meetingCommitment]);
  if(plans.length!==1)throw new WorkConflict('meeting plan missing');
  const plan=projectMeetingPlan(plans[0]!,now());
  if(plan.state!=='current')throw new WorkConflict('meeting plan expired');
  const {dispatch,version}=await readRendezvousDispatch(c,operation);
  if(version!==3||dispatch.scope.commitment_id!==meetingCommitment||payloadHash(dispatch.scope)!==payloadHash(plan.scope))
    throw new WorkConflict('meeting dispatch changed');
  const [events]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_world_event WHERE event_id=? FOR SHARE',[event]);
  const row=events[0],raw=row&&decode(row.payload_exact_text??row.payload_json),result=RendezvousResult.parse(raw);
  if(events.length!==1||result.event_id!==event||payloadHash(raw)!==row!.payload_hash||
    Number(row!.actor_soul_id)!==result.actors[0]!.actor.soul_id||Number(row!.occurred_at_ms)!==result.observed_ms||
    validateRendezvousResult(dispatch,result,now()).status!=='meeting_observed')throw new WorkConflict('meeting arrival unconfirmed');
  await currentRendezvousScope(db,c,cohort,plan.scope,now);await verifyRendezvousObligation(c,plan.scope,now());
  return plan;
}

/** Creates one immutable trade scope from a durable discovered meeting and a
 * fresh native arrival. Native snapshots are not trusted as delivery proof;
 * both actors must independently repeat them as offers before atomic handoff. */
export async function prepareDynamicDelivery(db:Pool,cohort:ReadonlySet<number>,raw:unknown,now=Date.now,priceCopper=0){
  const q=DynamicDeliveryPrepare.parse(raw),c=await db.getConnection();
  try{
    await c.beginTransaction();
    const [dispatchEvent]=await c.execute<RowDataPacket[]>('SELECT commitment_id FROM soul_commitment_event WHERE operation_id=? FOR SHARE',[q.meeting_operation_id]);
    if(dispatchEvent.length!==1)throw new WorkConflict('meeting dispatch missing');
    const meeting=uuid.parse(dispatchEvent[0]!.commitment_id);
    const plan=await verifiedArrival(db,c,meeting,q.meeting_operation_id,q.meeting_event_id,cohort,now);
    const count=plan.scope.terms.count;
    if(q.stack_count!==count||q.supplier_item_count<count||q.recipient_item_count>100000-count)
      throw new WorkConflict('delivery inventory changed');
    const [demandRows]=await c.execute<RowDataPacket[]>('SELECT version FROM soul_item_demand WHERE demand_id=? FOR SHARE',[plan.scope.terms.demand_id]);
    if(demandRows.length!==1)throw new WorkConflict('delivery demand missing');
    const payment=dynamicDeliveryPayment(priceCopper,q.supplier_money,q.recipient_money);
    const terms=MaterialTradeTerms.parse({kind:'material_trade',supplier_soul_id:plan.scope.supplier.soul_id,
      recipient_soul_id:plan.scope.recipient.soul_id,craft_operation_id:plan.scope.terms.craft_operation_id,
      demand_id:plan.scope.terms.demand_id,demand_version:Number(demandRows[0]!.version),item_id:plan.scope.terms.item_id,
      stack_guid:q.stack_guid,count,supplier_reserve:q.supplier_item_count-count,...payment});
    const [prior]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_dynamic_delivery_plan WHERE meeting_commitment_id=? FOR UPDATE',[meeting]);
    if(prior.length){
      const old=projectDynamicDeliveryPlan(prior[0]!,now());
      if(old.meeting_operation_id!==q.meeting_operation_id||old.meeting_event_id!==q.meeting_event_id||
        payloadHash(old.terms)!==payloadHash(terms)||old.state!=='current')throw new WorkConflict('dynamic delivery already scoped');
      await c.commit();return {...old,scope:plan.scope,duplicate:true,command_authorized:false as const,native_offer_required:true as const};
    }
    const created=now(),expires=Math.min(plan.expires_ms,created+30000);
    if(!Number.isSafeInteger(created)||expires<=created+5000)throw new WorkConflict('delivery window unavailable');
    const trade=randomUUID();
    await c.execute(`INSERT INTO soul_dynamic_delivery_plan(meeting_commitment_id,trade_commitment_id,meeting_operation_id,
      meeting_event_id,craft_operation_id,demand_id,terms_exact_text,terms_hash,created_ms,expires_ms)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,[meeting,trade,q.meeting_operation_id,q.meeting_event_id,plan.scope.terms.craft_operation_id,
      plan.scope.terms.demand_id,JSON.stringify(terms),payloadHash(terms),created,expires]);
    await c.commit();return {meeting_commitment_id:meeting,trade_commitment_id:trade,meeting_operation_id:q.meeting_operation_id,
      meeting_event_id:q.meeting_event_id,terms,created_ms:created,expires_ms:expires,state:'current' as const,scope:plan.scope,
      duplicate:false,command_authorized:false as const,native_offer_required:true as const};
  }catch(error){await c.rollback();throw error;}finally{c.release();}
}

export async function readDynamicDeliveryPlan(db:Pool,tradeCommitment:string,now=Date.now){
  uuid.parse(tradeCommitment);
  const [rows]=await db.execute<RowDataPacket[]>('SELECT * FROM soul_dynamic_delivery_plan WHERE trade_commitment_id=?',[tradeCommitment]);
  if(rows.length!==1)throw new WorkConflict('dynamic delivery plan required');
  const plan=projectDynamicDeliveryPlan(rows[0]!,now());
  if(plan.state!=='current')throw new WorkConflict('dynamic delivery plan expired');
  return plan;
}
