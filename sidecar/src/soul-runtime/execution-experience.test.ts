import { expect, test } from "bun:test";
import { questProgressDelta, questRewardTravel, readExecutionExperience } from "./execution-experience.ts";

const quests = (current = 0, stage = "objectives_incomplete") => [{ id: 44, stage,
  title: "Not copied into history", progress: [{ kind: "item", slot: 1, current, required: 6 }] }];
const row = () => ({ lease_id: "fixture-lease", adapter: "quest", target_id: 44, state: "failed",
  boot_id: "boot-a", actor_generation: 1, issued_at_ms: 100, event_id: "fixture-event",
  event_kind: "quest.execution.failed", terminal_at_ms: 200, reason: "lease_expired",
  before_quests: quests(1), after_quests: quests(3), private_chat: "never include this",
});

test("quest lease history reports only exact acceptance, reward and terminal reassessment witnesses", async () => {
  let sql = "";
  const db = { execute: async (query: string) => {
    sql = query;
    return [[{ ...row(), state: "completed", event_kind: "quest.completed", reward_evidence_source: "native_quest_reward",
      acceptance_observed: 1, terminal_reassessed: 1 }], []];
  } };
  const evidence = (await readExecutionExperience(db as never, 7)).attempts[0]!.quest_lease_evidence;
  expect(sql).toContain("qa.source_identity='worldserver.quest'");
  // Events use actor_soul_id; unlike decisions/inbox rows they have no soul_id.
  expect(sql).not.toContain("qa.soul_id");
  expect(sql).toContain("qa.actor_soul_id=l.soul_id");
  expect(sql).toContain("qa.actor_generation=l.actor_generation AND qa.source_boot_id=l.boot_id");
  expect(sql).toContain("'$.execution_lease_id'))=l.lease_id");
  expect(sql).toContain("qa.created_at>=l.issued_at AND qa.created_at<=l.expires_at");
  expect(sql).toContain("rd.trigger_event_id=e.event_id");
  expect(sql).toContain("rd.soul_id=l.soul_id AND rd.state='committed'");
  expect(evidence).toEqual({ acceptance_observed: true, objective_credit_delta: 2,
    native_reward_observed: true, terminal_reassessed: true, full_quest_lifecycle_certified: false });
  expect(JSON.stringify(evidence)).not.toContain("never include this");

  const incomplete = { execute: async () => [[{ ...row(), state: "completed", event_kind: "quest.completed",
    reward_evidence_source: "inferred", acceptance_observed: 0, terminal_reassessed: 0 }], []] };
  expect((await readExecutionExperience(incomplete as never, 7)).attempts[0]!.quest_lease_evidence).toEqual({
    acceptance_observed: false, objective_credit_delta: 2, native_reward_observed: false,
    terminal_reassessed: false, full_quest_lifecycle_certified: false,
  });
});

test("gathering history binds own terminal and preserves historical acquisition, not current custody",async()=>{
  const id="00000000-0000-4000-8000-000000000001";
  const receipt={lease_id:id,phase:"completed",reason:"native_resource_inventory_acquisition",
    node_guid:9,spawn_id:44,entry:1731,map_id:0,actor_phase_mask:1,native_generation:7,expires_at_ms:300,
    acquired:[{item_id:2770,quantity:2,item_guid:"80",acquired_at_ms:150,in_inventory:true}],
    evidence_source:"native_resource_inventory_acquisition"};
  const observed={...row(),lease_id:id,adapter:"gather",state:"completed",event_kind:"gathering.completed",
    expires_at_ms:300,gathering_receipt:receipt};
  for(const [change,allowed] of [[{},true],[{event_id:null},false],[{state:"expired"},false],
    [{event_kind:"quest.completed"},false],[{gathering_receipt:null},false],
    [{gathering_receipt:{...receipt,lease_id:"00000000-0000-4000-8000-000000000002"}},false],
    [{gathering_receipt:{...receipt,spawn_id:45}},false],
    [{gathering_receipt:{...receipt,expires_at_ms:301}},false],
    [{gathering_receipt:{...receipt,acquired:[]}},false],
    ...[99,201,300].map(at=>[{gathering_receipt:{...receipt,acquired:[{...receipt.acquired[0],acquired_at_ms:at}]}},false])
  ] as Array<[Record<string,unknown>,boolean]>){
    let sql="";
    const db={execute:async(query:string)=>{sql=query;return [[{...observed,...change}],[]]}};
    const value=(await readExecutionExperience(db as never,7,{bootId:"boot-b",generation:2})).attempts[0]!;
    expect(sql).toContain("WHEN l.adapter='gather' THEN JSON_EXTRACT(e.payload_json,'$.resource_spawn_id')");
    expect(value.native_outcome!==null).toBe(allowed);
    expect(value.gathering_acquisition!==null).toBe(allowed);
    expect(value.quest_progress).toBeNull();expect(value.same_session_as_trigger).toBe(false);
    if(allowed){expect(value.gathering_acquisition).toEqual({source:"historical_native_resource_inventory_acquisition",
      current_inventory_verified:false,items:[{item_id:2770,quantity:2,acquired_at_ms:150}]});
      expect(JSON.stringify(value)).not.toContain('"item_guid"');}
  }
  for(const phase of ["failed","walking"]){
    const db={execute:async()=>[[{...observed,state:"failed",event_kind:"gathering.failed",
      gathering_receipt:{...receipt,phase,acquired:[]}}],[]]};
    expect((await readExecutionExperience(db as never,7)).attempts[0]?.native_outcome!==null).toBe(phase==="failed");
  }
  const db={execute:async()=>[[{...observed,state:"failed",event_kind:"gathering.failed",
    gathering_receipt:null,native_admission_status:"unobserved"}],[]]};
  const failure=(await readExecutionExperience(db as never,7)).attempts[0]!;
  expect(failure.native_outcome?.state).toBe("failed");expect(failure.gathering_acquisition).toBeNull();
});

test("bounded preparation history never claims a dungeon completion",async()=>{
  const id="00000000-0000-4000-8000-000000000001";
  const receipt={lease_id:id,run_id:id,dispatch_id:id,boot_id:id,character_guid:101,native_generation:22,
    expires_at_ms:3000,observed_at_ms:2000,queued_at_ms:1500,phase:"preparation_ended",
    reason:"formed_group_or_instance_observed",evidence_source:"native_dungeon_preparation",gameplay_completion_observed:false};
  const observed={...row(),lease_id:id,boot_id:id,adapter:"dungeon",target_id:6,state:"failed",
    event_kind:"dungeon.preparation.ended",preparation_receipt:receipt};
  for(const [change,allowed] of [[{},true],[{event_id:null},false],[{state:"completed"},false],
    [{event_kind:"dungeon.completed"},false],[{preparation_receipt:{...receipt,gameplay_completion_observed:true}},false],
    [{preparation_receipt:{...receipt,lease_id:"bad"}},false]] as const){
    const db={execute:async()=>[[{...observed,...change}],[]]};
    const value=(await readExecutionExperience(db as never,1)).attempts[0]!;
    expect(value.native_outcome).toBeNull();expect(value.quest_progress).toBeNull();
    expect(value.preparation_outcome!==null).toBe(allowed);
    if(allowed)expect(value.preparation_outcome?.gameplay_completion_observed).toBe(false);
  }
});

const rewardQuests = (distance: number) => quests(6, "ready_for_turn_in")
  .map(q => ({ ...q, minimum_reward_poi_distance_yards: distance }));
const location = { map: 0, source: "persisted_character_position" };
test("reward travel preserves movement evidence without certifying path, arrival or reward", () => {
  expect(questRewardTravel(rewardQuests(200), rewardQuests(80), location, location, 44)).toEqual({
    source: "persisted_reward_poi_lower_bounds", map_id: 0, before_yards: 200, after_yards: 80,
    decrease_yards: 120, path_verified: false, arrival_verified: false, reward_verified: false });
  expect(questRewardTravel(JSON.stringify(rewardQuests(80)), rewardQuests(200), JSON.stringify(location), location, 44)?.decrease_yards).toBe(-120);
  expect(questRewardTravel(rewardQuests(0), rewardQuests(0), location, location, 44)?.reward_verified).toBe(false);
  for (const invalid of [null, {}, { ...location, map: 1 }, { ...location, source: "inferred" }])
    expect(questRewardTravel(rewardQuests(200), rewardQuests(80), location, invalid, 44)).toBeNull();
  for (const invalid of [quests(2), [], rewardQuests(-1), rewardQuests(NaN), rewardQuests(Infinity),
    rewardQuests(20).map(q => ({ ...q, id: 45 })), rewardQuests(20).map(q => ({ ...q, minimum_reward_poi_distance_yards: null }))])
    expect(questRewardTravel(rewardQuests(200), invalid, location, location, 44)).toBeNull();
});

test("only correlated native quest receipts expose reward travel in shared history", async () => {
  const observed = { ...row(), before_quests: rewardQuests(200), after_quests: rewardQuests(80),
    before_location: location, after_location: location };
  for (const [change, allowed] of [[{}, true], [{ event_id: null }, false],
    [{ state: "expired" }, false], [{ adapter: "leave_instance", event_kind: "recovery.failed" }, false]] as const) {
    const db = { execute: async () => [[{ ...observed, ...change }], []] };
    const result = (await readExecutionExperience(db as never, 7)).attempts[0]!;
    if (allowed) expect(result.reward_travel?.decrease_yards).toBe(120);
    else expect(result.reward_travel).toBeNull();
  }
});

test("progress compares the exact target and matching objective counters", () => {
  expect(questProgressDelta(quests(1), quests(3), 44)).toEqual({
    before_stage: "objectives_incomplete", after_stage: "objectives_incomplete", objective_credit_delta: 2 });
  expect(questProgressDelta(JSON.stringify(quests(3)), quests(3), 44)?.objective_credit_delta).toBe(0);
  expect(questProgressDelta(quests(3), quests(2), 44)?.objective_credit_delta).toBe(-1);
  expect(questProgressDelta(quests(6), quests(6, "ready_for_turn_in"), 44)?.after_stage).toBe("ready_for_turn_in");
  for (const after of [null, "invalid", [], [{ id: 44, stage: "objectives_incomplete", progress: [null] }],
    quests(3).map(q => ({ ...q, id: 45 })),
    quests(3).map(q => ({ ...q, progress: [{ kind: "item", slot: 1, current: 3, required: 8 }] })),
    quests(3).map(q => ({ ...q, progress: [{ kind: "item", slot: 2, current: 3, required: 6 }] })), quests(7)])
    expect(questProgressDelta(quests(1), after, 44)).toBeNull();
});

test("history is per-soul, bounded, correlated and excludes prose", async () => {
  let query = "", values: unknown[] = [];
  const db = { execute: async (sql: string, params: unknown[]) => {
    query = sql; values = params; return [Array.from({ length: 8 }, row), []];
  } };
  const history = await readExecutionExperience(db as never, 7, { bootId: "boot-a", generation: 1 });
  expect(values).toEqual([7]);
  for (const constraint of ["WHERE soul_id=?", "LIMIT 6", "e.source_kind='native'", "e.authority='observed'",
    "e.actor_soul_id=l.soul_id", "e.source_boot_id=l.boot_id", "e.actor_generation=l.actor_generation",
    "'$.execution_lease_id'", "'$.activity_id'", "'$.activity_version'"])
    expect(query).toContain(constraint);
  expect(history.attempts).toHaveLength(6);
  expect(history.attempts[0]).toMatchObject({ native_outcome: { state: "failed", reason: "lease_expired" },
    same_session_as_trigger: true, quest_progress: { objective_credit_delta: 2 } });
  expect(JSON.stringify(history)).not.toContain("never include this");
  expect(JSON.stringify(history)).not.toContain("Not copied into history");
  expect(JSON.stringify(history).length).toBeLessThan(4000);
});

test("lease expiry or mismatched event kinds never become observed success or zero progress", async () => {
  for (const change of [{ state: "expired", event_id: null }, { state: "indeterminate", event_id: null },
    { state: "completed", event_id: null }, { state: "completed", event_kind: "quest.execution.failed" }]) {
    const db = { execute: async () => [[{ ...row(), ...change }], []] };
    const value = (await readExecutionExperience(db as never, 7)).attempts[0]!;
    expect(value.native_outcome).toBeNull(); expect(value.quest_progress).toBeNull();
  }
});

test("completed recovery survives a new session as historical evidence only", async () => {
  const db = { execute: async () => [[{ ...row(), adapter: "leave_instance", state: "completed",
    event_kind: "recovery.completed", reason: "native_exit_arrival" }], []] };
  const value = (await readExecutionExperience(db as never, 7, { bootId: "boot-b", generation: 2 })).attempts[0]!;
  expect(value.native_outcome?.state).toBe("completed");
  expect(value.same_session_as_trigger).toBe(false);
  expect(value.quest_progress).toBeNull();
});

test("only correlated failed quest retirement exposes bounded native diagnostic cause", async () => {
  for (const detail of ["clock_regressed", "lease_expired", "quest_changed", "group_changed", "owner_changed", "native_ineligible",
    "objective_spawn_unavailable", "objective_poi_unavailable", "reward_poi_unavailable", "objective_visit_no_progress",
    "reward_visit_no_progress", "quest_status_ended", "ai_full_reset"]) {
    const observed = { ...row(), reason: "native_lease_retired", retirement_reason: detail };
    for (const [change, allowed] of [[{}, true], [{ event_id: null }, false],
      [{ reason: "lease_expired" }, false], [{ state: "expired" }, false],
      [{ state: "completed", event_kind: "quest.completed" }, false],
      [{ adapter: "leave_instance", event_kind: "recovery.failed" }, false],
      [{ retirement_reason: "private text" }, false], [{ retirement_reason: null }, false]] as const) {
      const db = { execute: async () => [[{ ...observed, ...change }], []] };
      const value = (await readExecutionExperience(db as never, 7)).attempts[0]!;
      expect(value.native_outcome?.retirement_reason ?? null).toBe(allowed ? detail : null);
    }
  }
});

test("native objective clear time remains bounded by the exact historical lease and terminal", async () => {
  for (const [time, allowed] of [[1500,true],[999,false],[2000,false],[1500.5,false],[null,false],["private",false]] as const) {
    const observed={...row(),reason:"native_lease_retired",retirement_reason:"ai_full_reset",
      issued_at_ms:1000,expires_at_ms:2000,terminal_at_ms:1900,objective_clear_at_ms:time};
    const db={execute:async()=>[[observed],[]]};
    const value=(await readExecutionExperience(db as never,7)).attempts[0]!;
    expect(value.native_outcome?.objective_clear_observed_at_ms??null).toBe(allowed?time:null);
  }
});
