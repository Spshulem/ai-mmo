import {expect,test} from 'bun:test';
import {ProposalSchema} from './commitments.ts';
import {validateRendezvousOffers,type RendezvousScope} from './rendezvous.ts';

const uuid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const now=100000;
const supplier={soul_id:7,character_guid:70,generation:2};
const recipient={soul_id:8,character_guid:80,generation:3};
const meeting={spawn_id:20,map_id:571,phase_mask:1,x:10,y:20,z:30};
const scope:RendezvousScope={commitment_id:uuid(1),boot_id:uuid(2),supplier,recipient,
  terms:{kind:'rendezvous',supplier_soul_id:7,recipient_soul_id:8,craft_operation_id:uuid(3),
    demand_id:uuid(4),item_id:41510,count:1,meeting}};
function offers(){return [supplier,recipient].map((actor,i)=>({kind:'rendezvous_offer',event_id:uuid(5+i),
  commitment_id:scope.commitment_id,boot_id:scope.boot_id,actor,peer:i===0?recipient:supplier,
  observed_ms:now,decision:'meet',terms:structuredClone(scope.terms),
  position:{map_id:571,phase_mask:1,x:0,y:0,z:0},eligible:true,attempted:false}));}

test('bilateral matching observations do not authorize a native command',()=>{
  const result=validateRendezvousOffers(offers().reverse(),scope,now);
  expect(result.supplier.actor).toEqual(supplier);
  expect(result.recipient.actor).toEqual(recipient);
  expect(result.command_authorized).toBe(false);
});
test('rendezvous proposal binds only the exact two obligation participants',()=>{
  const p={commitment_id:uuid(1),source_event_id:uuid(5),participants:[7,8],terms:scope.terms,deadline_ms:now+300000};
  expect(ProposalSchema.safeParse(p).success).toBe(true);
  for(const participants of [[7],[7,7],[7,9],[7,8,9]])
    expect(ProposalSchema.safeParse({...p,participants}).success).toBe(false);
});
test('duplicated, stale, future and changed observations cannot form agreement',()=>{
  const original=offers();
  for(const input of [[original[0],original[0]],original.slice(0,1),[...original,original[0]]])
    expect(()=>validateRendezvousOffers(input,scope,now)).toThrow();
  for(const change of [{event_id:uuid(5)},{observed_ms:now-5001},{observed_ms:now+1},
    {boot_id:uuid(90)},{commitment_id:uuid(91)},{actor:{...recipient,generation:4}},
    {peer:{...supplier,character_guid:71}},{eligible:false},{attempted:true},
    {terms:{...scope.terms,craft_operation_id:uuid(92)}},{terms:{...scope.terms,count:2}},
    {terms:{...scope.terms,meeting:{...meeting,spawn_id:21}}}]){
    const input=offers();Object.assign(input[1]!,change);
    expect(()=>validateRendezvousOffers(input,scope,now)).toThrow();
  }
});
test('map, phase and native maximum travel distance are enforced for both actors',()=>{
  for(const i of [0,1])for(const change of [{map_id:0},{phase_mask:2},{x:5011,y:20,z:30},{x:Infinity}]){
    const input=offers();Object.assign(input[i]!.position,change);
    expect(()=>validateRendezvousOffers(input,scope,now)).toThrow();
  }
  const input=offers();input[0]!.position={map_id:571,phase_mask:3,x:5010,y:20,z:30};
  expect(validateRendezvousOffers(input,scope,now).command_authorized).toBe(false);
});
test('trusted scope cannot alias two souls onto the same body or use an invalid clock',()=>{
  expect(()=>validateRendezvousOffers(offers(),{...scope,recipient:{...recipient,character_guid:70}},now)).toThrow();
  for(const clock of [NaN,Infinity,0,now+0.5])expect(()=>validateRendezvousOffers(offers(),scope,clock)).toThrow();
});
test('both actors seeing a multi-phase destination does not mean they can meet',()=>{
  const input=offers(),multiPhase={...scope,terms:{...scope.terms,meeting:{...meeting,phase_mask:3}}};
  for(const offer of input)offer.terms=structuredClone(multiPhase.terms);
  input[0]!.position.phase_mask=1;input[1]!.position.phase_mask=2;
  expect(()=>validateRendezvousOffers(input,multiPhase,now)).toThrow('cannot share a phase');
});
