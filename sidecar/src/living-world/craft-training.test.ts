import {expect,test} from 'bun:test';
import {CraftTrainingIntent,validateCraftTraining} from './craft-training.ts';
const uuid='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const intent={operation_id:uuid,commitment_id:uuid,boot_id:uuid,expected_version:2,soul_id:7,
  character_guid:70,generation:1,trainer_guid:100,spell_id:2330,skill_id:171,issued_ms:10000,expires_ms:20000,
  quoted_cost:100,max_cost:120,reserve_gold:50};
const receipt={format:'native-craft-training-v1',operation_id:uuid,commitment_id:uuid,boot_id:uuid,
  expected_version:2,soul_id:7,character_guid:70,generation:1,trainer_guid:100,spell_id:2330,skill_id:171,
  observed_ms:11000,attempted:true,known_before:false,learned:true,quoted_cost:100,money_before:200,money_after:100};
test('native learning with exact quoted payment is evidence, not standalone certification',()=>{
  expect(validateCraftTraining(intent,receipt,11000)).toEqual({acknowledged:true,spell_id:2330,spent_copper:100,completion_certified:false});
  expect(validateCraftTraining({...intent,quoted_cost:0},{...receipt,quoted_cost:0,money_after:200},11000)).toMatchObject({acknowledged:true,spent_copper:0});
});
test('all operation, participant, trainer, recipe and session identities are bound',()=>{
  expect(validateCraftTraining(intent,{...receipt,skill_id:164},11000)).toMatchObject({acknowledged:false,reason:'identity_changed'});
  for(const key of ['operation_id','commitment_id','boot_id'] as const)
    expect(validateCraftTraining(intent,{...receipt,[key]:other},11000)).toMatchObject({acknowledged:false,reason:'identity_changed'});
  for(const key of ['expected_version','soul_id','character_guid','generation','trainer_guid','spell_id'] as const)
    expect(validateCraftTraining(intent,{...receipt,[key]:receipt[key]+1},11000)).toMatchObject({acknowledged:false,reason:'identity_changed'});
});
test('unattempted, preknown, unlearned and contradictory payment cannot settle',()=>{
  for(const change of [{attempted:false},{known_before:true},{learned:false},
    {money_after:101},{money_after:0},{money_before:50},{quoted_cost:99},{money_after:201}])
    expect(validateCraftTraining(intent,{...receipt,...change},11000).acknowledged).toBe(false);
});
test('expired, future, reordered and malformed evidence stays unacknowledged',()=>{
  for(const now of [9999,20000,NaN,-1])expect(validateCraftTraining(intent,receipt,now).acknowledged).toBe(false);
  for(const observed_ms of [9999,11001])expect(validateCraftTraining(intent,{...receipt,observed_ms},11000).acknowledged).toBe(false);
  expect(validateCraftTraining(intent,receipt,16001).acknowledged).toBe(false);
  for(const change of [{money_after:-1},{money_before:2147483648},{money_before:1.5},{unknown:'grant'},
    {format:'other'},{attempted:1}])expect(validateCraftTraining(intent,{...receipt,...change},11000).acknowledged).toBe(false);
  for(const change of [{max_cost:99},{expires_ms:50000},{expires_ms:10000}])
    expect(CraftTrainingIntent.safeParse({...intent,...change}).success).toBe(false);
});
