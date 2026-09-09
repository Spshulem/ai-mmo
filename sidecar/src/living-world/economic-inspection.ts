import {payloadHash} from './actions.ts';
import {CraftProductionIntent,CraftProductionReceipt,validateCraftProduction} from './craft-production.ts';
import {MaterialTradeIntent,MaterialTradeReceipt,validateMaterialTrade} from './material-trade.ts';
import {craftObligationInspection} from './craft-obligation-inspection.ts';

const decode=(v:unknown)=>typeof v==='string'?JSON.parse(v):v;
/** Operator-only historical projection. Never expose raw journals or treat a
 * settled transfer as earned provenance, buyer use, or a completed craft job. */
export function economicInspection(row:Record<string,unknown>){
 try{
  const e=decode(row.economy_json);
  if(!e||payloadHash(e)!==row.economy_hash||row.economy_state!==row.state
    ||Number(row.economy_version)!==Number(row.version))return null;
  const craft=e.kind==='craft_production_dispatch'||e.kind==='craft_production_settlement';
  const trade=e.kind==='material_trade_dispatch'||e.kind==='material_trade_settlement';
  if(!craft&&!trade)return null;
  const settled=e.kind.endsWith('_settlement');
  const dispatch=settled?decode(row.dispatch_json):e;
  if(settled&&(payloadHash(dispatch)!==row.dispatch_hash
    ||row.dispatch_state!=='indeterminate'))return null;
  if(dispatch.kind!==(craft?'craft_production_dispatch':'material_trade_dispatch'))return null;
  const i=craft?CraftProductionIntent.parse(dispatch.intent):MaterialTradeIntent.parse(dispatch.intent);
  if(i.commitment_id!==row.commitment_id||Number(row.version)!==i.expected_version+(settled?2:1)
    ||row.state!==(settled?'fulfilled':'indeterminate'))return null;
  if(settled){
   if(Number(row.dispatch_version)!==i.expected_version+1)return null;
   const r=craft?CraftProductionReceipt.parse(e.receipt):MaterialTradeReceipt.parse(e.receipt);
   // Validate at the historical observation time, not against today's clock.
   const valid=craft?validateCraftProduction(i,r,r.observed_ms):validateMaterialTrade(i,r,r.observed_ms);
   if(!valid.acknowledged)return null;
  }
  return {kind:craft?'craft_production':'material_trade',
   stage:settled?(craft?'production_recorded':'transfer_settled'):'dispatch_unresolved',
   item_id:craft?CraftProductionIntent.parse(i).output.item_id:MaterialTradeIntent.parse(i).terms.item_id,
   count:craft?CraftProductionIntent.parse(i).output.count:MaterialTradeIntent.parse(i).terms.count,
   source:'integrity_checked_commitment_journal',historical:true,
   ...(craft&&settled?{craft_obligation:craftObligationInspection(row,i)}:{}),
   current_inventory_verified:false,earned_provenance_verified:false,
   craft_delivery_certified:false,completion_certified:false};
 }catch{return null;}
}
