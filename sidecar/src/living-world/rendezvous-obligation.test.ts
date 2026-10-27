import {expect,test} from 'bun:test';
import {payloadHash} from './actions.ts';
import {validateRendezvousObligation,type RendezvousObligationEvidence} from './rendezvous-obligation.ts';
import type {RendezvousScope} from './rendezvous.ts';
const uuid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function fixture(){
  const identity={operation_id:uuid(1),commitment_id:uuid(2),boot_id:uuid(3),soul_id:1,character_guid:10,
    generation:1,expected_version:1,spell_id:2331,skill_id:171};
  const intent={...identity,issued_ms:1000,expires_ms:20000,demand_id:uuid(4),demand_version:1,
    inputs:[{item_id:765,count:5,reserve:5}],output:{item_id:2455,count:1}};
  const receipt={...identity,format:'native-craft-production-v1',observed_ms:1500,attempted:true,cast_succeeded:true,
    inputs:[{item_id:765,before:42,after:37}],output:{item_id:2455,before:0,after:1},skill_before:25,skill_after:25};
  const scope:RendezvousScope={commitment_id:uuid(5),boot_id:uuid(6),supplier:{soul_id:1,character_guid:10,generation:5},
    recipient:{soul_id:2,character_guid:20,generation:8},terms:{kind:'rendezvous',supplier_soul_id:1,recipient_soul_id:2,
      craft_operation_id:uuid(1),demand_id:uuid(4),item_id:2455,count:1,
      meeting:{spawn_id:30,map_id:0,phase_mask:1,x:0,y:0,z:0}}};
  const d={kind:'craft_production_dispatch',intent},s={kind:'craft_production_settlement',receipt},
    n={kind:'craft_production_result',event_id:uuid(1),receipt};
  const e:RendezvousObligationEvidence={
    demand:{demand_id:uuid(4),soul_id:2,item_id:2455,remaining:1,boot_id:scope.boot_id,character_guid:20,generation:8,observed_ms:100000,expires_ms:120000},
    reservation:{operation_id:uuid(1),commitment_id:uuid(2),intent_hash:payloadHash(intent),demand_id:uuid(4),demand_version:1,
      item_id:2455,output_count:1,state:'produced',delivery_operation_id:null,delivered_ms:null},
    dispatch:{operation_id:uuid(1),commitment_id:uuid(2),resulting_state:'indeterminate',resulting_version:2,payload_json:d,payload_hash:payloadHash(d)},
    settlement:{commitment_id:uuid(2),resulting_state:'fulfilled',resulting_version:3,at_ms:1600,payload_json:s,payload_hash:payloadHash(s)},
    native:{event_id:uuid(1),actor_soul_id:1,occurred_at_ms:1500,payload_json:n,payload_hash:payloadHash(n)},
    commitment:{commitment_id:uuid(2),state:'fulfilled',version:3}};
  return {e,scope};
}
test('historical verified production survives restart without claiming current stock or delivery',()=>{
  const {e,scope}=fixture();
  expect(validateRendezvousObligation(e,scope,100000)).toEqual({meeting_obligation_verified:true,current_stock_verified:false,delivery_verified:false});
});
test('bound, delivered, corrupted or incomplete production cannot justify another meeting',()=>{
  const patches:[keyof RendezvousObligationEvidence,Record<string,unknown>][]=[
    ['reservation',{state:'reserved'}],['reservation',{delivery_operation_id:uuid(90)}],['reservation',{delivered_ms:1500}],
    ['reservation',{intent_hash:'bad'}],['reservation',{output_count:2}],['reservation',{demand_version:2}],
    ['dispatch',{payload_hash:'bad'}],['dispatch',{operation_id:uuid(90)}],['dispatch',{resulting_version:3}],
    ['settlement',{resulting_state:'indeterminate'}],['settlement',{at_ms:21000}],
    ['native',{actor_soul_id:2}],['native',{occurred_at_ms:1600}],['native',{event_id:uuid(90)}],
    ['commitment',{state:'indeterminate'}],['commitment',{version:4}],
  ];
  for(const [key,patch] of patches){const {e,scope}=fixture();Object.assign(e[key],patch);
    expect(()=>validateRendezvousObligation(e,scope,100000)).toThrow();}
});
test('demand must belong to this buyer and still be fresh, unsatisfied and current',()=>{
  for(const patch of [{soul_id:3},{character_guid:21},{generation:7},{boot_id:uuid(3)},{remaining:0},
    {remaining:NaN},{item_id:999},{observed_ms:70000},{observed_ms:100001},{expires_ms:100000}]){
    const {e,scope}=fixture();Object.assign(e.demand,patch);
    expect(()=>validateRendezvousObligation(e,scope,100000)).toThrow('demand changed');
  }
  const {e,scope}=fixture();scope.supplier.character_guid=11;
  expect(()=>validateRendezvousObligation(e,scope,100000)).toThrow('production unconfirmed');
});
