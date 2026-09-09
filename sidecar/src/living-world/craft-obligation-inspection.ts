import {CraftProductionIntent} from './craft-production.ts';
import {MaterialTradeIntent,validateMaterialTrade} from './material-trade.ts';
import {validateCraftDeliveryBinding} from './craft-delivery.ts';
import {payloadHash} from './actions.ts';
const decode=(v:unknown)=>typeof v==='string'?JSON.parse(v):v;

export const craftObligationColumns=`cr.operation_id craft_operation_id,cr.intent_hash craft_intent_hash,
 cr.commitment_id craft_commitment_id,cr.demand_id craft_demand_id,cr.demand_version craft_demand_version,
 cr.item_id craft_item_id,cr.output_count craft_output_count,cr.state craft_delivery_state,
 cr.delivery_operation_id,cr.delivered_ms,cd.soul_id demand_owner,cd.item_id demand_item,
 td.payload_json delivery_dispatch_json,td.payload_hash delivery_dispatch_hash,
 td.resulting_state delivery_dispatch_state,td.resulting_version delivery_dispatch_version,
 ts.payload_json delivery_settlement_json,ts.payload_hash delivery_settlement_hash,
 ts.resulting_state delivery_settlement_state,ts.resulting_version delivery_settlement_version,
 UNIX_TIMESTAMP(ts.created_at)*1000 delivery_settled_ms`;
export function craftObligationJoins(alias:'d'|'de'){
 return `LEFT JOIN soul_craft_demand_reservation cr ON cr.operation_id=${alias}.operation_id
  LEFT JOIN soul_item_demand cd ON cd.demand_id=cr.demand_id
  LEFT JOIN soul_commitment_event td ON td.operation_id=cr.delivery_operation_id
  LEFT JOIN soul_commitment tc ON tc.commitment_id=td.commitment_id
  LEFT JOIN soul_commitment_event ts ON ts.commitment_id=tc.commitment_id AND ts.resulting_version=tc.version`;
}

/** Historical obligation only. Neither current stock nor item-level provenance.
 * A ledger label alone cannot turn a dispatch into completed delivery. */
export function craftObligationInspection(row:Record<string,unknown>,raw:unknown){
 try{
  const i=CraftProductionIntent.parse(raw);
  if(row.craft_operation_id!==i.operation_id||row.craft_intent_hash!==payloadHash(i)
   ||row.craft_commitment_id!==i.commitment_id||row.craft_demand_id!==i.demand_id
   ||Number(row.craft_demand_version)!==i.demand_version||Number(row.craft_item_id)!==i.output.item_id
   ||Number(row.craft_output_count)!==i.output.count)return null;
  if(row.craft_delivery_state==='produced'){
   if(row.delivered_ms!==null)return null;
   return {status:row.delivery_operation_id===null?'awaiting_delivery':'delivery_reserved_unconfirmed',delivery_recorded:false};
  }
  if(row.craft_delivery_state!=='delivered')return null;
  const d=decode(row.delivery_dispatch_json),s=decode(row.delivery_settlement_json);
  if(payloadHash(d)!==row.delivery_dispatch_hash||payloadHash(s)!==row.delivery_settlement_hash
   ||d.kind!=='material_trade_dispatch'||s.kind!=='material_trade_settlement')return null;
  const trade=MaterialTradeIntent.parse(d.intent),at=Number(row.delivery_settled_ms);
  validateCraftDeliveryBinding(i,trade,{soul_id:row.demand_owner,item_id:row.demand_item});
  if(trade.operation_id!==row.delivery_operation_id||row.delivery_dispatch_state!=='indeterminate'
   ||Number(row.delivery_dispatch_version)!==trade.expected_version+1
   ||row.delivery_settlement_state!=='fulfilled'||Number(row.delivery_settlement_version)!==trade.expected_version+2
   ||Number(row.delivered_ms)!==s.receipt.observed_ms||!validateMaterialTrade(trade,s.receipt,at).acknowledged)return null;
  return {status:'delivery_recorded',delivery_recorded:true};
 }catch{return null;}
}
