import "../test-env.ts";
import {expect,test} from "bun:test";
import {lifeDigest} from "./continuous-life.ts";
import {ContinuousLifeStore} from "./continuous-life-store.ts";
import {APPRAISAL_RECOVERY_SQL,NATIVE_RECOVERY_SQL,inspectAppraisalRecovery,inspectRecoveryLifecycle,summarizeAppraisalRecovery,summarizeRecoveryLifecycle} from "./recovery-evidence.ts";

function fixture() {
  const boot=crypto.randomUUID(), event=crypto.randomUUID(), decision=crypto.randomUUID();
  const motivation={aspirations:[],concerns:[],preferences:[],uncertainties:[],summary:"A retained fictional motivation."};
  const result={decision_id:decision,disposition:"wait",motivation:{change:"retain",evidence:[event]},
    relationships:[],activity:null,speech:null,attention:{routine_event_kinds:[],review_after_ms:30000},
    rationale:"Reconsider the original observation after recovery.",evidence:[event]};
  const row:any={marker_id:crypto.randomUUID(),event_type:"life.appraisal.interrupted",source:"judgment",
    marker_soul_id:1,correlation_id:"31",interrupted_ms:2000,
    detail_json:{format:"appraisal-interruption-v1",inbox_id:31,event_id:event,soul_id:1,source_boot_id:boot,
      claim_hash:lifeDigest(crypto.randomUUID()),stage:"luna_inference",expected_state_version:2,
      expected_motivation_version:1,motivation_hash:lifeDigest(motivation)},
    inbox_id:31,soul_id:1,event_id:event,trigger_boot:boot,inbox_state:"considered",inbox_decision_id:decision,
    decision_id:decision,decision_inbox_id:31,decision_soul_id:1,trigger_event_id:event,
    expected_state_version:2,expected_motivation_version:1,decision_state:"committed",model:"gpt-5.6-luna",
    result_json:result,result_hash:lifeDigest(result),committed_ms:3000,retained_motivation:motivation,committed_count:1};
  return {row,window:{fromMs:1000,toMs:4000,bootId:boot,cohort:Array.from({length:100},(_,i)=>i+1)}};
}

test("an original failed inference joins one own Luna retry and retained motivation, not native recovery",()=>{
  const {row,window}=fixture(),v=summarizeAppraisalRecovery([row],window);
  expect(v.status).toBe("model_retry_context_observed");
  expect(v.model_failure_interruptions).toBe(1);expect(v.own_luna_context_preserving_retries).toBe(1);
  expect(v.rejected_witnesses).toBe(0);expect(v.evidence[0]?.decision_id).toBe(row.decision_id);
  expect(v.lifecycle_certified).toBe(false);expect(v.native_execution_certified).toBe(false);
  expect(JSON.stringify(v)).not.toContain("fictional motivation");
});
test("typed-provider interruption can recover through independent Luna, not a typed retry",()=>{
  const {row,window}=fixture();row.detail_json.stage="typed_judgment";
  expect(summarizeAppraisalRecovery([row],window).status).toBe("model_retry_context_observed");
  row.model="gpt-6-luna:decisions";
  expect(summarizeAppraisalRecovery([row],window).rejected_witnesses).toBe(1);
});
test("validation, commit, telemetry and generic appraisal failures are not model failures",()=>{
  for(const stage of ["validation","commit","telemetry","appraisal"]){
    const {row,window}=fixture();row.detail_json.stage=stage;
    const v=summarizeAppraisalRecovery([row],window);
    expect(v.appraisal_interruptions).toBe(1);expect(v.model_failure_interruptions).toBe(0);
    expect(v.own_luna_context_preserving_retries).toBe(0);
  }
});
test("unfinished and absent failures remain incomplete without inventing success",()=>{
  const {row,window}=fixture();row.decision_id=null;
  expect(summarizeAppraisalRecovery([row],window).own_luna_context_preserving_retries).toBe(0);
  expect(summarizeAppraisalRecovery([],window).status).toBe("recovery_evidence_incomplete");
});
test("initial motivation failures are not context-retention proof or malformed witnesses",()=>{
  const {row,window}=fixture();row.detail_json.expected_motivation_version=0;row.detail_json.motivation_hash=null;
  const v=summarizeAppraisalRecovery([row],window);
  expect(v.model_failure_interruptions).toBe(1);expect(v.rejected_witnesses).toBe(0);
  expect(v.own_luna_context_preserving_retries).toBe(0);
});
test("SQL integer strings are accepted but null, boolean and unsafe coercions are not",()=>{
  const fields=["interrupted_ms","inbox_id","soul_id","marker_soul_id","committed_ms","committed_count",
    "expected_state_version","expected_motivation_version","decision_inbox_id","decision_soul_id"];
  for(const field of fields){
    const good=fixture();good.row[field]=String(good.row[field]);
    expect(summarizeAppraisalRecovery([good.row],good.window).rejected_witnesses).toBe(0);
    for(const value of [null,true,false,"", "1.5",9007199254740992]){
      const f=fixture();f.row[field]=value;
      expect(summarizeAppraisalRecovery([f.row],f.window).rejected_witnesses).toBe(1);
    }
  }
});
test("MySQL millisecond DECIMAL strings with an exact zero fraction preserve timestamp identity",()=>{
  const {row,window}=fixture();row.interrupted_ms="2000.000";row.committed_ms="3000.000";
  expect(summarizeAppraisalRecovery([row],window).status).toBe("model_retry_context_observed");
  for(const value of ["2000.001","2e3"," 2000","2000.","NaN"]){
    row.interrupted_ms=value;
    expect(summarizeAppraisalRecovery([row],window).rejected_witnesses).toBe(1);
  }
});
test("scope, original inbox, provenance, time, result hash and context mismatches fail closed",()=>{
  const cases=[(r:any)=>r.marker_soul_id=101,(r:any)=>r.source="coordination",
    (r:any)=>r.detail_json.source_boot_id=crypto.randomUUID(),(r:any)=>r.correlation_id="32",
    (r:any)=>r.inbox_id=32,(r:any)=>r.trigger_boot=crypto.randomUUID(),
    (r:any)=>r.interrupted_ms=999,(r:any)=>r.committed_ms=1999,(r:any)=>r.committed_ms=4001,
    (r:any)=>r.decision_soul_id=2,(r:any)=>r.decision_inbox_id=32,
    (r:any)=>r.trigger_event_id=crypto.randomUUID(),(r:any)=>r.inbox_decision_id=crypto.randomUUID(),
    (r:any)=>r.decision_state="stale",(r:any)=>r.inbox_state="degraded",(r:any)=>r.committed_count=2,
    (r:any)=>r.result_hash="0".repeat(64),(r:any)=>r.retained_motivation.summary="changed",
    (r:any)=>r.expected_motivation_version=2,(r:any)=>r.expected_state_version=1,
    (r:any)=>r.result_json.evidence=[],(r:any)=>r.detail_json.motivation_hash=null,
    (r:any)=>r.detail_json.stage="budget_exhausted",(r:any)=>r.detail_json.extra="private text"];
  for(const mutate of cases){const {row,window}=fixture();mutate(row);
    const v=summarizeAppraisalRecovery([row],window);expect(v.rejected_witnesses).toBe(1);
    expect(v.own_luna_context_preserving_retries).toBe(0);}
});
test("repeat failures count once per recovered inbox, while duplicate rows/claims cannot pass",()=>{
  const {row,window}=fixture(),again=JSON.parse(JSON.stringify(row));
  again.marker_id=crypto.randomUUID();again.detail_json.claim_hash=lifeDigest(crypto.randomUUID());
  expect(summarizeAppraisalRecovery([row,again],window).own_luna_context_preserving_retries).toBe(1);
  for(const rows of [[row,row],[row,{...again,detail_json:row.detail_json}]]){
    const v=summarizeAppraisalRecovery(rows,window);expect(v.duplicate_witnesses).toBe(1);
    expect(v.status).toBe("recovery_evidence_incomplete");
  }
});
test("bounded untruncated fixed100 read is mandatory and partial cohorts do not query",async()=>{
  const {row,window}=fixture();let reads=0;
  const db={query:async(sql:string,args:any[])=>{reads++;expect(sql).toBe(APPRAISAL_RECOVERY_SQL);
    expect(sql).toContain("LIMIT 1001");expect(args).toEqual([window.cohort,1000,4000,window.bootId]);return [[row]]}};
  expect((await inspectAppraisalRecovery(db as never,window)).own_luna_context_preserving_retries).toBe(1);
  await expect(inspectAppraisalRecovery(db as never,{...window,cohort:[1]})).rejects.toThrow("invalid_recovery_window");
  expect(reads).toBe(1);
  const v=summarizeAppraisalRecovery(Array(1001).fill(row),window);
  expect(v.truncated).toBe(true);expect(v.status).toBe("recovery_evidence_incomplete");
});

test("degradation records only the original locked claim, without raw errors, claim token, or new work",async()=>{
  const {row}=fixture(),statements:Array<{sql:string;args:any[]}>=[],order:string[]=[];
  const token=crypto.randomUUID();let current=true;
  const c={beginTransaction:async()=>{order.push("begin")},commit:async()=>{order.push("commit")},
    rollback:async()=>{order.push("rollback")},release:()=>{order.push("release")},
    execute:async(sql:string,args:any[])=>{statements.push({sql,args});
      if(sql.startsWith("SELECT i.*"))return [current?[{inbox_id:31,event_id:row.event_id,soul_id:1,
        source_boot_id:row.trigger_boot,expected_state_version:2,expected_motivation_version:1}]:[]];
      if(sql.startsWith("SELECT state_json"))return [[{state_json:row.retained_motivation}]];
      if(sql.startsWith("UPDATE soul_event_inbox")){current=false;return [{affectedRows:1}]}
      return [{affectedRows:1}];}};
  const store=new ContinuousLifeStore({getConnection:async()=>c} as never);
  expect(await store.degrade(31,token,"private provider error",60000,"luna_inference")).toBe(true);
  expect(await store.degrade(31,token,"private provider error",60000,"luna_inference")).toBe(false);
  const markers=statements.filter(s=>s.sql.includes("INSERT INTO soul_activity_event"));
  expect(markers).toHaveLength(1);const detail=JSON.parse(markers[0]!.args[7]);
  expect(detail.stage).toBe("luna_inference");expect(detail.claim_hash).toBe(lifeDigest(token));
  expect(JSON.stringify(detail)).not.toContain(token);expect(JSON.stringify(detail)).not.toContain("private provider error");
  expect(statements.filter(s=>/INSERT INTO soul_(life_event|event_inbox|activity_execution_lease)/.test(s.sql))).toHaveLength(0);
  expect(order).toEqual(["begin","commit","release","begin","commit","release"]);
});

test("joined recovery lifecycle requires both model retry and retired no-replay native lease resumption",async()=>{
  const {row,window}=fixture();
  const leaseId=crypto.randomUUID(),priorBoot=crypto.randomUUID(),origDecision=crypto.randomUUID(),resumedDecision=crypto.randomUUID();
  const nativeRow=()=>({lease_id:leaseId,activity_id:"act-1",decision_id:origDecision,soul_id:1,boot_id:priorBoot,
    state:"indeterminate",terminal_event_id:null,issued_ms:500,expiry_ms:800,plan_state:"failed",active_activity_id:null,
    decision_state:"committed",decision_model:"gpt-5.6-luna",expected_state_version:2,expected_motivation_version:1,
    retained_motivation:row.retained_motivation,lease_count:1,replay_events:0,resumed_decision_id:resumedDecision,
    resumed_state:"committed",resumed_model:"gpt-5.6-luna",resumed_state_version:3,resumed_motivation_version:1,resumed_ms:2500});
  const modelOnly=summarizeRecoveryLifecycle([row],[],window);
  expect(modelOnly.status).toBe("model_retry_context_observed");
  expect(modelOnly.lifecycle_certified).toBe(false);
  expect(modelOnly.native_execution_certified).toBe(false);
  const full=summarizeRecoveryLifecycle([row],[nativeRow()],window);
  expect(full.status).toBe("native_and_model_recovery_observed");
  expect(full.lifecycle_certified).toBe(true);
  expect(full.native_execution_certified).toBe(true);
  expect(full.retired_without_replay).toBe(1);
  expect(full.post_retirement_luna_resumptions).toBe(1);
  expect(full.missing_witnesses).toEqual([]);
  for(const ok of [{plan_state:"suspended"},{plan_state:"cancelled"},{decision_model:"gpt-6-luna:decisions"}]){
    const r=summarizeRecoveryLifecycle([row],[{...nativeRow(),...ok}],window);
    expect(r.lifecycle_certified).toBe(true);
    expect(r.native_rejected_witnesses).toBe(0);
  }
  for(const bad of [{replay_events:1},{lease_count:2},{plan_state:"active"},{plan_state:"approved"},{active_activity_id:"act-1"},
    {decision_model:""},{resumed_model:"gpt-6-luna:decisions"},{resumed_motivation_version:0},{resumed_state_version:2},{terminal_event_id:crypto.randomUUID()}]){
    const r=summarizeRecoveryLifecycle([row],[{...nativeRow(),...bad}],window);
    expect(r.lifecycle_certified).toBe(false);
    expect(r.native_rejected_witnesses).toBe(1);
  }
  const queries:Array<{sql:string;args:any[]}>=[];
  const db={query:async(sql:string,args:any[])=>{queries.push({sql,args});return sql===APPRAISAL_RECOVERY_SQL?[[row]]:[[nativeRow()]];}};
  expect((await inspectRecoveryLifecycle(db as never,window)).lifecycle_certified).toBe(true);
  expect(NATIVE_RECOVERY_SQL).toContain("FORCE INDEX (ix_life_event_runtime_actor)");
  expect(queries.map(q=>q.sql)).toEqual([APPRAISAL_RECOVERY_SQL,NATIVE_RECOVERY_SQL]);
  expect(queries[1]!.args).toEqual([window.bootId,window.bootId,window.cohort,window.cohort,window.bootId,1000,4000,
    window.cohort,1000,4000,window.bootId,1000,4000]);
});
