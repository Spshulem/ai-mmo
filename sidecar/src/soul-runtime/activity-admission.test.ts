import {expect,test} from 'bun:test';
import {AuthorityRequestSchema,type AuthorityRequest} from './authority.ts';
import {activityAdmission,activityFingerprint} from './activity-admission.ts';

const request:AuthorityRequest={decision_id:'00000000-0000-4000-8000-000000000001',
  character_guid:7,player_guid:7,channel:'activity',message:'Consider earned surplus',
  snapshot:'session:1|stack:77|count:3',context:'Current objective unknown',
  options:[{action:'list_auction',description:'Attempt this exact listing'}],
  economic_observation:{source:'native_loot_and_inventory',item_id:2589,stack_count:3,
    retained_count:40,wallet_copper:2000,bag_slots:16,occupied_slots:1,free_slots:15,buyer_demand:'unknown'}};

test('bag pressure is evidence, not an instruction or capability',()=>{
  expect(AuthorityRequestSchema.safeParse(request).success).toBe(true);
  const facts=request.economic_observation!;
  for(const invalid of [{free_slots:16},{occupied_slots:-1},{buyer_demand:'guaranteed'},{bag_slots:10000}])
    expect(AuthorityRequestSchema.safeParse({...request,economic_observation:{...facts,...invalid}}).success).toBe(false);
  expect(AuthorityRequestSchema.safeParse({...request,channel:'whisper',options:[]}).success).toBe(false);
});
test('unchanged events coalesce despite new IDs or wording, never return an approval',()=>{
  const same={...request,decision_id:crypto.randomUUID(),message:'Consider this again'};
  expect(activityFingerprint(same)).toBe(activityFingerprint(request));
  expect(activityAdmission(same,[{request_json:request,age_seconds:60}])).toBe('activity_already_considered');
  expect(activityAdmission(same,[{request_json:JSON.stringify(request),age_seconds:899}])).toBe('activity_already_considered');
  expect(activityAdmission(same,[{request_json:request,age_seconds:900}])).toBeNull();
});
test('material facts reopen consideration after minimum cooldown, not automatic execution',()=>{
  const changed={...request,economic_observation:{...request.economic_observation!,occupied_slots:16,free_slots:0}};
  expect(activityAdmission(changed,[{request_json:request,age_seconds:59}])).toBe('activity_cooldown');
  expect(activityAdmission(changed,[{request_json:request,age_seconds:60}])).toBeNull();
  expect(activityAdmission({...request,context:'Current objective: gather linen for tailoring'},[{request_json:request,age_seconds:60}])).toBeNull();
});
test('human messages bypass background coalescing; corrupt evidence fails closed',()=>{
  expect(activityAdmission({...request,channel:'whisper'},[{request_json:request,age_seconds:0}])).toBeNull();
  expect(activityAdmission(request,[{request_json:'broken',age_seconds:100}])).toBe('activity_history_unavailable');
  expect(activityAdmission(request,[{request_json:request,age_seconds:-1}])).toBe('activity_clock_unavailable');
});
