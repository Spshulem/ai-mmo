import {expect,test} from 'bun:test';
import {PvpIdleSchema,reconcilePvpIdle,type PvpIdleOutcome} from './pvp-reconciliation.ts';
import {WARSONG_PILOT_SNAPSHOT} from './pvp-witness.ts';

type PvpIdleInput=Parameters<typeof reconcilePvpIdle>[1];
const q:PvpIdleInput={character_guid:101,boot_id:crypto.randomUUID(),observed_ms:300000,
  snapshot:'1:101:0:15:0:0:1:0:0',source:'native_warsong_idle' as const};
test('native recovery accepts changed level and non-BG instance without relaxing queue admission',()=>{
  for(const level of [1,9,10,15,19,20,55,80])for(const team of [0,1])
    expect(PvpIdleSchema.safeParse({...q,snapshot:`1:101:${team}:${level}:0:0:1:0:0`}).success).toBe(true);
  for(const snapshot of ['1:101:0:20:0:0:1:0:0','1:101:0:15:33:17:1:2:44']) {
    expect(PvpIdleSchema.safeParse({...q,snapshot}).success).toBe(true);
    expect(WARSONG_PILOT_SNAPSHOT.test(snapshot)).toBe(false);
  }
  for(const level of [0,81,4294967296])
    expect(PvpIdleSchema.safeParse({...q,snapshot:`1:101:0:${level}:0:0:1:0:0`}).success).toBe(false);
  for(const map of [30,489,529,566,607,628,559,562,572,617,618])
    expect(PvpIdleSchema.safeParse({...q,snapshot:`1:101:0:15:${map}:17:1:0:0`}).success).toBe(false);
  for(const snapshot of ['1:102:0:15:0:0:1:0:0','1:101:2:15:0:0:1:0:0',
    '0:101:0:15:0:0:1:0:0','9007199254740992:101:0:15:0:0:1:0:0',
    '1:101:0:15:0:4294967296:1:0:0','1:101:0:15:0:0:1:0:0:1'])
    expect(PvpIdleSchema.safeParse({...q,snapshot}).success).toBe(false);
});
const attempt=()=>({decision_id:crypto.randomUUID(),created_ms:100000,deadline_ms:200000,entered_ms:250000,
  result_json:{pvp_phase:'entered',pvp_instance:17,pvp_observed_at:'2026-10-06 00:00:00.123',dispatch_outcome:'issued'}});
async function run(rows:ReturnType<typeof attempt>[],verify=async()=>true,proof=q){
  const outcomes:PvpIdleOutcome[]=[],writes:string[]=[];let checks=0;
  const conn={execute:async(sql:string)=>{
    if(sql.includes('FROM soul_native_runtime'))return [[{boot_id:q.boot_id,started_ms:1000,now_ms:300000}],[]];
    if(sql.includes('FROM soul_playerbot'))return [[{soul_id:7}],[]];
    if(sql.includes('FROM soul_authority_decision'))return [rows,[]];
    writes.push(sql);return [{affectedRows:1},[]];
  }} as never;
  const result=await reconcilePvpIdle(conn,proof,async(_,__,outcome)=>{outcomes.push(outcome);},async(_,instance,actor,entry)=>{
    checks++;expect([instance,actor,entry]).toEqual([17,101,'2026-10-06 00:00:00.123']);return verify();
  });
  return {result,outcomes,writes,checks};
}
test('lost Lua state recovers only one previously entered native match receipt',async()=>{
  const r=await run([attempt()]);
  expect(r.result).toMatchObject({match_receipts_recovered:1,completion_certified:false,fresh_choice_required:true});
  expect(r.outcomes).toEqual([{phase:'completed',source:'native_pvpstats',instanceId:17}]);
  expect(r.writes[0]).toContain("'$.pvp_phase','completed'");
});
test('absence, malformed entry and ambiguous attempts never manufacture match completion',async()=>{
  expect((await run([attempt()],async()=>false)).outcomes[0]?.phase).toBe('ended_unverified');
  for(const change of [{pvp_phase:'queued'}, {pvp_instance:0}, {pvp_instance:4294967296},
    {pvp_observed_at:'not a date'}, {dispatch_outcome:'rejected'}]){
    const row=attempt();Object.assign(row.result_json,change);
    const r=await run([row]);expect(r.checks).toBe(0);expect(r.outcomes[0]?.phase).toBe('ended_unverified');
  }
  const ambiguous=await run([attempt(),attempt()]);
  expect(ambiguous.checks).toBe(0);expect(ambiguous.outcomes.every(o=>o.phase==='ended_unverified')).toBe(true);
  for(const entered of [99999,300001]){
    const row=attempt();row.entered_ms=entered;
    expect((await run([row])).checks).toBe(0);
  }
});
test('changed recovery-only snapshot retires an old unknown attempt without completion or new authority',async()=>{
  const row=attempt();row.result_json.pvp_phase='queued';
  const proof=PvpIdleSchema.parse({...q,snapshot:'2:101:0:25:33:17:1:2:44'});
  const r=await run([row],async()=>{throw new Error('no prior entry to verify');},proof);
  expect(r.result).toEqual({reconciled:1,match_receipts_recovered:0,completion_certified:false,fresh_choice_required:true});
  expect(r.outcomes).toEqual([{phase:'ended_unverified',source:'native_warsong_idle',instanceId:null}]);
  expect(r.writes).toHaveLength(1);expect(r.checks).toBe(0);
});
test('freshness, in-flight fencing and unavailable verification preserve original authority boundary',async()=>{
  const inflight=attempt();inflight.deadline_ms=299999;
  expect((await run([inflight])).result).toEqual({error:'pvp_attempt_in_flight'});
  const stale=await run([attempt()],async()=>true,{...q,boot_id:crypto.randomUUID()});
  expect(stale.result).toEqual({error:'pvp_idle_evidence_stale'});expect(stale.writes).toEqual([]);
  await expect(run([attempt()],async()=>{throw new Error('native database unavailable');})).rejects.toThrow('native database unavailable');
});
