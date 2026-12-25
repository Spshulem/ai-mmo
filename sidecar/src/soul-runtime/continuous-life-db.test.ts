import "../test-env.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import mysql, { type Pool } from "mysql2/promise";
import { ContinuousLifeStore, LifeEventConflictError } from "./continuous-life-store.ts";
import { readExecutionExperience } from "./execution-experience.ts";
import { lifeJudgment } from "./judgment.ts";
import { JEV_MODEL } from "../jev.ts";
import { createDuelRoute } from "./duel.ts";
import { DungeonEncounterOfferSchema, dungeonEncounterConstraints, validateDungeonEncounterConsentSet } from "./dungeon-encounter-consent.ts";
import { SoulLifeEventSchema, SoulLifeDecisionSchema } from "./continuous-life.ts";
import type { DungeonConsent } from "./dungeon-consent.ts";
import { inspectGatheringLifecycles } from "./gathering-lifecycle.ts";
import {inspectAppraisalRecovery} from "./recovery-evidence.ts";
import {deferUnavailableQuestRoutes} from "./quest-route-retry.ts";

describe.skipIf(process.env.CONTINUOUS_LIFE_DB_TEST !== "1")("continuous soul life MySQL lifecycle", () => {
  const schema = `ai_mmo_life_test_${crypto.randomUUID().replaceAll("-", "")}`;
  let admin: Pool, db: Pool, created = false;
  beforeAll(async () => {
    const config = { host: process.env.MYSQL_HOST ?? "127.0.0.1", port: Number(process.env.MYSQL_PORT ?? 3306),
      user: process.env.MYSQL_USER ?? "root", password: process.env.MYSQL_PASSWORD, connectionLimit: 8,
      multipleStatements: true };
    admin = mysql.createPool(config);
    await admin.query(`CREATE DATABASE \`${schema}\``); created = true;
    db = mysql.createPool({ ...config, database: schema });
    for (const table of ["soul", "soul_player_profile", "soul_playerbot", "soul_goal", "soul_commitment", "soul_commitment_participant",
      "soul_native_runtime", "soul_native_actor_session", "soul_duel_commitment", "memory", "soul_activity_event"]) {
      await db.query(`CREATE TABLE \`${table}\` LIKE ai_mmo.\`${table}\``);
    }
    for (const name of ["040_continuous_soul_lives.sql", "041_continuous_soul_execution_leases.sql",
      "042_continuous_soul_runtime_indexes.sql", "043_snapshot_history_seek.sql"]) {
      const migration = await Bun.file(new URL(`../../../sql/ai_mmo/${name}`, import.meta.url)).text();
      await db.query(migration.replace("USE ai_mmo;", `USE \`${schema}\`;`));
    }
    await db.query(`INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone)
      VALUES(1,1,1,'LifeFixtureOne',?,'alliance','fixture'),(2,2,2,'LifeFixtureTwo',?,'alliance','fixture')`,
    [JSON.stringify({ temperament: "curious" }), JSON.stringify({ temperament: "reserved" })]);
    await db.query(`INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class,level)
      VALUES(1,101,1,1,1,20),(2,102,2,1,1,20)`);
    await db.query("INSERT INTO soul_native_runtime(singleton,boot_id,started_ms) VALUES(1,'boot-1',1)");
    await db.query(`INSERT INTO soul_native_actor_session(soul_id,character_guid,boot_id,generation,
      sequence_number,online,observed_ms,payload_hash) VALUES
      (1,101,'boot-1',1,1,1,1,REPEAT('a',64)),(2,102,'boot-1',1,2,1,1,REPEAT('b',64))`);
    await db.query(`INSERT INTO soul_goal(soul_id,goal_text) VALUES(1,'Legacy questing preference'),(2,'Legacy social preference')`);
    await db.query(`INSERT INTO soul_player_profile(soul_id,fictional_region,timezone_name,age_band,
      fictional_occupation,life_context,play_schedule_json,preferred_content_json,preferred_roles_json,
      skill_level,chat_style,chat_cadence,rp_intensity,social_openness,helpfulness,competitiveness,generator_version,generation_seed)
      VALUES(1,'fixture','Etc/UTC','25_34','fixture','fixture','[]','["professions","pvp"]','["tank"]',
      'experienced','fixture','quiet',0,40,50,68,'living-player-v1','fixture')`);
  }, 30_000);
  afterAll(async () => {
    if (db) await db.end();
    if (admin) {
      if (created && /^ai_mmo_life_test_[a-f0-9]{32}$/.test(schema)) await admin.query(`DROP DATABASE \`${schema}\``);
      await admin.end();
    }
  }, 30_000);

  const event = (eventId = crypto.randomUUID(), soulId = 1) => ({
    event_id: eventId, soul_id: soulId,
    source: { kind: "native" as const, identity: "worldserver.quest", boot_id: "boot-1" },
    dedupe_key: `quest:44:completed:${eventId}`, kind: "quest.completed", actor_soul_id: soulId,
    actor_generation: 1, occurred_at_ms: Date.now(), observed_at_ms: Date.now(), audience: "group" as const,
    authority: "observed" as const, payload_version: 1,
    payload: { quest_id: 44, eligible_target_ids: [45], available_adapters: ["quest"] },
  });
  const motivation = (evidence: string) => ({ aspirations: [{ text: "See what happens in the next quest.",
    status: "active" as const, evidence: [evidence], review_condition: "After the next quest outcome." }],
    concerns: [], preferences: [], uncertainties: [], summary: "Curious about the nearby story." });
  const decision = (eventId: string, disposition: "commit" | "wait" = "commit") => ({
    decision_id: crypto.randomUUID(), disposition,
    motivation: { change: "revise" as const, state: motivation(eventId), evidence: [eventId] }, relationships: [],
    activity: disposition === "commit" ? { activity_id: crypto.randomUUID(), purpose: "Try one eligible nearby quest.",
      adapter: "quest" as const, scope: { objective: "Choose one eligible nearby quest.", target_ids: [45],
        participant_soul_ids: [], item_id: null, quantity: null, max_price_copper: null,
        constraints: ["Use native quest eligibility."] }, review_after_ms: 60_000, expires_after_ms: 900_000 } : null,
    speech: null, attention: { routine_event_kinds: ["combat.tick"], review_after_ms: 60_000 },
    rationale: disposition === "commit" ? "The completed quest made another nearby quest appealing." : "Wait and review later.",
    evidence: [eventId],
  });

  test("execution priority queries preserve real MySQL boot fencing in all page modes", async () => {
    const store = new ContinuousLifeStore(db), absentBoot = crypto.randomUUID();
    const cohort = Array.from({ length: 100 }, (_, i) => i + 1);
    // Exercise both parameterized IN/NOT IN pages against the real engine.
    // The isolated runtime cannot match this boot, even if live bodies exist.
    expect(await store.listQuestExecutionCandidates(absentBoot, cohort)).toEqual([]);
    expect(await store.listQuestExecutionCandidates(absentBoot)).toEqual([]);
    expect(await store.listQuestExecutionCandidates(absentBoot, cohort.slice(1))).toEqual([]);
  });

  test("native unavailable-route deferral uses real MySQL target, body and original terminal bindings",async()=>{
    const store=new ContinuousLifeStore(db),now=Date.now();
    await db.query(`INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone)
      VALUES(92,92,92,'RouteRetryFixture','{}','alliance','fixture')`);
    await db.query(`INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class,level)
      VALUES(92,192,92,1,1,20)`);
    const location={map:1,zone:141,x:10,y:20,z:30,source:"persisted_character_position"};
    const quest={id:45,stage:"objectives_incomplete",progress:[{kind:"item",slot:1,current:0,required:1}],
      objective_route_hint:null,minimum_reward_poi_distance_yards:null};
    const observed={...event(crypto.randomUUID(),92),kind:"quest.snapshot",audience:"self" as const,
      payload:{eligible_target_ids:[45],available_adapters:["quest"],eligible_quests:[quest],character_location:location}};
    await store.ingest(observed);
    const planned=decision(observed.event_id);
    await store.commit((await store.claim("route-retry",92))!,planned);
    const lease=crypto.randomUUID();
    await db.query(`INSERT INTO soul_activity_execution_lease(lease_id,activity_id,activity_version,decision_id,
      soul_id,adapter,target_id,boot_id,character_guid,actor_generation,state,issued_at,expires_at)
      VALUES(?,?,1,?,92,'quest',45,'boot-1',192,1,'expired',FROM_UNIXTIME(?/1000),FROM_UNIXTIME(?/1000))`,
      [lease,planned.activity!.activity_id,planned.decision_id,now-5000,now+295000]);
    await db.query("UPDATE soul_activity_plan SET state='failed' WHERE activity_id=?",[planned.activity!.activity_id]);
    const ended={...observed,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),kind:"quest.execution.failed",
      payload:{...observed.payload,quest_id:45,execution_lease_id:lease,activity_id:planned.activity!.activity_id,
        activity_version:1,reason:"native_lease_retired",native_retirement_reason:"objective_poi_unavailable",
        native_objective_clear_observed_at_ms:now-1000}};
    await store.ingest(ended);
    const [[settledPlan]]=await db.query<any[]>("SELECT state,terminal_event_id FROM soul_activity_plan WHERE activity_id=?",
      [planned.activity!.activity_id]);
    expect(settledPlan).toEqual({state:"failed",terminal_event_id:ended.event_id});
    expect((await deferUnavailableQuestRoutes(db,observed,192)).payload.eligible_target_ids).toEqual([]);
    for(const change of [{actor_generation:2},{source:{...observed.source,boot_id:"other-boot"}},{soul_id:2,actor_soul_id:2}])
      expect((await deferUnavailableQuestRoutes(db,{...observed,...change},192)).payload.eligible_target_ids).toEqual([45]);
    expect((await deferUnavailableQuestRoutes(db,observed,193)).payload.eligible_target_ids).toEqual([45]);
    await db.query(`UPDATE soul_life_event SET payload_json=JSON_SET(payload_json,'$.activity_version',99) WHERE event_id=?`,[ended.event_id]);
    expect((await deferUnavailableQuestRoutes(db,observed,192)).payload.eligible_target_ids).toEqual([45]);
    await db.query(`UPDATE soul_life_event SET payload_json=JSON_SET(payload_json,'$.activity_version',1) WHERE event_id=?`,[ended.event_id]);
    await db.query("UPDATE soul_activity_execution_lease SET state='completed' WHERE lease_id=?",[lease]);
    expect((await deferUnavailableQuestRoutes(db,observed,192)).payload.eligible_target_ids).toEqual([45]);
  });

  test("original model failure atomically records one interruption and joins a context-preserving own retry",async()=>{
    const [[prior]]=await db.query<any[]>("SELECT boot_id,started_ms FROM soul_native_runtime WHERE singleton=1");
    const boot=crypto.randomUUID(),start=Date.now()-5000,store=new ContinuousLifeStore(db);
    await db.query("UPDATE soul_native_runtime SET boot_id=?,started_ms=? WHERE singleton=1",[boot,start]);
    try {
      await db.query(`INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone)
        VALUES(91,91,91,'RecoveryEvidenceFixture','{}','alliance','fixture')`);
      const first={...event(crypto.randomUUID(),91),audience:"self" as const,
        source:{kind:"native" as const,identity:"worldserver.quest",boot_id:boot}};
      await store.ingest(first);
      const initial=await store.claim("initial-context",91);
      await store.commit(initial!,decision(first.event_id,"wait"),{model:"gpt-5.6-luna"});
      const second={...first,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID()};
      await store.ingest(second);
      const original=await store.claim("failure-fixture",91);
      const results=await Promise.all([1,2].map(()=>store.degrade(original!.inbox_id,original!.claim_token,
        "fixture inference unavailable",60000,"luna_inference")));
      expect(results.filter(Boolean)).toHaveLength(1);
      const window=()=>({fromMs:start,toMs:Date.now()+1000,bootId:boot,cohort:Array.from({length:100},(_,i)=>i+1)});
      const interrupted=await inspectAppraisalRecovery(db,window());
      expect(interrupted.model_failure_interruptions).toBe(1);
      expect(interrupted.own_luna_context_preserving_retries).toBe(0);
      await db.query("UPDATE soul_event_inbox SET not_before=NOW(3) WHERE inbox_id=?",[original!.inbox_id]);
      const retry=await new ContinuousLifeStore(db).claim("recovered-fixture",91);
      expect(retry?.expected_motivation_version).toBe(original!.expected_motivation_version);
      const recovered={...decision(second.event_id,"wait"),motivation:{change:"retain",evidence:[second.event_id]}};
      expect((await store.commit(retry!,recovered,{model:"gpt-5.6-luna"})).committed).toBe(true);
      const proof=await inspectAppraisalRecovery(db,window());
      expect(proof.status).toBe("model_retry_context_observed");
      expect(proof.rejected_witnesses).toBe(0);expect(proof.own_luna_context_preserving_retries).toBe(1);
      expect(proof.lifecycle_certified).toBe(false);expect(proof.native_execution_certified).toBe(false);
      expect(await store.degrade(original!.inbox_id,original!.claim_token,"late callback",60000,"luna_inference")).toBe(false);
      const [[count]]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_activity_event WHERE soul_id=91 AND event_type='life.appraisal.interrupted'");
      expect(Number(count.n)).toBe(1);
    } finally { await db.query("UPDATE soul_native_runtime SET boot_id=?,started_ms=? WHERE singleton=1",[prior.boot_id,prior.started_ms]); }
  });

  test("dedupe, atomic revision, stale retry and multi-recipient delivery", async () => {
    const store = new ContinuousLifeStore(db);
    const first = event();
    expect((await store.ingest(first)).duplicate).toBe(false);
    expect((await store.ingest(first)).duplicate).toBe(true);
    await expect(store.ingest({ ...first, payload: { quest_id: 45, available_adapters: ["quest"] } }))
      .rejects.toBeInstanceOf(LifeEventConflictError);
    const claim = await store.claim("fixture", 1);
    expect(claim?.event.event_id).toBe(first.event_id);
    expect(claim?.awareness.player_profile).toMatchObject({ preferred_content: ["professions", "pvp"], competitiveness: 68 });
    expect((await store.commit(claim!, decision(first.event_id))).committed).toBe(true);
    const [states] = await db.query<any[]>("SELECT state_version,motivation_version,active_activity_id FROM soul_life_state WHERE soul_id=1");
    expect([Number(states[0].state_version), Number(states[0].motivation_version)]).toEqual([1, 1]);
    expect(states[0].active_activity_id).toBeString();
    const [attention] = await db.query<any[]>("SELECT version,routine_event_kinds FROM soul_attention_schedule WHERE soul_id=1");
    expect(Number(attention[0].version)).toBe(1);
    const routineKinds = typeof attention[0].routine_event_kinds === "string"
      ? JSON.parse(attention[0].routine_event_kinds) : attention[0].routine_event_kinds;
    expect(routineKinds).toEqual(["combat.tick"]);

    expect((await store.ingest({ ...first, soul_id: 2 })).duplicate).toBe(true);
    const noProfileClaim = await store.claim("fixture", 2);
    expect(noProfileClaim?.event.event_id).toBe(first.event_id);
    expect(noProfileClaim?.awareness.player_profile).toBeNull();

    const next = event();
    await store.ingest(next);
    const staleClaim = await store.claim("fixture", 1);
    await db.query("UPDATE soul_life_state SET state_version=state_version+1 WHERE soul_id=1");
    expect((await store.commit(staleClaim!, { ...decision(next.event_id), motivation: { change: "retain", evidence: [next.event_id] } })).stale).toBe(true);
    const [inbox] = await db.query<any[]>("SELECT state FROM soul_event_inbox WHERE inbox_id=?", [staleClaim!.inbox_id]);
    expect(inbox[0].state).toBe("pending");
    const retry = await store.claim("fixture", 1);
    expect(retry?.event.event_id).toBe(next.event_id);
    expect((await store.commit(retry!, { ...decision(next.event_id),
      motivation: { change: "retain", evidence: [next.event_id] } })).committed).toBe(true);
  });

  test("unchanged refused opportunity is durably suppressed without another claim", async () => {
    const store = new ContinuousLifeStore(db), fingerprint = "a".repeat(64);
    const offer = { ...event(), kind: "pvp.opportunity", payload: { opportunity_fingerprint: fingerprint,
      evidence_version: 1, available_adapters: ["queue_warsong"] } };
    await store.ingest(offer);
    const claim = await store.claim("fixture", 1);
    const wait = decision(offer.event_id, "wait");
    expect((await store.commit(claim!, { ...wait, motivation: { change: "retain", evidence: [offer.event_id] } })).committed).toBe(true);
    const repeated = { ...offer, event_id: crypto.randomUUID(), dedupe_key: `pvp:${crypto.randomUUID()}` };
    expect((await store.ingest(repeated)).inbox_state).toBe("considered");
    const [rows] = await db.query<any[]>("SELECT degradation_code FROM soul_event_inbox WHERE event_id=?", [repeated.event_id]);
    expect(rows[0].degradation_code).toBe("unchanged_refusal_suppressed");
  });

  test("a new native boot retires stale inbox work, plans and execution leases", async () => {
    const store = new ContinuousLifeStore(db), observed = event();
    await store.ingest(observed);
    const claimed = await store.claim("fixture", 1);
    const planned = decision(observed.event_id);
    expect((await store.commit(claimed!, planned)).committed).toBe(true);
    await db.query(`INSERT INTO soul_activity_execution_lease(lease_id,activity_id,activity_version,decision_id,
      soul_id,adapter,target_id,boot_id,character_guid,actor_generation,state,expires_at)
      VALUES(?,?,1,?,1,'quest',45,'boot-1',101,1,'issued',TIMESTAMPADD(MINUTE,5,NOW(3)))`,
    [crypto.randomUUID(), planned.activity!.activity_id, planned.decision_id]);
    await db.query("UPDATE soul_activity_plan SET state='active' WHERE activity_id=?", [planned.activity!.activity_id]);
    await db.query("UPDATE soul_native_runtime SET boot_id='boot-2',started_ms=2 WHERE singleton=1");
    await store.claim("reconcile", 1);
    const [plans] = await db.query<any[]>("SELECT state FROM soul_activity_plan WHERE activity_id=?", [planned.activity!.activity_id]);
    const [leases] = await db.query<any[]>("SELECT state FROM soul_activity_execution_lease WHERE activity_id=?", [planned.activity!.activity_id]);
    const [lives] = await db.query<any[]>("SELECT active_activity_id FROM soul_life_state WHERE soul_id=1");
    expect(plans[0].state).toBe("failed");
    expect(leases[0].state).toBe("indeterminate");
    expect(lives[0].active_activity_id).toBeNull();
  });

  test("an approved quest whose trigger aged out unclaimed is retired and its soul can be observed again", async () => {
    const [[prior]] = await db.query<any[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1");
    const boot = crypto.randomUUID(), store = new ContinuousLifeStore(db);
    await db.query("UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1", [boot]);
    try {
      await db.query(`INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone)
        VALUES(81,81,81,'StaleApprovalFixture','{}','alliance','fixture'),(82,82,82,'LeasedApprovalFixture','{}','alliance','fixture')`);
      const plans = new Map<number, { activity: string; event: string }>();
      for (const soul of [81, 82]) {
        const at = Date.now() - 280_000;
        const observed = { ...event(crypto.randomUUID(), soul), kind: "quest.snapshot", audience: "self" as const,
          source: { kind: "native" as const, identity: "worldserver.quest", boot_id: boot }, occurred_at_ms: at, observed_at_ms: at };
        await store.ingest(observed);
        const planned = decision(observed.event_id);
        planned.attention.review_after_ms = 86_400_000;
        planned.activity!.review_after_ms = planned.activity!.expires_after_ms = 86_400_000;
        expect((await store.commit((await store.claim("stale-approval", soul))!, planned)).committed).toBe(true);
        plans.set(soul, { activity: planned.activity!.activity_id, event: observed.event_id });
        if (soul === 82) {
          await db.query(`INSERT INTO soul_activity_execution_lease(lease_id,activity_id,activity_version,decision_id,
            soul_id,adapter,target_id,boot_id,character_guid,actor_generation,state,expires_at)
            VALUES(?,?,1,?,82,'quest',45,?,182,1,'issued',TIMESTAMPADD(MINUTE,5,NOW(3)))`,
          [crypto.randomUUID(), planned.activity!.activity_id, planned.decision_id, boot]);
          await db.query("UPDATE soul_activity_plan SET state='active' WHERE activity_id=?", [planned.activity!.activity_id]);
        }
      }
      const read = async (soul: number) => (await db.query<any[]>(`SELECT a.state,s.active_activity_id,s.state_version,
        t.review_at<=NOW(3) review_due FROM soul_activity_plan a JOIN soul_life_state s ON s.soul_id=a.soul_id
        JOIN soul_attention_schedule t ON t.soul_id=a.soul_id WHERE a.activity_id=?`, [plans.get(soul)!.activity]))[0][0];
      // Still claimable: a sweep must not take the plan away early.
      await new ContinuousLifeStore(db).claim("fresh-sweep", 81);
      const before = await read(81);
      expect(before).toMatchObject({ state: "approved", active_activity_id: plans.get(81)!.activity, review_due: 0 });
      await db.query("UPDATE soul_life_event SET occurred_at_ms=occurred_at_ms-20000 WHERE event_id IN (?)",
        [[...plans.values()].map(p => p.event)]);
      await new ContinuousLifeStore(db).claim("stale-sweep", 81);
      expect(await read(81)).toMatchObject({ state: "expired", active_activity_id: null,
        state_version: Number(before.state_version) + 1, review_due: 1 });
      // Work already issued to the native world keeps its own lease deadline.
      expect(await read(82)).toMatchObject({ state: "active", active_activity_id: plans.get(82)!.activity, review_due: 0 });
      await new ContinuousLifeStore(db).claim("repeat-sweep", 81);
      expect((await read(81)).state_version).toBe(Number(before.state_version) + 1);
    } finally {
      await db.query("UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1", [prior.boot_id]);
    }
  });

  test("walking recovery settles only a correlated native arrival and returns to the inbox", async () => {
    await db.query(`INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone)
      VALUES(3,3,3,'RecoveryFixture','{}','alliance','fixture')`);
    await db.query(`INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class,level)
      VALUES(3,103,3,1,1,20)`);
    const store = new ContinuousLifeStore(db);
    const body = { map_id: 189, instance_id: 321, generation: 1, native_generation: 7, home_map_id: 0,
      in_dungeon: true, grouped: false, can_return_home: false, at_home: false,
      exit: { trigger_id: 9, destination_map_id: 0, distance_yards: 100 } };
    const observed = { ...event(crypto.randomUUID(), 3), kind: "quest.snapshot", audience: "self" as const,
      source: { kind: "native" as const, identity: "worldserver.quest", boot_id: "boot-2" },
      payload: { recovery: body, available_adapters: ["leave_instance"] } };
    await store.ingest(observed);
    const claim = await store.claim("recovery-fixture", 3);
    const planned = decision(observed.event_id);
    await store.commit(claim!, { ...planned, activity: { ...planned.activity, adapter: "leave_instance",
      scope: { objective: "Walk to the observed exit.", target_ids: [321, 9], participant_soul_ids: [],
        item_id: null, quantity: null, max_price_copper: null, constraints: [] } } });
    const lease = await store.claimQuestExecution({ soul_id: 3, character_guid: 103, boot_id: "boot-2",
      actor_generation: 1, recovery: body, recovery_adapter: "leave_instance" });
    const completed = { ...observed, event_id: crypto.randomUUID(), kind: "recovery.completed", dedupe_key: "exit:completed",
      payload: { recovery_adapter: "leave_instance", execution_lease_id: lease.lease_id, activity_id: lease.activity_id,
        activity_version: lease.activity_version, origin_instance_id: 321, recovery: { ...body,
          map_id: 0, instance_id: 0, in_dungeon: false,
          exit_receipt: { lease_id: lease.lease_id, phase: "crossing", trigger_id: 9, destination_map_id: 0 } } } };
    await expect(store.ingest(completed)).rejects.toThrow("recovery_outcome_not_observed");
    completed.payload.recovery.exit_receipt.phase = "completed";
    expect((await store.ingest(completed)).inbox_state).toBe("pending");
    expect((await store.ingest(completed)).duplicate).toBe(true);
    const [leases] = await db.query<any[]>("SELECT state,terminal_event_id FROM soul_activity_execution_lease WHERE lease_id=?", [lease.lease_id]);
    expect(leases[0]).toMatchObject({ state: "completed", terminal_event_id: completed.event_id });
    const reassess = await new ContinuousLifeStore(db).claim("reassess-exit", 3);
    expect(reassess?.event.event_id).toBe(completed.event_id);
    expect(reassess?.awareness.current_activity).toBeNull();
    expect((reassess?.awareness.execution_experience as any).attempts[0]).toMatchObject({
      adapter: "leave_instance", native_outcome: { state: "completed", event_id: completed.event_id },
      same_session_as_trigger: true, quest_progress: null });
    const afterRestart = await readExecutionExperience(db, 3, { bootId: "later-boot", generation: 2 });
    expect(afterRestart.attempts[0]?.same_session_as_trigger).toBe(false);
    expect(afterRestart.attempts[0]?.native_outcome?.state).toBe("completed");
    expect((await readExecutionExperience(db, 2)).attempts).toHaveLength(0);
    // A mismatched actor generation cannot be used as a native receipt even
    // when the persisted lease says completed.
    await db.query("UPDATE soul_life_event SET actor_generation=99 WHERE event_id=?", [completed.event_id]);
    expect((await readExecutionExperience(db, 3)).attempts[0]?.native_outcome).toBeNull();
    await db.query("UPDATE soul_life_event SET actor_generation=1 WHERE event_id=?", [completed.event_id]);
    await store.commit(reassess!, decision(completed.event_id, "wait"));
  });

  test("budget deferral survives worker restart, fences callbacks and resumes after reset", async () => {
    const store = new ContinuousLifeStore(db);
    const observed = { ...event(), source: { ...event().source, boot_id: "boot-2" } };
    await store.ingest(observed);
    const first = await store.claim("budget-fixture", 1);
    expect(first?.event.event_id).toBe(observed.event_id);
    expect(await store.deferForBudget(first!.inbox_id, "wrong-token")).toBe(false);
    expect(await store.deferForBudget(first!.inbox_id, first!.claim_token)).toBe(true);
    expect(await store.deferForBudget(first!.inbox_id, first!.claim_token)).toBe(false);
    const [rows] = await db.query<any[]>(`SELECT state,attempts,claim_token,
      TIMESTAMPDIFF(SECOND,NOW(3),not_before) delay_seconds FROM soul_event_inbox WHERE inbox_id=?`, [first!.inbox_id]);
    expect(rows[0].state).toBe("deferred"); expect(rows[0].attempts).toBe(0);
    expect(rows[0].claim_token).toBeNull();
    expect(Number(rows[0].delay_seconds)).toBeGreaterThan(0);
    expect(Number(rows[0].delay_seconds)).toBeLessThanOrEqual(86401);
    expect(await new ContinuousLifeStore(db).claim("restart", 1)).toBeNull();
    // Advance this fixture's admission clock without changing the real realm or budget.
    await db.query("UPDATE soul_event_inbox SET not_before=TIMESTAMPADD(SECOND,-1,NOW(3)) WHERE inbox_id=?", [first!.inbox_id]);
    const retry = await new ContinuousLifeStore(db).claim("next-day", 1);
    expect(retry?.event.event_id).toBe(observed.event_id);
    expect((await store.commit(retry!, decision(observed.event_id))).committed).toBe(true);
  });

  test("retry-exhausted stale snapshots recover without retiring durable dead letters", async () => {
    const old = Date.now() - 301_000;
    const stale = { ...event(crypto.randomUUID(), 2), kind: "quest.snapshot", audience: "self" as const,
      source: { ...event().source, boot_id: "boot-2" }, occurred_at_ms: old, observed_at_ms: old };
    const durable = ["quest.completed", "human.message"].map(kind => ({ ...stale,
      event_id: crypto.randomUUID(), dedupe_key: `dead-letter:${crypto.randomUUID()}`, kind,
      source: { ...stale.source, kind: kind === "human.message" ? "human" as const : "native" as const } }));
    const store = new ContinuousLifeStore(db);
    for (const witness of [stale, ...durable]) {
      await store.ingest(witness);
      await db.query(`UPDATE soul_event_inbox SET state='dead_letter',attempts=5,
        degradation_code='appraisal_retry_exhausted' WHERE event_id=?`, [witness.event_id]);
    }
    await store.claim("recover-exhausted-snapshot", 2);
    const [rows] = await db.query<any[]>(`SELECT event_id,state,degradation_code,attempts
      FROM soul_event_inbox WHERE event_id IN (?,?,?)`, [stale.event_id, ...durable.map(e => e.event_id)]);
    expect(rows.find(r => r.event_id === stale.event_id)).toMatchObject({ state: "considered",
      degradation_code: "native_snapshot_stale", attempts: 5 });
    for (const witness of durable) expect(rows.find(r => r.event_id === witness.event_id))
      .toMatchObject({ state: "dead_letter", degradation_code: "appraisal_retry_exhausted", attempts: 5 });
    const [retained] = await db.query<any[]>("SELECT COUNT(*) n FROM soul_life_event WHERE event_id IN (?,?,?)",
      [stale.event_id, ...durable.map(e => e.event_id)]);
    expect(Number(retained[0].n)).toBe(3);
    const fresh = { ...stale, event_id: crypto.randomUUID(), dedupe_key: `fresh:${crypto.randomUUID()}`,
      occurred_at_ms: Date.now(), observed_at_ms: Date.now() };
    await store.ingest(fresh);
    const freshClaim = await new ContinuousLifeStore(db).claim("model-recovered", 2);
    expect(freshClaim?.event.event_id).toBe(fresh.event_id);
    await store.commit(freshClaim!, decision(fresh.event_id, "wait"));
  });

  test("budget-delayed snapshots require fresh native observation without dropping outcomes or human input", async () => {
    const store = new ContinuousLifeStore(db);
    const old = Date.now() - 301_000;
    const stale = { ...event(), kind: "quest.snapshot", audience: "self" as const,
      source: { ...event().source, boot_id: "boot-2" }, occurred_at_ms: old, observed_at_ms: old };
    await store.ingest(stale);
    // Exercise the persisted budget state without spending or resetting money.
    await db.query(`UPDATE soul_event_inbox SET state='deferred',degradation_code='daily_model_budget_exhausted',
      not_before=TIMESTAMPADD(DAY,1,NOW(3)) WHERE event_id=?`, [stale.event_id]);
    expect(await store.claim("stale-snapshot", 1)).toBeNull();
    const [retired] = await db.query<any[]>("SELECT state,degradation_code,attempts FROM soul_event_inbox WHERE event_id=?", [stale.event_id]);
    expect(retired[0]).toMatchObject({ state: "considered", degradation_code: "native_snapshot_stale", attempts: 0 });
    const [retained] = await db.query<any[]>("SELECT COUNT(*) n FROM soul_life_event WHERE event_id=?", [stale.event_id]);
    expect(Number(retained[0].n)).toBe(1);
    const fresh = { ...stale, event_id: crypto.randomUUID(), dedupe_key: `snapshot:${crypto.randomUUID()}`,
      occurred_at_ms: Date.now(), observed_at_ms: Date.now() };
    await store.ingest(fresh);
    const freshClaim = await new ContinuousLifeStore(db).claim("fresh-snapshot", 1);
    expect(freshClaim?.event.event_id).toBe(fresh.event_id);
    await store.commit(freshClaim!, decision(fresh.event_id, "wait"));
    for (const kind of ["quest.completed", "human.message"]) {
      const preserved = { ...stale, event_id: crypto.randomUUID(), dedupe_key: `retained:${crypto.randomUUID()}`, kind,
        source: { ...stale.source, kind: kind === "human.message" ? "human" as const : "native" as const } };
      await store.ingest(preserved);
      const claim = await new ContinuousLifeStore(db).claim("durable-evidence", 1);
      expect(claim?.event.event_id).toBe(preserved.event_id);
      if (kind === "quest.completed") {
        expect(claim?.event.payload.available_adapters).toEqual([]);
        expect(claim?.event.payload.eligible_target_ids).toEqual([]);
      }
      await store.commit(claim!, decision(preserved.event_id, "wait"));
    }
  });

  test("a deferred old-boot snapshot cannot be appraised after budget reset", async () => {
    const store = new ContinuousLifeStore(db);
    const stale = { ...event(), kind: "quest.snapshot", audience: "self" as const };
    await store.ingest(stale);
    await db.query("UPDATE soul_event_inbox SET state='deferred' WHERE event_id=?", [stale.event_id]);
    expect(await store.claim("old-boot-deferred", 1)).toBeNull();
    const [rows] = await db.query<any[]>("SELECT state,degradation_code,attempts FROM soul_event_inbox WHERE event_id=?", [stale.event_id]);
    expect(rows[0]).toMatchObject({ state: "considered", degradation_code: "native_boot_stale", attempts: 0 });
  });

  test("quest pickup reassessment preserves the exact active lease and cannot certify completion", async () => {
    await db.query(`INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone)
      VALUES(4,4,4,'PickupFixture','{}','alliance','fixture')`);
    const store = new ContinuousLifeStore(db);
    const observed = { ...event(crypto.randomUUID(), 4), kind: "quest.snapshot", audience: "self" as const,
      source: { kind: "native" as const, identity: "worldserver.quest", boot_id: "boot-2" } };
    await store.ingest(observed);
    const planned = decision(observed.event_id);
    await store.commit((await store.claim("pickup-fixture", 4))!, planned);
    const leaseId = crypto.randomUUID(), activityId = planned.activity!.activity_id;
    await db.query(`INSERT INTO soul_activity_execution_lease(lease_id,activity_id,activity_version,decision_id,
      soul_id,adapter,target_id,boot_id,character_guid,actor_generation,state,expires_at)
      VALUES(?,?,1,?,4,'quest',45,'boot-2',104,1,'issued',TIMESTAMPADD(MINUTE,5,NOW(3)))`,
    [leaseId, activityId, planned.decision_id]);
    await db.query("UPDATE soul_activity_plan SET state='active' WHERE activity_id=?", [activityId]);
    const [before] = await db.query<any[]>("SELECT expires_at FROM soul_activity_execution_lease WHERE lease_id=?", [leaseId]);
    const accepted = { ...observed, event_id: crypto.randomUUID(), dedupe_key: `accepted:${leaseId}`,
      kind: "quest.accepted", payload: { quest_id: 45, execution_lease_id: leaseId,
        activity_id: activityId, activity_version: 1, eligible_target_ids: [45], available_adapters: ["quest"],
        eligible_quests: [{ id: 45, title: "Newly accepted quest", stage: "objectives_incomplete" }] } };
    await store.ingest(accepted);
    expect((await store.ingest(accepted)).duplicate).toBe(true);
    const claim = (await new ContinuousLifeStore(db).claim("pickup-reassessment", 4))!;
    expect(claim.awareness.current_activity).toMatchObject({ activity_id: activityId, state: "active" });
    const continuation = lifeJudgment(claim, crypto.randomUUID(), crypto.randomUUID())!.candidates.continue!.value!;
    expect(continuation.activity).toBeNull();
    expect((await store.commit(claim, continuation, { model: "jev-1.13.0" })).committed).toBe(true);
    const [after] = await db.query<any[]>("SELECT state,expires_at,terminal_event_id FROM soul_activity_execution_lease WHERE lease_id=?", [leaseId]);
    expect(after[0]).toMatchObject({ state: "issued", terminal_event_id: null, expires_at: before[0].expires_at });
    const [plans] = await db.query<any[]>("SELECT activity_id,state FROM soul_activity_plan WHERE soul_id=4");
    expect(plans).toEqual([{ activity_id: activityId, state: "active" }]);
    await db.query(`INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class,level)
      VALUES(4,104,4,1,1,20)`);
    expect((await store.listQuestExecutionRevocations('boot-2')).filter(r => r.soul_id===4)).toEqual([]);
    const reconsider = { ...observed, event_id: crypto.randomUUID(), dedupe_key: crypto.randomUUID() };
    await store.ingest(reconsider);
    const cancellation = { ...continuation, decision_id: crypto.randomUUID(), disposition: 'cancel' as const,
      evidence: [reconsider.event_id], motivation: { change: 'retain' as const, evidence: [reconsider.event_id] } };
    await store.commit((await store.claim('cancel-pickup',4))!,cancellation);
    const revocations=(await new ContinuousLifeStore(db).listQuestExecutionRevocations('boot-2')).filter(r=>r.soul_id===4);
    expect(revocations).toHaveLength(1);
    expect(revocations[0]).toMatchObject({lease_id:leaseId,activity_id:activityId,target_id:45,
      character_guid:104,actor_generation:1,accept_quest:false});
    expect(await store.listQuestExecutionRevocations('wrong-boot')).toEqual([]);
    const [unconfirmed]=await db.query<any[]>('SELECT state,terminal_event_id FROM soul_activity_execution_lease WHERE lease_id=?',[leaseId]);
    expect(unconfirmed[0]).toEqual({state:'issued',terminal_event_id:null});
    const stopped={...accepted,event_id:crypto.randomUUID(),dedupe_key:`revoked:${leaseId}`,kind:'quest.execution.failed',
      payload:{...accepted.payload,reason:'soul_plan_revoked',native_admission_status:'revoked'}};
    await store.ingest(stopped);
    expect((await store.listQuestExecutionRevocations('boot-2')).filter(r=>r.soul_id===4)).toEqual([]);
    const [settled]=await db.query<any[]>('SELECT state,terminal_event_id FROM soul_activity_execution_lease WHERE lease_id=?',[leaseId]);
    expect(settled[0]).toEqual({state:'failed',terminal_event_id:stopped.event_id});
    const [cancelled]=await db.query<any[]>('SELECT state FROM soul_activity_plan WHERE activity_id=?',[activityId]);
    expect(cancelled[0].state).toBe('cancelled');
  });

  test("retired snapshots retain scheduling history so unseen souls precede repeat observations", async () => {
    const boot = crypto.randomUUID();
    const [[prior]] = await db.query<any[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1");
    await db.query("CREATE TABLE bootstrap_characters (guid BIGINT UNSIGNED PRIMARY KEY,online TINYINT NOT NULL)");
    await db.query("UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1", [boot]);
    const store = new ContinuousLifeStore(db);
    // The production query is exercised against isolated character fixtures;
    // no realm character or online status is changed by this test.
    const bootstrap = new ContinuousLifeStore({ execute: (sql: string, args: string[]) =>
      db.execute(sql.replace("acore_characters.characters", "bootstrap_characters"), args) } as never);
    try {
      const now = Date.now();
      for (let i = 1; i <= 22; i++) {
        const soulId = 1000 + i, guid = 2000 + i;
        await db.query(`INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone)
          VALUES(?,?,1,?,'{}','alliance','fixture')`, [soulId, guid, `BootstrapFixture${i}`]);
        await db.query(`INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class,level)
          VALUES(?,?,1,1,1,20)`, [soulId, guid]);
        await db.query("INSERT INTO bootstrap_characters(guid,online) VALUES(?,1)", [guid]);
        if (i <= 20) {
          await store.ingest({ ...event(crypto.randomUUID(), soulId),
            source: { kind: "native", identity: "worldserver.quest", boot_id: boot },
            kind: "quest.snapshot", audience: "self", occurred_at_ms: now - 301_000 - i * 1000,
            observed_at_ms: now - 301_000 - i * 1000 });
        }
      }
      // Growing history and another boot must not change current-boot fairness.
      // The real indexed query must return the newest matching observation,
      // not the first index row or a timestamp from another native lifetime.
      for (let i = 0; i < 64; i++) {
        const at = now - 600_000 - i * 1000;
        await store.ingest({ ...event(crypto.randomUUID(), 1001),
          source: { kind: "native", identity: "worldserver.quest", boot_id: boot },
          kind: "quest.snapshot", audience: "self", occurred_at_ms: at, observed_at_ms: at });
      }
      await store.ingest({ ...event(crypto.randomUUID(), 1020),
        source: { kind: "native", identity: "worldserver.quest", boot_id: crypto.randomUUID() },
        kind: "quest.snapshot", audience: "self" });
      expect(await store.claim("retire-stale-fixtures", 1001)).toBeNull();
      const page = await bootstrap.listQuestBootstrapCandidates(boot);
      expect(page).toHaveLength(20);
      expect(page.slice(0, 3).map(row => row.soul_id)).toEqual([1021, 1022, 1020]);
      const prioritized = await bootstrap.listQuestBootstrapCandidates(boot, [1022]);
      expect(prioritized[0]?.soul_id).toBe(1022);
      await store.ingest({ ...event(crypto.randomUUID(), 1021),
        source: { kind: "native", identity: "worldserver.quest", boot_id: boot },
        kind: "quest.snapshot", audience: "self" });
      const next = await bootstrap.listQuestBootstrapCandidates(boot);
      expect(next[0]?.soul_id).toBe(1022);
      expect(next.some(row => row.soul_id === 1021)).toBe(false);
      // Existence-only selection must still block every outstanding delivery,
      // including durable outcomes and dead letters, even with retired snapshots.
      const outstanding = { ...event(crypto.randomUUID(), 1020), audience: "self" as const,
        source: { kind: "native" as const, identity: "worldserver.quest", boot_id: boot } };
      await store.ingest(outstanding);
      for (const state of ["pending", "deferred", "degraded", "claimed", "dead_letter"]) {
        await db.query("UPDATE soul_event_inbox SET state=? WHERE event_id=?", [state, outstanding.event_id]);
        expect((await bootstrap.listQuestBootstrapCandidates(boot)).some(row => row.soul_id === 1020)).toBe(false);
      }
      await db.query("UPDATE soul_event_inbox SET state='considered' WHERE event_id=?", [outstanding.event_id]);
      expect((await bootstrap.listQuestBootstrapCandidates(boot)).some(row => row.soul_id === 1020)).toBe(true);
    } finally {
      await db.query("UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1", [prior.boot_id]);
    }
  });
  test("gathering plan, bounded lease, real custody receipt and reassessment are atomic in MySQL", async () => {
    const gatheringNode = { node_guid: 9, spawn_id: 15, entry: 1731, map_id: 0, phase_mask: 1, actor_phase_mask: 1,
      native_generation: 7, skill_id: 186 as const, required_skill: 1, skill_value: 75, spell_id: 2575 as const,
      distance_yards: 30, execution_available: true, inventory_capacity_verified: false as const, evidence_source: "native_gathering_node" as const };
    await db.query(`INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone)
      VALUES(5,5,5,'GatheringFixture','{}','alliance','fixture')`);
    await db.query(`INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class,level) VALUES(5,105,5,1,1,20)`);
    const [[runtime]] = await db.query<any[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1");
    const originalBoot = runtime.boot_id;
    runtime.boot_id = crypto.randomUUID();
    await db.query('UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1', [runtime.boot_id]);
    try {
    const store = new ContinuousLifeStore(db);
    const observation = { ...event(crypto.randomUUID(), 5), source: { kind: "native" as const, identity: "worldserver.quest", boot_id: runtime.boot_id },
      kind: "quest.snapshot", audience: "self" as const,
      payload: { gathering_observations: [gatheringNode], available_adapters: ["gather"] } };
    await store.ingest(observation);
    const claim = await store.claim("gathering-fixture", 5);
    // Initial motivation belongs to Luna. Only a later fresh solo opportunity
    // can be selected by JEV, through the same actual transaction/lease path.
    await store.commit(claim!,decision(observation.event_id,"wait"),{model:"gpt-5.6-luna"});
    const fresh={...observation,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),
      occurred_at_ms:Date.now(),observed_at_ms:Date.now(),payload:{...observation.payload,
        recovery:{map_id:0,instance_id:0,generation:1,native_generation:7,home_map_id:0,
          in_dungeon:false,grouped:false,can_return_home:false,at_home:true},
        quest_execution_constraints:{lease_window_ms:300000,reward_route_same_map_only:true,
          native_path_required:true,recovery_teleport_allowed:false}}};
    await store.ingest(fresh);
    const freshClaim=await store.claim("gathering-jev-fixture",5);
    const plan=lifeJudgment(freshClaim!,crypto.randomUUID(),crypto.randomUUID())!.candidates.gather_15!.value!;
    expect(plan.motivation.change).toBe("retain");
    expect((await store.commit(freshClaim!,plan,{model:JEV_MODEL})).committed).toBe(true);
    const input = { soul_id: 5, character_guid: 105, actor_generation: 1, boot_id: runtime.boot_id, gathering: gatheringNode };
    await expect(store.claimQuestExecution({ ...input, gathering: { ...gatheringNode, native_generation: 8 } })).rejects.toThrow("execution_target_stale");
    const lease = await store.claimQuestExecution(input);
    expect(lease.adapter).toBe("gather");
    expect(lease.expires_at_ms - Date.now()).toBeLessThanOrEqual(120000);
    await expect(store.claimQuestExecution(input)).rejects.toThrow("execution_unavailable"); // An active attempt is not reissued.
    const receipt = { lease_id: lease.lease_id, phase: "completed", reason: "native_resource_inventory_acquisition", node_guid: 9,
      spawn_id: 15, entry: 1731, map_id: 0, actor_phase_mask: 1, native_generation: 7, expires_at_ms: lease.expires_at_ms,
      acquired: [{ item_id: 2770, quantity: 2, item_guid: "80000000000000001", acquired_at_ms: Date.now(), in_inventory: true }],
      evidence_source: "native_resource_inventory_acquisition" };
    const terminal = { ...observation, event_id: crypto.randomUUID(), dedupe_key: `gathering:${lease.lease_id}:terminal`, kind: "gathering.completed",
      occurred_at_ms: Date.now(), observed_at_ms: Date.now(), payload: { resource_spawn_id: 15, execution_lease_id: lease.lease_id,
        activity_id: lease.activity_id, activity_version: lease.activity_version, gathering_receipt: receipt, available_adapters: [],
        native_admission_status: 'admitted', evidence_source: 'native_resource_inventory_acquisition' } };
    await expect(store.ingest({ ...terminal, payload: { ...terminal.payload, gathering_receipt: { ...receipt, native_generation: 8 } } }))
      .rejects.toThrow("gathering_receipt_scope_mismatch");
    await store.ingest(terminal); await store.ingest(terminal);
    const history = await readExecutionExperience(db, 5, { bootId: "later-boot", generation: 2 });
    expect(history.attempts[0]?.native_outcome?.state).toBe("completed");
    expect(history.attempts[0]?.same_session_as_trigger).toBe(false);
    expect(history.attempts[0]?.gathering_acquisition).toMatchObject({current_inventory_verified:false,
      items:[{item_id:2770,quantity:2}]});
    const reflection = await store.claim("gathering-reflection", 5);
    expect(reflection?.event.event_id).toBe(terminal.event_id);
    await store.commit(reflection!, decision(terminal.event_id, "wait"), { model: "gpt-5.6-luna" });
    const [[outcome]] = await db.query<any[]>(`SELECT l.state,(SELECT COUNT(*) FROM soul_event_inbox WHERE event_id=?) deliveries,
      (SELECT COUNT(*) FROM soul_life_decision WHERE trigger_event_id=? AND state='committed') reassessed
      FROM soul_activity_execution_lease l WHERE lease_id=?`, [terminal.event_id, terminal.event_id, lease.lease_id]);
    expect(outcome).toMatchObject({ state: "completed", deliveries: 1, reassessed: 1 });
    const window = { fromMs: observation.occurred_at_ms - 1000, toMs: Date.now() + 1000,
      bootId: runtime.boot_id, cohort: Array.from({ length: 100 }, (_, i) => i + 1) };
    expect(await inspectGatheringLifecycles(db, window)).toMatchObject({ lifecycle_certified: true,
      joined_reassessed_lifecycles: 1, native_inventory_acquisitions: 1, acquired_item_units: 2,
      own_luna_reassessments: 1, rejected_witnesses: 0 });
    await db.query("UPDATE soul_life_decision SET model='gpt-6-luna:decisions' WHERE trigger_event_id=?", [terminal.event_id]);
    expect((await inspectGatheringLifecycles(db, window)).lifecycle_certified).toBe(false);
    await db.query("UPDATE soul_life_decision SET model='gpt-5.6-luna' WHERE trigger_event_id=?", [terminal.event_id]);
    expect((await inspectGatheringLifecycles(db, { ...window, bootId: crypto.randomUUID() })).committed_scoped_leases).toBe(0);
    } finally {
      await db.query('UPDATE soul_native_runtime SET boot_id=? WHERE singleton=1', [originalBoot]);
    }
  });

  test("duel terminal receipt and appraisal delivery are atomic and replay-safe in MySQL", async () => {
    const route = createDuelRoute(() => db, () => true);
    const identity = { intent_id: crypto.randomUUID(), character_guid: 101, player_guid: 301 };
    const post = (path: string, state?: string) => route.request(path, { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...identity, ...(state ? { state } : {}) }) });
    expect((await post("/claim")).status).toBe(200);
    for (const state of ["requested", "started", "completed", "completed"]) {
      expect((await post("/receipt", state)).status).toBe(200);
    }
    const [[row]] = await db.query<any[]>(`SELECT c.state,
      (SELECT COUNT(*) FROM soul_life_event e WHERE e.source_identity='authority.duel'
       AND e.source_boot_id=c.intent_id) events,
      (SELECT COUNT(*) FROM soul_event_inbox i JOIN soul_life_event e ON e.event_id=i.event_id
       WHERE i.soul_id=c.soul_id AND e.source_identity='authority.duel' AND e.source_boot_id=c.intent_id) deliveries,
      (SELECT COUNT(*) FROM memory WHERE player_guid=301 AND soul_id=c.soul_id) memories
      FROM soul_duel_commitment c WHERE c.intent_id=?`, [identity.intent_id]);
    expect(row).toMatchObject({ state: "completed", events: 1, deliveries: 1, memories: 1 });
  });

  test("failed duel inbox insertion rolls back the real receipt and private memory", async () => {
    const route = createDuelRoute(() => db, () => true);
    const identity = { intent_id: crypto.randomUUID(), character_guid: 102, player_guid: 302 };
    const post = (path: string, state?: string) => route.request(path, { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...identity, ...(state ? { state } : {}) }) });
    expect((await post("/claim")).status).toBe(200);
    await post("/receipt", "requested"); await post("/receipt", "started");
    // Fault injection is confined to the disposable fixture schema, never the realm.
    await db.query(`CREATE TRIGGER duel_fixture_inbox_failure BEFORE INSERT ON soul_event_inbox
      FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture inbox failure'`);
    try {
      expect((await post("/receipt", "completed")).status).toBe(500);
      const [[row]] = await db.query<any[]>(`SELECT c.state,
        (SELECT COUNT(*) FROM soul_life_event e WHERE e.source_identity='authority.duel'
         AND e.source_boot_id=c.intent_id) events,
        (SELECT COUNT(*) FROM memory WHERE player_guid=302 AND soul_id=c.soul_id) memories
        FROM soul_duel_commitment c WHERE c.intent_id=?`, [identity.intent_id]);
      expect(row).toMatchObject({ state: "started", events: 0, memories: 0 });
    } finally {
      await db.query("DROP TRIGGER duel_fixture_inbox_failure");
    }
    expect((await post("/receipt", "completed")).status).toBe(200);
  });

  test("five independent encounter approvals persist without permission and recover on actor replacement and restart", async () => {
    const bootId=crypto.randomUUID(), store=new ContinuousLifeStore(db), now=Date.now();
    await db.query("UPDATE soul_native_runtime SET boot_id=?,started_ms=? WHERE singleton=1",[bootId,now]);
    const roster=[151,152,153,154,155], souls=[51,52,53,54,55];
    const roles=["tank","healer","damage","damage","damage"];
    const observations=roles.map((role,i)=>({instance:{character_guid:roster[i]!,native_generation:41+i,
      actor_generation:1,dungeon_id:6,map_id:36,instance_id:44,group_guid:55,actor_phase_mask:1,
      member_character_guids:roster,native_role:role,alive:true,in_combat:false,
      encounter_authority_available:false,gameplay_completion_observed:false,evidence_source:"native_dungeon_instance_membership"},
      target:{guid:"f130000284000064",entry:644,phase_mask:1,distance_yards:12,alive:true,hostile:true,
        attackable:true,evidence_source:"native_dungeon_hostile_creature"}}));
    const offer=DungeonEncounterOfferSchema.parse({encounter_id:crypto.randomUUID(),boot_id:bootId,
      window_start_ms:now-1,expires_at_ms:now+119999,members:observations.map((observation,i)=>
        ({soul_id:souls[i]!,observation})),execution_available:false,evidence_source:"persisted_native_encounter_roster"});
    const origins: ReturnType<typeof SoulLifeEventSchema.parse>[]=[];
    for(let i=0;i<5;i++) {
      const id=souls[i]!;
      await db.query(`INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone)
        VALUES(?,?,1,?,'{}','alliance','fixture')`,[id,id,`EncounterFixture${id}`]);
      await db.query(`INSERT INTO soul_playerbot(soul_id,character_guid,account_id,race,class,level)
        VALUES(?,?,?,1,1,20)`,[id,roster[i],id]);
      const origin=SoulLifeEventSchema.parse({...event(crypto.randomUUID(),id),source:{kind:"native",identity:"worldserver.quest",boot_id:bootId},
        kind:"quest.snapshot",audience:"self",payload:{dungeon_encounter_observation:observations[i],
          dungeon_encounter_offer:offer,available_adapters:["dungeon_encounter"]}});
      origins.push(origin); await store.ingest(origin);
      const claimed=await store.claim("encounter-fixture",id);
      const plan=SoulLifeDecisionSchema.parse({...decision(origin.event_id),activity:{activity_id:crypto.randomUUID(),
        adapter:"dungeon_encounter",purpose:"One independently approved creature encounter",
        scope:{objective:"Exact native target only",target_ids:[644],participant_soul_ids:souls.filter(n=>n!==id),
          item_id:null,quantity:null,max_price_copper:null,constraints:dungeonEncounterConstraints(offer)},
        review_after_ms:5000,expires_after_ms:60000}});
      await expect(store.commit(claimed!,plan,{model:JEV_MODEL})).rejects.toThrow("dungeon_encounter_requires_independent_luna");
      expect((await store.commit(claimed!,plan,{model:"gpt-5.6-luna"})).committed).toBe(true);
    }
    const [rows]=await db.query<any[]>(`SELECT a.soul_id,a.activity_id,a.version,a.state,d.model,d.result_json,
      UNIX_TIMESTAMP(d.committed_at)*1000 committed_ms,UNIX_TIMESTAMP(a.expires_at)*1000 expiry_ms
      FROM soul_activity_plan a JOIN soul_life_decision d ON d.decision_id=a.parent_decision_id
      WHERE a.soul_id IN (?) AND a.adapter='dungeon_encounter' ORDER BY a.soul_id`,[souls]);
    expect(rows.length).toBe(5);
    const approvals: DungeonConsent[]=rows.map((r,i)=>({soulId:Number(r.soul_id),activityId:r.activity_id,
      activityVersion:Number(r.version),state:r.state,model:r.model,event:origins[i]!,
      decision:SoulLifeDecisionSchema.parse(typeof r.result_json==='string'?JSON.parse(r.result_json):r.result_json),
      committedAtMs:Number(r.committed_ms),expiresAtMs:Math.min(Number(r.expiry_ms),Number(r.committed_ms)+60000)}));
    const fresh=origins.map(e=>({...e,occurred_at_ms:Date.now(),observed_at_ms:Date.now()}));
    expect(validateDungeonEncounterConsentSet({approvals,fresh,bootId,nowMs:Date.now(),
      cohort:new Set(Array.from({length:100},(_,i)=>i+1))}).executionAvailable).toBe(false);
    const [[leases]]=await db.query<any[]>("SELECT COUNT(*) n FROM soul_activity_execution_lease WHERE soul_id IN (?)",[souls]);
    expect(Number(leases.n)).toBe(0); // Committed consent is never native permission.
    const replacement={...origins[0]!,event_id:crypto.randomUUID(),dedupe_key:crypto.randomUUID(),actor_generation:2,
      occurred_at_ms:Date.now(),observed_at_ms:Date.now(),payload:{...origins[0]!.payload,
        dungeon_encounter_observation:{...observations[0],instance:{...observations[0]!.instance,actor_generation:2,native_generation:99}}}};
    await store.ingest(replacement);
    const [[old]]=await db.query<any[]>("SELECT state FROM soul_activity_plan WHERE activity_id=?",[approvals[0]!.activityId]);
    expect(old.state).toBe("expired");
    await db.query("UPDATE soul_native_runtime SET boot_id=?,started_ms=? WHERE singleton=1",[crypto.randomUUID(),Date.now()]);
    await store.claim("encounter-restart",souls[1]);
    const [remaining]=await db.query<any[]>("SELECT state FROM soul_activity_plan WHERE soul_id IN (?) AND adapter='dungeon_encounter'",[souls]);
    expect(remaining.every(r=>r.state==='expired')).toBe(true);
    const [lives]=await db.query<any[]>("SELECT active_activity_id FROM soul_life_state WHERE soul_id IN (?)",[souls]);
    expect(lives.every(r=>r.active_activity_id===null)).toBe(true);
  });
});
