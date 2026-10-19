import {describe,expect,test} from 'bun:test';
import {NativeTimeSchema,ingestNativeTime,summarizeNativeTime} from './native-time.ts';
import {validateNativeFollowTime} from './native-follow-time.ts';
import {digest} from './authority.ts';
import {jevConfig} from '../jev.ts';
const boot='11111111-1111-4111-a111-111111111111',id='22222222-2222-4222-a222-222222222222';
const snapshot=`${boot}:101:9:202:10:0:0:1:1:18446744073709551614:202:do follow`;
const action=()=>({kind:'follow_navigation' as const,adapter:'coordination' as const,decision_id:id,snapshot,target_id:202,
  peer_native_generation:10,observed_at_ms:125000,dispatched_at_ms:128000,expires_at_ms:170000,
  from_ms:130000,to_ms:132000,milliseconds:1000});
const receipt=()=>({format:'native-update-intervals-v5' as const,boot_id:boot,soul_id:1,character_guid:101,
  actor_generation:4,native_generation:9,start_ms:120000,end_ms:180000,online_ms:10000,eligible_ms:9000,
  productive_navigation_ms:1000,productive_casting_ms:0,productive_duel_casting_ms:0,productive_quest_casting_ms:0,
  productive_melee_ms:0,productive_duel_melee_ms:0,productive_follow_navigation_ms:1000,discarded_samples:0,actions:[action()]});
const request={decision_id:id,character_guid:101,player_guid:202,channel:'party',snapshot:'callout|'+snapshot,options:[{action:'coordinate'}]};
const row=()=>({decision_id:id,soul_id:1,character_guid:101,player_guid:202,created_ms:126000,deadline_ms:170000,
  state:'observed',request_json:request,request_hash:digest(request),snapshot_hash:digest(request.snapshot),
  result_json:{choice:'accept',action:'coordinate',dispatch_outcome:'issued'}});
const body=()=>({boot_id:boot,started_ms:120000,generation:4,native_generation:9,online:1,observed_ms:170000,now_ms:180001});
const cohort=Array.from({length:100},(_,i)=>i+1);
describe('consented native follow time',()=>{
  test('v5 uses original authority, never an invented activity lease; navigation totals do not double count',()=>{
    const r=receipt();expect(NativeTimeSchema.safeParse(r).success).toBe(true);
    expect(()=>validateNativeFollowTime(r,action(),row())).not.toThrow();
    for(const change of [{productive_follow_navigation_ms:0},{productive_navigation_ms:0},{productive_casting_ms:1000},
      {productive_follow_navigation_ms:10000},{eligible_ms:999},{format:'native-update-intervals-v4'},
      {actions:[{...action(),lease_id:id}]},{actions:[action(),action()]}])
      expect(NativeTimeSchema.safeParse({...r,...change}).success).toBe(false);
    const aggregate={soul_id:1,buckets:1,online_ms:10000,eligible_ms:9000,productive_ms:1000,follow_ms:1000,
      casting_ms:0,first_ms:120000,last_ms:180000,discarded:0};
    const summary=summarizeNativeTime([aggregate],{fromMs:120000,toMs:180000,cohort});
    expect(summary.observed_productive_follow_navigation_hours).toBe(1000/3600000);
    expect(summary.observed_productive_hours_lower_bound).toBe(1000/3600000);
    expect(summary.lifecycle_certified).toBe(false);expect(summary.productive_hours).toBeNull();
    for(const change of [{follow_ms:1001},{follow_ms:-1},{follow_ms:NaN}])
      expect(summarizeNativeTime([{...aggregate,...change}],{fromMs:120000,toMs:180000,cohort}).rejected_aggregates).toBe(1);
  });
  test('requires original accepted decision, dispatch, hash, scope and unextended deadline',()=>{
    for(const change of [{state:'claimed'},{state:'ready'},{decision_id:crypto.randomUUID()},{soul_id:2},
      {character_guid:102},{player_guid:203},{created_ms:129000},{deadline_ms:170001},{request_hash:'bad'},
      {snapshot_hash:'bad'},{result_json:{choice:'decline',action:'coordinate',dispatch_outcome:'issued'}},
      {result_json:{choice:'accept',action:'coordinate',dispatch_outcome:'unknown'}},
      {result_json:{choice:'accept',action:'follow',dispatch_outcome:'issued'}}])
      expect(()=>validateNativeFollowTime(receipt(),action(),{...row(),...change})).toThrow();
    for(const change of [{target_id:203},{peer_native_generation:11},{observed_at_ms:126001},
      {dispatched_at_ms:130001},{expires_at_ms:170001},{snapshot:snapshot.replace(':9:',':8:')},
      {snapshot:snapshot.replace(':do follow',':do attack my target')},{to_ms:185000}])
      expect(()=>validateNativeFollowTime(receipt(),{...action(),...change},row())).toThrow();
    for(const change of [{boot_id:crypto.randomUUID()},{native_generation:10},{character_guid:102}])
      expect(()=>validateNativeFollowTime({...receipt(),...change},action(),row())).toThrow();
  });
  test('ingestion checks current body and separate authority before durable idempotent telemetry only',async()=>{
    let authority:any[]= [row()],current:any=body(),stored:any=null,inserts=0;
    const conn={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},query:async(sql:string,args:any[])=>{
      if(sql.includes('FROM soul_playerbot'))return [[{soul_id:1}]];
      if(sql.includes('FROM soul_authority_decision'))return [authority];
      if(sql.includes('INSERT IGNORE')){inserts++;stored??=args[4];return [{}];}
      if(sql.includes('SELECT detail_json'))return [[{detail_json:stored}]];
      throw Error('unexpected query: no synthetic lease or gameplay inbox allowed');
    }};
    const db={getConnection:async()=>conn} as any,config={...jevConfig(),mode:'hybrid' as const,samplePercent:0,cohort};
    const ingest=(r=receipt())=>ingestNativeTime(db,r,config,180001,async()=>current);
    await ingest();await ingest();expect(inserts).toBe(2);
    await expect(ingest({...receipt(),productive_navigation_ms:999,productive_follow_navigation_ms:999,
      actions:[{...action(),milliseconds:999}]})).rejects.toThrow('replay_conflict');
    const before=inserts;
    for(const value of [null,{...body(),generation:5},{...body(),native_generation:10},{...body(),boot_id:id},
      {...body(),started_ms:130001}]){current=value;await expect(ingest()).rejects.toThrow('follow_authority');}
    current=body();authority=[];await expect(ingest()).rejects.toThrow('follow_authority');
    authority=[row(),row()];await expect(ingest()).rejects.toThrow('follow_authority');
    expect(inserts).toBe(before);
  });
});
