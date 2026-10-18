import {describe,expect,test} from 'bun:test';
import {NativeTimeSchema,NativeTimeConflict,nativeTimeId,validateNativeTimeLease,summarizeNativeTime,ingestNativeTime} from './native-time.ts';
import {jevConfig} from '../jev.ts';
const boot='11111111-1111-4111-a111-111111111111',lease='22222222-2222-4222-a222-222222222222';
const receipt=()=>({format:'native-update-intervals-v1' as const,boot_id:boot,soul_id:1,character_guid:101,
  actor_generation:4,native_generation:9,start_ms:120000,end_ms:180000,online_ms:10000,eligible_ms:9000,
  productive_navigation_ms:1000,discarded_samples:2,actions:[{lease_id:lease,adapter:'quest' as const,target_id:12,
  expires_at_ms:200000,from_ms:130000,to_ms:132000,milliseconds:1000}]});
const binding=()=>({lease_id:lease,boot_id:boot,soul_id:1,character_guid:101,actor_generation:4,adapter:'quest',target_id:12,
  issued_ms:125000,expiry_ms:200000});
const cohort=Array.from({length:100},(_,i)=>i+1);
const castReceipt=()=>({...receipt(),format:'native-update-intervals-v2' as const,
  productive_navigation_ms:500,productive_casting_ms:500,actions:[
    {...receipt().actions[0],adapter:'gather' as const,kind:'navigation' as const,milliseconds:500},
    {...receipt().actions[0],adapter:'gather' as const,kind:'gather_cast' as const,milliseconds:500}]});
describe('native time evidence',()=>{
  test('versioned casting intervals preserve navigation separately and conserve total time',()=>{
    expect(NativeTimeSchema.safeParse(castReceipt()).success).toBe(true);
    const cast=castReceipt();
    for(const change of [{productive_casting_ms:501},{productive_casting_ms:9000},
      {actions:[cast.actions[1],cast.actions[1]]},
      {actions:[cast.actions[0],{...cast.actions[1],adapter:'quest'}]},
      {actions:[cast.actions[0],{...cast.actions[1],kind:'combat'}]}])
      expect(NativeTimeSchema.safeParse({...cast,...change}).success).toBe(false);
    expect(NativeTimeSchema.safeParse({...cast,format:'native-update-intervals-v1'}).success).toBe(false);
  });
  test('casting totals are measured separately, never labeled navigation or full coverage',()=>{
    const row={soul_id:1,buckets:1,online_ms:10000,eligible_ms:9000,productive_ms:1000,
      casting_ms:2000,first_ms:120000,last_ms:180000,discarded:0};
    const r=summarizeNativeTime([row],{cohort,fromMs:120000,toMs:180000});
    expect(r.observed_productive_casting_hours).toBe(2000/3600000);
    expect(r.observed_productive_navigation_hours).toBe(1000/3600000);
    expect(r.observed_productive_hours_lower_bound).toBe(3000/3600000);
    expect(r.covered_productive_sources).toContain('gather_cast');
    expect(r.productive_hours).toBeNull();expect(r.lifecycle_certified).toBe(false);
    expect(r.missing_witnesses).toContain('combat_quest_cast_and_other_adapter_productive_intervals');
    expect(summarizeNativeTime([{...row,casting_ms:8500}],{cohort,fromMs:120000,toMs:180000}).rejected_aggregates).toBe(1);
  });
  test('strict duration conservation and no empty-object ambiguity',()=>{
    expect(NativeTimeSchema.parse(receipt())).toEqual(receipt());
    expect(NativeTimeSchema.parse({...receipt(),productive_navigation_ms:0,actions:{}}).actions).toEqual([]);
    for(const change of [{start_ms:120001},{end_ms:190000},{eligible_ms:11000},{productive_navigation_ms:9001},
      {actions:[]},{actions:[receipt().actions[0],receipt().actions[0]]},{online_ms:60001},
      {actions:[{...receipt().actions[0],milliseconds:3000}]},{actions:[{...receipt().actions[0],from_ms:119999}]},
      {actions:[{...receipt().actions[0],expires_at_ms:132000}]}])
      expect(NativeTimeSchema.safeParse({...receipt(),...change}).success).toBe(false);
  });
  test('exact original lease, body, actor, boot, adapter and bounded interval',()=>{
    expect(()=>validateNativeTimeLease(receipt(),receipt().actions[0],binding())).not.toThrow();
    for(const change of [{lease_id:boot},{boot_id:lease},{soul_id:2},{character_guid:102},{actor_generation:5},
      {adapter:'duel'},{target_id:13},{issued_ms:131000},{issued_ms:'bad'},{expiry_ms:200001}])
      expect(()=>validateNativeTimeLease(receipt(),receipt().actions[0],{...binding(),...change})).toThrow(NativeTimeConflict);
  });
  test('retries and remaps cannot add overlapping minutes',()=>{
    expect(nativeTimeId(receipt())).toBe(nativeTimeId({...receipt(),native_generation:10,actor_generation:5,soul_id:2}));
    expect(nativeTimeId(receipt())).not.toBe(nativeTimeId({...receipt(),start_ms:180000}));
  });
  test('partial native denominator is not uptime, full productive hours or completion',()=>{
    const row={soul_id:1,buckets:1,online_ms:10000,eligible_ms:9000,productive_ms:1000,first_ms:120000,last_ms:180000,discarded:2};
    const r=summarizeNativeTime([row],{cohort,fromMs:120000,toMs:180000});
    expect(r.observed_productive_navigation_hours).toBe(1000/3600000);
    expect(r.observed_eligible_hours).toBe(9000/3600000);expect(r.observed_souls).toBe(1);
    expect(r.productive_hours).toBeNull();expect(r.lifecycle_certified).toBe(false);
    expect(r.missing_witnesses).toContain('combat_quest_cast_and_other_adapter_productive_intervals');
    expect(summarizeNativeTime([row,row,{...row,soul_id:101}],{cohort,fromMs:120000,toMs:180000}).rejected_aggregates).toBe(2);
    expect(summarizeNativeTime([],{cohort,fromMs:120000,toMs:180000}).status).toBe('coverage_gap');
  });
  test('ingestion has no model/event inbox, is idempotent and rejects conflicting payload',async()=>{
    let stored:any=null,inserts=0,commits=0,rollbacks=0;
    const connection={beginTransaction:async()=>{},commit:async()=>{commits++},rollback:async()=>{rollbacks++},release:()=>{},
      query:async(sql:string,args:any[])=>{
        if(sql.includes('FROM soul_playerbot'))return [[{soul_id:1}]];
        if(sql.includes('FROM soul_activity_execution_lease'))return [[binding()]];
        if(sql.includes('INSERT IGNORE')){inserts++;stored??=args[4];return [{}];}
        if(sql.includes('SELECT detail_json'))return [[{detail_json:stored}]];
        throw Error('unexpected_query');
      }};
    const db={getConnection:async()=>connection} as any,config={...jevConfig(),mode:'hybrid' as const,samplePercent:0,cohort};
    expect((await ingestNativeTime(db,receipt(),config,180001)).recorded).toBe(true);
    await ingestNativeTime(db,receipt(),config,180001);expect(commits).toBe(2);expect(inserts).toBe(2);
    await expect(ingestNativeTime(db,{...receipt(),native_generation:10},config,180001)).rejects.toThrow('replay_conflict');
    expect(rollbacks).toBe(1);
    for(const r of [{...receipt(),soul_id:101},receipt()]){
      await expect(ingestNativeTime(db,r,config,180001+17*60000)).rejects.toThrow('cohort_or_window');
    }
    await expect(ingestNativeTime(db,receipt(),config,179999)).rejects.toThrow('cohort_or_window');
  });
});
