import type {PoolConnection,RowDataPacket} from 'mysql2/promise';
import {payloadHash,WorkConflict} from './actions.ts';
import {CraftProductionIntent,validateCraftProduction} from './craft-production.ts';
import type {RendezvousScope} from './rendezvous.ts';
export type DeliveryObligationScope=Pick<RendezvousScope,'boot_id'|'supplier'|'recipient'>&{
 terms:Pick<RendezvousScope['terms'],'craft_operation_id'|'demand_id'|'item_id'|'count'>};

const decode=(v:unknown)=>typeof v==='string'?JSON.parse(v):v;
export interface RendezvousObligationEvidence {
  demand:Record<string,unknown>;reservation:Record<string,unknown>;dispatch:Record<string,unknown>;
  settlement:Record<string,unknown>;native:Record<string,unknown>;commitment:Record<string,unknown>;
}
/** A produced, undelivered obligation and still-current buyer demand justify
 * planning a meeting. This is not current supplier stock, item provenance,
 * payment consent or delivery proof; native trade must verify those separately.
 * Historical craft boot/generation may differ after restart, but body and soul
 * ownership must still match. Current buyer demand must match the current boot. */
export function validateRendezvousObligation(e:RendezvousObligationEvidence,s:DeliveryObligationScope,now=Date.now()){
  const {demand:d,reservation:r,dispatch:de,settlement:se,native:ne,commitment:c}=e,t=s.terms;
  const dispatch=decode(de.payload_json),settlement=decode(se.payload_json),native=decode(ne.payload_json);
  if(!dispatch||!settlement||!native||payloadHash(dispatch)!==de.payload_hash||payloadHash(settlement)!==se.payload_hash||
    payloadHash(native)!==ne.payload_hash||dispatch.kind!=='craft_production_dispatch'||
    settlement.kind!=='craft_production_settlement'||native.kind!=='craft_production_result')
    throw new WorkConflict('rendezvous craft evidence integrity');
  const i=CraftProductionIntent.parse(dispatch.intent);
  if(i.operation_id!==t.craft_operation_id||i.soul_id!==s.supplier.soul_id||i.character_guid!==s.supplier.character_guid||
    i.demand_id!==t.demand_id||i.output.item_id!==t.item_id||i.output.count!==t.count||
    de.operation_id!==i.operation_id||de.commitment_id!==i.commitment_id||de.resulting_state!=='indeterminate'||
    Number(de.resulting_version)!==i.expected_version+1||se.commitment_id!==i.commitment_id||
    se.resulting_state!=='fulfilled'||Number(se.resulting_version)!==i.expected_version+2||
    c.commitment_id!==i.commitment_id||c.state!=='fulfilled'||Number(c.version)!==i.expected_version+2||
    Number(se.at_ms)>now||!validateCraftProduction(i,settlement.receipt,Number(se.at_ms)).acknowledged||
    native.event_id!==i.operation_id||ne.event_id!==i.operation_id||Number(ne.actor_soul_id)!==i.soul_id||
    Number(ne.occurred_at_ms)!==settlement.receipt.observed_ms||payloadHash(native.receipt)!==payloadHash(settlement.receipt))
    throw new WorkConflict('rendezvous production unconfirmed');
  if(r.operation_id!==i.operation_id||r.commitment_id!==i.commitment_id||r.intent_hash!==payloadHash(i)||
    r.demand_id!==i.demand_id||Number(r.demand_version)!==i.demand_version||Number(r.item_id)!==i.output.item_id||
    Number(r.output_count)!==i.output.count||r.state!=='produced'||r.delivery_operation_id!==null||r.delivered_ms!==null)
    throw new WorkConflict('rendezvous obligation unavailable');
  if(!Number.isSafeInteger(now)||now<=0||d.demand_id!==t.demand_id||Number(d.soul_id)!==s.recipient.soul_id||
    Number(d.item_id)!==t.item_id||Number(d.remaining)<t.count||!Number.isSafeInteger(Number(d.remaining))||
    d.boot_id!==s.boot_id||Number(d.character_guid)!==s.recipient.character_guid||Number(d.generation)!==s.recipient.generation||
    !Number.isSafeInteger(Number(d.observed_ms))||Number(d.observed_ms)>now||now-Number(d.observed_ms)>=30000||
    !Number.isSafeInteger(Number(d.expires_ms))||Number(d.expires_ms)<=now)
    throw new WorkConflict('rendezvous demand changed');
  return {meeting_obligation_verified:true as const,current_stock_verified:false as const,delivery_verified:false as const};
}

/** Use inside CommitmentStore's transaction, after current actor checks.
 * Demand-before-reservation lock order matches craft delivery binding. */
export async function verifyRendezvousObligation(c:PoolConnection,s:DeliveryObligationScope,now=Date.now()){
  async function one(sql:string,args:(string|number)[]){
    const [rows]=await c.execute<RowDataPacket[]>(sql,args);
    if(rows.length!==1)throw new WorkConflict('rendezvous obligation evidence missing');
    return rows[0]!;
  }
  const demand=await one('SELECT * FROM soul_item_demand WHERE demand_id=? FOR UPDATE',[s.terms.demand_id]);
  const reservation=await one('SELECT * FROM soul_craft_demand_reservation WHERE operation_id=? FOR UPDATE',[s.terms.craft_operation_id]);
  const dispatch=await one('SELECT * FROM soul_commitment_event WHERE operation_id=? FOR SHARE',[s.terms.craft_operation_id]);
  const commitment=await one('SELECT commitment_id,state,version FROM soul_commitment WHERE commitment_id=? FOR SHARE',[dispatch.commitment_id]);
  const settlement=await one('SELECT *,UNIX_TIMESTAMP(created_at)*1000 at_ms FROM soul_commitment_event WHERE commitment_id=? AND resulting_version=? FOR SHARE',
    [dispatch.commitment_id,commitment.version]);
  const native=await one('SELECT * FROM soul_world_event WHERE event_id=? FOR SHARE',[s.terms.craft_operation_id]);
  validateRendezvousObligation({demand,reservation,dispatch,settlement,native,commitment},s,now);
}
