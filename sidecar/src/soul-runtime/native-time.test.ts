import {describe,expect,test} from 'bun:test';
import {NativeTimeSchema,NativeTimeConflict,nativeTimeId,validateNativeTimeLease,validateNativeDuelTime,summarizeNativeTime,ingestNativeTime} from './native-time.ts';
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
const peerLease='33333333-3333-4333-a333-333333333333',pairId='44444444-4444-4444-a444-444444444444';
const duelReceipt=()=>({...receipt(),format:'native-update-intervals-v3' as const,productive_navigation_ms:0,
  productive_casting_ms:1000,productive_duel_casting_ms:1000,actions:[{...receipt().actions[0],
    adapter:'duel' as const,kind:'duel_cast' as const,target_id:102,pair_id:pairId,peer_lease_id:peerLease,peer_native_generation:10}]});
const duelRows=()=>{
  const b={pairId,leaseId:lease,peerLeaseId:peerLease,bootId:boot,soulId:1,peerSoulId:2,activityId:'a',activityVersion:1,
    characterGuid:101,peerCharacterGuid:102,actorGeneration:4,peerActorGeneration:5,nativeGeneration:9,peerNativeGeneration:10,
    mapId:0,actorPhaseMask:1,peerPhaseMask:1,issuedAtMs:125000,dispatchAuthorizedAtMs:0,expiresAtMs:200000};
  const p={...b,leaseId:peerLease,peerLeaseId:lease,soulId:2,peerSoulId:1,activityId:'b',characterGuid:102,peerCharacterGuid:101,
    actorGeneration:5,peerActorGeneration:4,nativeGeneration:10,peerNativeGeneration:9};
  const pair={pair_id:pairId,bindings:[b,p]};
  return [b,p].map(v=>({lease_id:v.leaseId,boot_id:boot,soul_id:v.soulId,character_guid:v.characterGuid,
    actor_generation:v.actorGeneration,adapter:'duel',target_id:v.peerCharacterGuid,issued_ms:125000,expiry_ms:200000,
    state:'acknowledged',consent_state:'committed',decision_soul_id:v.soulId,activity_id:v.activityId,activity_version:1,
    claim_detail:{pair_json:JSON.stringify(pair)},dispatch_detail:{pair_id:pairId},authorized_ms:128000}));
};
describe('native time evidence',()=>{
  test('v4 quest cast and hit-bounded melee preserve precise target GUIDs and separate totals',()=>{
    const r={...receipt(),format:'native-update-intervals-v4',productive_navigation_ms:0,productive_casting_ms:500,
      productive_duel_casting_ms:0,productive_quest_casting_ms:500,productive_melee_ms:1000,productive_duel_melee_ms:0,
      actions:[{...receipt().actions[0],kind:'quest_cast',milliseconds:500,execution_target_guid:'17379390962022744065'},
        {...receipt().actions[0],kind:'quest_melee',milliseconds:1000,execution_target_guid:'17379390962022744065'}]};
    expect(NativeTimeSchema.safeParse(r).success).toBe(true);
    for(const change of [{productive_casting_ms:1500},{productive_quest_casting_ms:0},{productive_melee_ms:0},
      {productive_duel_melee_ms:1000},{eligible_ms:1499},{format:'native-update-intervals-v3'},
      {actions:[{...r.actions[0],execution_target_guid:17379390962022744065},r.actions[1]]},
      {actions:[{...r.actions[0],execution_target_guid:'18446744073709551616'},r.actions[1]]},
      {actions:[{...r.actions[0],execution_target_guid:'not-a-guid'},r.actions[1]]},
      {actions:[{...r.actions[0],execution_target_guid:'0'},r.actions[1]]}])
      expect(NativeTimeSchema.safeParse({...r,...change}).success).toBe(false);
    const differentTargets={...r,productive_melee_ms:2000,actions:[...r.actions,
      {...r.actions[1],execution_target_guid:'17379390962022744066'}]};
    expect(NativeTimeSchema.safeParse(differentTargets).success).toBe(true);
    expect(NativeTimeSchema.safeParse({...differentTargets,actions:[...r.actions,r.actions[1]]}).success).toBe(false);
    const row={soul_id:1,buckets:1,online_ms:10000,eligible_ms:9000,productive_ms:0,casting_ms:500,
      quest_casting_ms:500,melee_ms:1000,duel_melee_ms:0,first_ms:120000,last_ms:180000,discarded:0};
    const summary=summarizeNativeTime([row],{cohort,fromMs:120000,toMs:180000});
    expect(summary.observed_productive_quest_casting_hours).toBe(500/3600000);
    expect(summary.observed_productive_melee_hours).toBe(1000/3600000);
    expect(summary.observed_productive_hours_lower_bound).toBe(1500/3600000);
    expect(summary.productive_hours).toBeNull();expect(summary.lifecycle_certified).toBe(false);
    for(const change of [{duel_melee_ms:1001},{quest_casting_ms:501},{melee_ms:8501},{melee_ms:-1}])
      expect(summarizeNativeTime([{...row,...change}],{cohort,fromMs:120000,toMs:180000}).rejected_aggregates).toBe(1);
  });
  test('v4 duel melee ingests only with BOTH exact original consents',async()=>{
    const base=duelReceipt(),r={...base,format:'native-update-intervals-v4',productive_casting_ms:0,
      productive_duel_casting_ms:0,productive_quest_casting_ms:0,productive_melee_ms:1000,productive_duel_melee_ms:1000,
      actions:[{...base.actions[0],kind:'duel_melee',execution_target_guid:'102'}]};
    expect(NativeTimeSchema.safeParse(r).success).toBe(true);
    let pair=duelRows(),inserts=0,stored:any=null;
    const conn={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},query:async(sql:string,args:any[])=>{
      if(sql.includes('FROM soul_playerbot'))return [[{soul_id:1}]];
      if(sql.includes('JOIN soul_life_decision'))return [pair];
      if(sql.includes('FROM soul_activity_execution_lease'))return [[duelRows()[0]]];
      if(sql.includes('INSERT IGNORE')){inserts++;stored??=args[4];return [{}];}
      if(sql.includes('SELECT detail_json'))return [[{detail_json:stored}]];
      throw Error('unexpected_query');
    }};
    const db={getConnection:async()=>conn} as any,config={...jevConfig(),mode:'hybrid' as const,samplePercent:0,cohort};
    await ingestNativeTime(db,r,config,180001);expect(inserts).toBe(1);
    await expect(ingestNativeTime(db,{...r,actions:[{...r.actions[0],execution_target_guid:'103'}]},config,180001))
      .rejects.toThrow('duel_owner');
    pair=pair.slice(0,1);await expect(ingestNativeTime(db,r,config,180001)).rejects.toThrow('duel_pair');
    expect(inserts).toBe(1);
  });
  test('v3 duel casting is separate, conserves time and cannot masquerade as old coverage',()=>{
    const r=duelReceipt();expect(NativeTimeSchema.safeParse(r).success).toBe(true);
    for(const change of [{productive_duel_casting_ms:0},{productive_casting_ms:999},{format:'native-update-intervals-v2'},
      {actions:[{...r.actions[0],kind:'navigation'}]},{actions:[{...r.actions[0],peer_lease_id:lease}]},
      {actions:[{...r.actions[0],peer_native_generation:0}]},{actions:[{...r.actions[0],adapter:'quest'}]}])
      expect(NativeTimeSchema.safeParse({...r,...change}).success).toBe(false);
    const summary=summarizeNativeTime([{soul_id:1,buckets:1,online_ms:3000,eligible_ms:2000,productive_ms:0,
      casting_ms:1000,duel_casting_ms:1000,first_ms:120000,last_ms:180000,discarded:0}],{cohort,fromMs:120000,toMs:180000});
    expect(summary.observed_productive_duel_casting_hours).toBe(1000/3600000);
    expect(summary.observed_productive_hours_lower_bound).toBe(1000/3600000);
    expect(summary.productive_hours).toBeNull();expect(summary.lifecycle_certified).toBe(false);
  });
  test('duel timing requires both original committed consents and dispatch markers',()=>{
    const r=duelReceipt();expect(()=>validateNativeDuelTime(r,r.actions[0]!,duelRows())).not.toThrow();
    for(const index of [0,1])for(const change of [{lease_id:crypto.randomUUID()},{consent_state:'thinking'},
      {decision_soul_id:99},{boot_id:crypto.randomUUID()},{actor_generation:99},{target_id:99},
      {authorized_ms:130001},{authorized_ms:124999},{dispatch_detail:{pair_id:crypto.randomUUID()}},
      {activity_id:'other'},{activity_version:2},{state:'issued'}, {expiry_ms:200001}]){
      const rows=duelRows();Object.assign(rows[index]!,change);
      expect(()=>validateNativeDuelTime(r,r.actions[0]!,rows)).toThrow(NativeTimeConflict);
    }
    for(const rows of [[],duelRows().slice(0,1),[...duelRows(),duelRows()[0]!]])
      expect(()=>validateNativeDuelTime(r,r.actions[0]!,rows)).toThrow(NativeTimeConflict);
    expect(()=>validateNativeDuelTime({...r,native_generation:10},r.actions[0]!,duelRows())).toThrow(NativeTimeConflict);
    expect(()=>validateNativeDuelTime(r,{...r.actions[0]!,peer_native_generation:11},duelRows())).toThrow(NativeTimeConflict);
  });
  test('actual ingest path checks bilateral evidence before inserting duel timing',async()=>{
    const r=duelReceipt();let pair=duelRows(),inserts=0,stored:any=null;
    const conn={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},query:async(sql:string,args:any[])=>{
      if(sql.includes('FROM soul_playerbot'))return [[{soul_id:1}]];
      if(sql.includes('JOIN soul_life_decision'))return [pair];
      if(sql.includes('FROM soul_activity_execution_lease'))return [[duelRows()[0]]];
      if(sql.includes('INSERT IGNORE')){inserts++;stored??=args[4];return [{}];}
      if(sql.includes('SELECT detail_json'))return [[{detail_json:stored}]];
      throw Error('unexpected_query');
    }};
    const db={getConnection:async()=>conn} as any,config={...jevConfig(),mode:'hybrid' as const,samplePercent:0,cohort};
    await ingestNativeTime(db,r,config,180001);expect(inserts).toBe(1);
    pair=pair.slice(0,1);await expect(ingestNativeTime(db,r,config,180001)).rejects.toThrow('duel_pair');
    expect(inserts).toBe(1);
  });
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
    expect(r.missing_witnesses).toContain('other_adapter_productive_intervals');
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
    expect(r.missing_witnesses).toContain('other_adapter_productive_intervals');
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
  test('sustained 24h certification requires all 100 cohort souls across a full 24h bucket span with zero rejections',()=>{
    const fromMs=0,toMs=86400000;
    const rows=cohort.map(id=>({soul_id:id,buckets:1440,online_ms:86400000,eligible_ms:80000000,productive_ms:3600000,
      casting_ms:1800000,melee_ms:1800000,first_ms:0,last_ms:86400000,discarded:0}));
    const full=summarizeNativeTime(rows,{cohort,fromMs,toMs});
    expect(full.status).toBe('sustained_native_time_observed');
    expect(full.lifecycle_certified).toBe(true);
    expect(full.productive_hours).toBe(200);
    expect(full.missing_witnesses).toEqual([]);
    expect(full.souls_with_sustained_coverage).toBe(100);
    expect(summarizeNativeTime(rows.slice(0,99),{cohort,fromMs,toMs}).lifecycle_certified).toBe(false);
    // One soul's gap stays visible however complete the other 99 are.
    for(const gap of [{buckets:440,online_ms:26400000,eligible_ms:20000000,first_ms:60000000},{buckets:1429,online_ms:85740000},
      {first_ms:180001},{last_ms:toMs-180001}]){
      const partial=summarizeNativeTime(rows.map((r,i)=>i===42?{...r,...gap}:r),{cohort,fromMs,toMs});
      expect(partial.rejected_aggregates).toBe(0);
      expect(partial.souls_with_sustained_coverage).toBe(99);
      expect(partial.lifecycle_certified).toBe(false);expect(partial.productive_hours).toBeNull();
      expect(partial.missing_witnesses).toContain('all_fixed100_time_coverage');
    }
    expect(summarizeNativeTime(rows.map(r=>({...r,buckets:60,online_ms:3600000,eligible_ms:3000000,productive_ms:600000,casting_ms:0,melee_ms:0,first_ms:82800000})),
      {cohort,fromMs,toMs}).lifecycle_certified).toBe(false);
  });
});
