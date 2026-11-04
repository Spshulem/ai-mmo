import "../test-env.ts";
import { describe, expect, test } from "bun:test";
import { zodResponseFormat } from "openai/helpers/zod";
import {
  SoulLifeEventSchema,
  SoulLifeDecisionSchema,
  lifeDigest,
  shouldReconsiderRefusal,
  validateDecisionForEvent,
  validateDecisionCapabilities,
  offeredLifeAdapters,
  refusalOpportunity,
  lifeEventAdmission,
} from "./continuous-life.ts";
import { appraiseNextLifeEvent, hydrateNativeQuestTargets, lifeRetryDelayMs } from "./continuous-life-route.ts";
import { ModelBudgetExceededError } from "../model-budget.ts";
import { ContinuousLifeStore } from "./continuous-life-store.ts";

const event = SoulLifeEventSchema.parse({
  event_id: "00000000-0000-4000-8000-000000000001",
  soul_id: 7,
  source: { kind: "native", identity: "worldserver", boot_id: "boot-1" },
  dedupe_key: "quest:44:completed:7",
  kind: "quest.completed",
  actor_soul_id: 7,
  actor_generation: 2,
  occurred_at_ms: 100,
  observed_at_ms: 101,
  audience: "self",
  authority: "observed",
  payload_version: 1,
  payload: { quest_id: 44, eligible_target_ids: [45, 46], available_adapters: ["quest", "not-real"] },
});

function decision(overrides: Record<string, unknown> = {}) {
  return {
    decision_id: "00000000-0000-4000-8000-000000000002",
    disposition: "commit",
    motivation: { change: "retain", evidence: [event.event_id] },
    relationships: [],
    activity: {
      activity_id: "00000000-0000-4000-8000-000000000003",
      purpose: "Try the next nearby quest because I am enjoying this story.",
      adapter: "quest",
      scope: { objective: "Continue quest 45.", target_ids: [45], participant_soul_ids: [],
        item_id: null, quantity: null, max_price_copper: null, constraints: ["Do not abandon the active quest."] },
      review_after_ms: 60_000,
      expires_after_ms: 900_000,
    },
    speech: null,
    attention: { routine_event_kinds: ["combat.tick"], review_after_ms: 60_000 },
    rationale: "The completed quest was enjoyable, so I want one nearby continuation.",
    evidence: [event.event_id],
    ...overrides,
  };
}

describe("continuous soul life contracts", () => {
  test("budget exhaustion defers the exact claim without using the failure retry path", async () => {
    let deferred = 0;
    const token = crypto.randomUUID();
    const store = { claim: async () => ({ inbox_id: 42, claim_token: token, event,
      expected_motivation_version: 0, awareness: { self_assessment_required: true } }),
      deferForBudget: async (id: number, claimToken: string) => {
        expect([id, claimToken]).toEqual([42, token]); deferred++; return true;
      },
      degrade: async () => { throw new Error("budget must not consume a failure retry"); },
      commit: async () => { throw new Error("budget cannot grant permission"); },
    } as unknown as ContinuousLifeStore;
    const exhausted = new ModelBudgetExceededError(10);
    await expect(appraiseNextLifeEvent(store, (async () => { throw exhausted; }) as never, "fixture")).rejects.toBe(exhausted);
    expect(deferred).toBe(1);
  });

  test("budget wait reaches the next UTC day while model failures retain short backoff", () => {
    const exhausted = new ModelBudgetExceededError(10);
    const now = Date.parse("2026-09-20T18:00:00Z");
    expect(lifeRetryDelayMs(exhausted, 60_000, now)).toBe(6 * 60 * 60 * 1000 + 1000);
    expect(lifeRetryDelayMs(exhausted, 60_000, Date.parse("2026-09-20T23:59:59.500Z"))).toBe(1500);
    expect(lifeRetryDelayMs(new Error("model unavailable"), 60_000, now)).toBe(60_000);
  });

  test("events reject temporal and private-self provenance contradictions", () => {
    expect(SoulLifeEventSchema.safeParse({ ...event, observed_at_ms: 99 }).success).toBe(false);
    expect(SoulLifeEventSchema.safeParse({ ...event, audience: "private" }).success).toBe(false);
    expect(SoulLifeEventSchema.safeParse({ ...event, soul_id: 8 }).success).toBe(false);
    expect(SoulLifeEventSchema.safeParse({ ...event, payload: { claim: "untrusted" }, authority: "claimed" }).success).toBe(true);
  });

  test("commit requires a finite bounded activity while wait may preserve inactivity", () => {
    expect(SoulLifeDecisionSchema.safeParse(decision()).success).toBe(true);
    expect(SoulLifeDecisionSchema.safeParse(decision({ activity: null })).success).toBe(false);
    expect(SoulLifeDecisionSchema.safeParse(decision({ disposition: "wait", activity: null })).success).toBe(true);
    expect(SoulLifeDecisionSchema.safeParse(decision({
      activity: { ...(decision().activity as object), review_after_ms: 901_000, expires_after_ms: 900_000 },
    })).success).toBe(false);
  });

  test("the trigger must be cited and relationship revisions stay directional", () => {
    expect(validateDecisionForEvent(decision(), event).disposition).toBe("commit");
    expect(() => validateDecisionForEvent(decision({ evidence: ["00000000-0000-4000-8000-000000000099"] }), event)).toThrow("trigger_event_not_cited");
    expect(() => validateDecisionForEvent(decision({ relationships: [{
      counterpart_soul_id: 7, affinity: 0, trust: 0, confidence: 0.5,
      beliefs: ["I saw them finish a quest."], conflicts: [], evidence: [event.event_id],
    }] }), event)).toThrow("self_relationship_forbidden");
    const duelEvent = { ...event, payload: { ...event.payload, duel_observations: [{ peer_soul_id: 19 }],
      dungeon_encounter_offer: { members: [{ soul_id: 7 }, { soul_id: 21 }] } } };
    expect(validateDecisionForEvent(decision({ relationships: [{
      counterpart_soul_id: 19, affinity: 0.2, trust: 0.1, confidence: 0.6,
      beliefs: ["They are a nearby duel peer."], conflicts: [], evidence: [event.event_id],
    }, {
      counterpart_soul_id: 21, affinity: 0.3, trust: 0.2, confidence: 0.7,
      beliefs: ["They are in my dungeon encounter roster."], conflicts: [], evidence: [event.event_id],
    }] }), duelEvent).relationships).toHaveLength(2);
    expect(() => validateDecisionForEvent(decision({ relationships: [{
      counterpart_soul_id: 20, affinity: 0.2, trust: 0.1, confidence: 0.6,
      beliefs: ["Unobserved peer."], conflicts: [], evidence: [event.event_id],
    }] }), duelEvent)).toThrow("relationship_target_not_observed");
  });

  test("continuing the active quest on quest.accepted succeeds before persisted quest-log flush", () => {
    const activityId = "00000000-0000-4000-8000-000000000003";
    const accepted = { ...event, kind: "quest.accepted",
      source: { kind: "native" as const, identity: "worldserver.quest", boot_id: "boot-1" },
      payload: { quest_id: 45, activity_id: activityId, eligible_target_ids: [], available_adapters: [] } };
    const continued = validateDecisionForEvent(decision({ disposition: "continue" }), accepted);
    expect(() => validateDecisionCapabilities(continued, accepted)).not.toThrow();
    expect(() => validateDecisionCapabilities({ ...continued, disposition: "commit" }, accepted))
      .toThrow("activity_adapter_not_offered");
  });

  test("only server-observed native capabilities can become executable activities", () => {
    const parsed = validateDecisionForEvent(decision(), event);
    expect(offeredLifeAdapters(event)).toEqual(["quest"]);
    expect(() => validateDecisionCapabilities(parsed, event)).not.toThrow();
    expect(() => validateDecisionCapabilities({ ...parsed, activity: { ...parsed.activity!, adapter: "duel" } }, event))
      .toThrow("activity_adapter_not_offered");
    expect(() => validateDecisionCapabilities({ ...parsed, activity: {
      ...parsed.activity!, scope: { ...parsed.activity!.scope, target_ids: [] },
    } }, event)).toThrow("quest_requires_exactly_one_target");
    expect(() => validateDecisionCapabilities({ ...parsed, activity: {
      ...parsed.activity!, scope: { ...parsed.activity!.scope, target_ids: [45, 46] },
    } }, event)).toThrow("quest_requires_exactly_one_target");
    expect(() => validateDecisionCapabilities({ ...parsed, activity: {
      ...parsed.activity!, scope: { ...parsed.activity!.scope, target_ids: [999] },
    } }, event)).toThrow("quest_target_not_offered");
    expect(offeredLifeAdapters({ ...event, source: { ...event.source, kind: "human" }, authority: "claimed" })).toEqual([]);
  });

  test("native quest capabilities are hydrated from the current boot and mapped body", async () => {
    let query = "", parameters: unknown[] = [];
    const db = { execute: async (sql: string, args: unknown[]) => {
      query = sql; parameters = args;
      return [[{ quest: 46 }, { quest: 45 }, { quest: 46 }], []];
    } } as never;
    const hydrated = await hydrateNativeQuestTargets(db, {
      ...event,
      source: { kind: "native", identity: "worldserver.quest", boot_id: "boot-1" },
      payload: { quest_id: 44, eligible_target_ids: [], available_adapters: [] },
    });
    expect(query).toContain("soul_native_runtime r ON r.singleton=1 AND r.boot_id=?");
    expect(parameters).toEqual(["boot-1", 7]);
    expect(hydrated.payload.eligible_target_ids).toEqual([46, 45]);
    expect(hydrated.payload.available_adapters).toEqual(["quest"]);
    const snapshot = await hydrateNativeQuestTargets(db, {
      ...event, kind: "quest.snapshot",
      source: { kind: "native", identity: "worldserver.quest", boot_id: "boot-1" },
      payload: { eligible_target_ids: [], available_adapters: [] },
    });
    expect(snapshot.payload.eligible_target_ids).toEqual([46, 45]);
  });

  test("hydration exposes persisted quest stage and partial counters without claiming a reward", async () => {
    const db = { execute: async (sql: string) => {
      if (sql.includes("SELECT p.soul_id")) return [[{ character_level: 55, character_class: 1,
        character_race: 2, character_map: 1, character_zone: 15 }], []];
      expect(sql).toContain("q.status IN (1,3)");
      return [[{ quest: 45, status: 1, title: "Return the supplies", objectives: "Collect supplies",
        itemcount1: 6, RequiredItemCount1: 6, character_map: 1, character_zone: 15, quest_level: 55, reward_distance: 10674.2 },
        { quest: 46, status: 3, title: "Thin the herd", mobcount2: 2, RequiredNpcOrGoCount2: 8, quest_level: 12 }], []];
    } } as never;
    const hydrated = await hydrateNativeQuestTargets(db, { ...event, kind: "quest.snapshot",
      source: { kind: "native", identity: "worldserver.quest", boot_id: "boot-1" } });
    expect(hydrated.payload.eligible_quests).toEqual([
      { id: 45, title: "Return the supplies", objectives: "Collect supplies", stage: "ready_for_turn_in",
        quest_level: 55, minimum_reward_poi_distance_yards: 10674, objective_route_hint: null,
        progress_source: "persisted_quest_log", progress: [{ kind: "item", slot: 1, current: 6, required: 6 }] },
      { id: 46, title: "Thin the herd", objectives: "", stage: "objectives_incomplete",
        quest_level: 12, minimum_reward_poi_distance_yards: null, objective_route_hint: null,
        progress_source: "persisted_quest_log", progress: [{ kind: "creature_or_object", slot: 2, current: 2, required: 8 }] },
    ]);
    expect(hydrated.payload.character_location).toEqual({ map: 1, zone: 15, source: "persisted_character_position" });
    expect(hydrated.payload.character_state).toEqual({ level: 55, class_id: 1, race_id: 2, source: "persisted_character_record" });
    expect(hydrated.payload.quest_execution_constraints).toMatchObject({ lease_window_ms: 300_000,
      native_path_required: true, recovery_teleport_allowed: false, distance_is_lower_bound_not_path_length: true });
  });

  test("quest pickup receives persisted context without fabricating a held quest before persistence", async () => {
    const accepted = { ...event, kind: "quest.accepted",
      source: { kind: "native" as const, identity: "worldserver.quest", boot_id: "boot-1" },
      payload: { quest_id: 45, eligible_target_ids: [], available_adapters: [], acquire_quest_ids: [999] } };
    const queries: string[] = [];
    const held = await hydrateNativeQuestTargets({ execute: async (sql: string) => {
      queries.push(sql);
      return [[{ quest: 45, status: 3, title: "Collect supplies", RequiredItemCount1: 6, itemcount1: 0 }], []];
    } } as never, accepted);
    expect(queries).toHaveLength(2);
    expect(held.kind).toBe("quest.accepted");
    expect(held.payload.available_adapters).toEqual(["quest"]);
    expect(held.payload.eligible_target_ids).toEqual([45]);
    expect(held.payload.eligible_quests).toMatchObject([{ id: 45, stage: "objectives_incomplete",
      progress_source: "persisted_quest_log", progress: [{ current: 0, required: 6 }] }]);
    const unsaved = await hydrateNativeQuestTargets({ execute: async () => [[], []] } as never, accepted);
    expect(unsaved.payload.eligible_target_ids).toEqual([]);
    expect(unsaved.payload.available_adapters).toEqual([]);
    expect(unsaved.kind).toBe("quest.accepted");
  });

  test("an empty quest log retains mapped character facts without minting activities", async () => {
    const snapshot = { ...event, kind: "quest.snapshot",
      source: { kind: "native" as const, identity: "worldserver.quest", boot_id: "boot-1" },
      payload: { character_state: { level: 80 }, character_location: { map: 999, zone: 999 } } };
    let online = true;
    const db = { execute: async (sql: string, params: unknown[]) => {
      if (sql.includes("SELECT p.soul_id")) {
        expect(sql).toContain("r.boot_id=?");
        expect(sql).toContain("c.guid=p.character_guid AND c.online=1");
        expect(params).toEqual(["boot-1", 7]);
        return [online ? [{ character_level: 14, character_class: 5, character_race: 5,
          character_map: 0, character_zone: 85 }] : [], []];
      }
      return [[], []];
    } } as never;
    const observed = await hydrateNativeQuestTargets(db, snapshot);
    expect(observed.payload.character_state).toEqual({ level: 14, class_id: 5, race_id: 5,
      source: "persisted_character_record" });
    expect(observed.payload.character_location).toEqual({ map: 0, zone: 85, source: "persisted_character_position" });
    expect(observed.payload.eligible_target_ids).toEqual([]);
    expect(observed.payload.available_adapters).toEqual([]);
    online = false;
    const unavailable = await hydrateNativeQuestTargets(db, snapshot);
    expect(unavailable.payload.character_state).toBeNull();
    expect(unavailable.payload.character_location).toBeNull();
  });

  test("refusal suppression only trusts versioned native observations", () => {
    const opportunity = { ...event, payload: { ...event.payload, opportunity_fingerprint: "a".repeat(64), evidence_version: 3 } };
    expect(refusalOpportunity(opportunity)).toEqual({ fingerprint: "a".repeat(64), evidenceVersion: 3 });
    expect(refusalOpportunity({ ...opportunity, authority: "claimed" })).toBeNull();
    expect(refusalOpportunity({ ...opportunity, payload: { ...opportunity.payload, evidence_version: -1 } })).toBeNull();
  });

  test("priority is server-owned and consequential events have bounded attention", () => {
    expect(lifeEventAdmission(event)).toEqual({ priority: 220, reviewWithinMs: 30_000 });
    expect(lifeEventAdmission({ ...event, kind: "combat.tick" })).toEqual({ priority: 160, reviewWithinMs: 300_000 });
    expect(lifeEventAdmission({ ...event, source: { kind: "human", identity: "player:3", boot_id: "session:1" }, audience: "private", authority: "claimed" }))
      .toEqual({ priority: 250, reviewWithinMs: 15_000 });
  });

  test("unchanged refusals do not re-spend attention until a relevant version or review changes", () => {
    const prior = { opportunityFingerprint: "same", motivationVersion: 4, evidenceVersion: 8, reconsiderAfterMs: 1_000 };
    expect(shouldReconsiderRefusal(prior, { ...prior }, 999)).toBe(false);
    expect(shouldReconsiderRefusal(prior, { ...prior }, 1_000)).toBe(true);
    expect(shouldReconsiderRefusal(prior, { ...prior, motivationVersion: 5 }, 100)).toBe(true);
    expect(shouldReconsiderRefusal(prior, { ...prior, evidenceVersion: 9 }, 100)).toBe(true);
    expect(shouldReconsiderRefusal(prior, { ...prior, opportunityFingerprint: "new" }, 100)).toBe(true);
  });

  test("canonical hashes dedupe property order but not meaning", () => {
    expect(lifeDigest({ b: { d: 2, c: 1 }, a: 0 })).toBe(lifeDigest({ a: 0, b: { c: 1, d: 2 } }));
    expect(lifeDigest({ a: 0 })).not.toBe(lifeDigest({ a: 1 }));
  });

  test("the model response schema contains no unconstrained dictionaries", () => {
    const responseFormat = zodResponseFormat(SoulLifeDecisionSchema, "continuous_soul_life_decision");
    expect(JSON.stringify(responseFormat)).not.toContain('\"additionalProperties\":{}');
  });

  test("the appraisal worker turns one claimed native event into one attributed commit", async () => {
    let committed: unknown = null;
    const store = {
      claim: async () => ({
        inbox_id: 9,
        claim_token: "00000000-0000-4000-8000-000000000009",
        expected_state_version: 0,
        expected_motivation_version: 0,
        event,
        awareness: { self_assessment_required: true, current_activity: null },
      }),
      commit: async (_claim: unknown, value: unknown, usage: unknown) => {
        committed = { value, usage };
        return { committed: true, stale: false, state_version: 1 };
      },
      degrade: async () => true,
    } as unknown as ContinuousLifeStore;
    const infer = (async (request: { user: string }) => {
      const context = JSON.parse(request.user);
      expect(context.event.event_id).toBe(event.event_id);
      expect(context.offered_adapters).toEqual(["quest"]);
      expect(context.instruction).toContain("motivation.change MUST be revise");
      return { parsed: decision({ motivation: { change: "revise", evidence: [event.event_id], state: {
        aspirations: [{ text: "Choose the next worthwhile adventure.", status: "active", evidence: [event.event_id],
          review_condition: "After the next quest outcome." }],
        concerns: [], preferences: [], uncertainties: [], summary: "I want purposeful quest progress.",
      } } }), tokensIn: 120, tokensOut: 80 };
    }) as never;

    expect(await appraiseNextLifeEvent(store, infer, "fixture-worker")).toEqual({
      committed: true, stale: false, state_version: 1,
    });
    expect((committed as any).value.motivation.change).toBe("revise");
    expect((committed as any).value.decision_id).not.toBe(decision().decision_id);
    expect((committed as any).usage).toEqual({ model: "gpt-5.6-luna", tokens_in: 120, tokens_out: 80 });

    await appraiseNextLifeEvent(store, (async () => ({
      parsed: decision({ disposition: "continue", motivation: { change: "revise", evidence: [event.event_id], state: {
        aspirations: [], concerns: [], preferences: [], uncertainties: [], summary: "Wait for fresh offer.",
      } } }),
      tokensIn: 50, tokensOut: 40,
    })) as never, "fixture-worker");
    expect((committed as any).value.disposition).toBe("continue");
    expect((committed as any).value.activity).toBeNull();
  });

  test("a quest execution lease is issued once from a current single-target plan", async () => {
    const boot = "00000000-0000-4000-8000-000000000010";
    const activity = "00000000-0000-4000-8000-000000000011";
    const decisionId = "00000000-0000-4000-8000-000000000012";
    const statements: string[] = [];
    const connection = {
      beginTransaction: async () => undefined,
      commit: async () => undefined,
      rollback: async () => undefined,
      release: () => undefined,
      execute: async (sql: string, args?: unknown[]) => {
        statements.push(sql);
        if (sql.includes("FROM soul_native_runtime")) return [[{ boot_id: boot }], []];
        if (sql.includes("FROM soul_activity_plan a")) {
          expect(args).toEqual([7, "quest", boot]);
          return [[{
          activity_id: activity, version: 1, parent_decision_id: decisionId,
          scope_json: { target_ids: [45] }, expires_at: new Date(Date.now() + 600_000),
          source_boot_id: boot, actor_generation: 9, character_guid: 101,
          }], []];
        }
        if (sql.includes("acore_characters.character_queststatus")) {
          expect(sql).toContain("status IN (1,3)");
          return [[{ eligible: 1 }], []];
        }
        if (sql.includes("FROM soul_activity_execution_lease WHERE activity_id")) return [[], []];
        if (sql.includes("UNIX_TIMESTAMP(expires_at)")) return [[{ expires_at_ms: Date.now() + 300_000 }], []];
        return [{ affectedRows: 1 }, []];
      },
    };
    const store = new ContinuousLifeStore({ getConnection: async () => connection } as never);
    const lease = await store.claimQuestExecution({ soul_id: 7, boot_id: boot, character_guid: 101, actor_generation: 9 });
    expect(lease).toMatchObject({ activity_id: activity, activity_version: 1, adapter: "quest", target_id: 45 });
    expect(lease.lease_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(statements.some((sql) => sql.includes("INSERT INTO soul_activity_execution_lease"))).toBe(true);
    expect(statements.some((sql) => sql.includes("UPDATE soul_activity_plan SET state='active'"))).toBe(true);
  });

  test("quest bootstrap includes bodies with empty logs for native nearby opportunity discovery", async () => {
    let query = "", parameters: unknown[] = [];
    const store = new ContinuousLifeStore({ execute: async (sql: string, args: unknown[]) => {
      query = sql; parameters = args;
      return [[{ soul_id: 7, character_guid: 101 }], []];
    } } as never);
    expect(await store.listQuestBootstrapCandidates("00000000-0000-4000-8000-000000000010"))
      .toEqual([{ soul_id: 7, character_guid: 101 }]);
    expect(query).not.toContain("JOIN acore_characters.character_queststatus q");
    expect(query).toContain("acore_characters.characters c ON c.guid=p.character_guid AND c.online=1");
    expect(query).not.toContain("soul_native_actor_session");
    expect(query).toContain("NOT EXISTS (SELECT 1 FROM soul_life_event snapshot");
    expect(query).not.toContain("LEFT JOIN soul_life_event snapshot");
    expect(query).toContain("soul_event_inbox pending FORCE INDEX (ix_inbox_due)");
    expect(query).toContain("attention.review_at<=NOW(3)");
    expect(query).toContain("observed FORCE INDEX (ix_life_event_runtime_actor_time)");
    expect(query).toContain("ORDER BY observed.observed_at_ms DESC LIMIT 1) last_snapshot_ms");
    expect(query).not.toContain("MAX(observed.observed_at_ms)");
    expect(query).toContain("observed.source_boot_id=r.boot_id");
    expect(query).toContain("COALESCE(last_snapshot_ms,0),p.soul_id LIMIT 20");
    expect(parameters).toEqual(Array(4).fill("00000000-0000-4000-8000-000000000010"));
    expect(query).toContain("WHERE (current_plan.soul_id IS NULL OR (current_plan.adapter IN ('quest','gather') AND FALSE");
    await store.listQuestBootstrapCandidates("00000000-0000-4000-8000-000000000010", [7, 9, 7]);
    expect(query).toContain("current_plan.adapter IN ('quest','gather') AND p.soul_id IN (?,?)");
    expect(query).toContain("attention.review_at<=NOW(3)");
    expect(query).toContain("recent.observed_at_ms>UNIX_TIMESTAMP(NOW(3))*1000-60000");
    expect(query).toContain("first_snapshot.source_boot_id=r.boot_id");
    expect(query).toContain("WHEN p.soul_id IN (?,?) THEN 1");
    expect(query).toContain("WHEN current_plan.soul_id IS NOT NULL THEN 2 ELSE 3 END bootstrap_priority");
    expect(query).toContain("ORDER BY bootstrap_priority,COALESCE(last_snapshot_ms,0),p.soul_id LIMIT 20");
    expect(query).toContain("current_plan.adapter IN ('quest','gather')");
    expect(query).toContain("AND (attention.review_at<=NOW(3) OR current_plan.review_at<=NOW(3)) THEN -1");
    expect(query).toContain("SELECT DISTINCT a.soul_id,a.adapter,a.review_at FROM soul_activity_plan a FORCE INDEX (ix_activity_executor)");
    expect(query).toContain("native_snapshot_stale')) OR (attention.review_at<=NOW(3) OR current_plan.review_at<=NOW(3))");
    expect(parameters).toEqual([7, 9, 7, 9, 7, 9, ...Array(2).fill("00000000-0000-4000-8000-000000000010"), 7, 9,
      ...Array(2).fill("00000000-0000-4000-8000-000000000010")]);
  });

  test("only due previously observed fixed-cohort candidates receive the shorter review cadence", async () => {
    const store = new ContinuousLifeStore({ execute: async () => [[
      { soul_id: 7, character_guid: 101, bootstrap_priority: 1, review_due: 1 },
      { soul_id: 8, character_guid: 102, bootstrap_priority: 0, review_due: 1 },
      { soul_id: 9, character_guid: 103, bootstrap_priority: 1, review_due: 0 },
      { soul_id: 10, character_guid: 104, bootstrap_priority: 1, review_due: 1 },
      { soul_id: 11, character_guid: 105, bootstrap_priority: -1, review_due: 1 },
    ], []] } as never);
    const result = await store.listQuestBootstrapCandidates("00000000-0000-4000-8000-000000000010", [7, 8, 9, 11]);
    expect(result.map(row => row.due_cohort_review)).toEqual([true, undefined, undefined, undefined, true]);
  });

  test("quest execution candidates cover mapped online souls and retain their observed generation", async () => {
    let query = "", parameters: unknown[] = [];
    const store = new ContinuousLifeStore({ execute: async (sql: string, args: unknown[]) => {
      query = sql; parameters = args;
      return [[{ soul_id: 7, character_guid: 101, actor_generation: 4, expires_at_ms: "2000000000000" }], []];
    } } as never);
    expect(await store.listQuestExecutionCandidates("00000000-0000-4000-8000-000000000010"))
      .toEqual([{ soul_id: 7, character_guid: 101, actor_generation: 4, expires_at_ms: 2000000000000 }]);
    expect(query).toContain("ORDER BY a.expires_at,a.created_at,a.activity_id LIMIT 20");
    expect(query).toContain("a.state='approved' AND a.expires_at>NOW(3)");
    expect(query).toContain("acore_characters.characters c ON c.guid=p.character_guid AND c.online=1");
    expect(query).not.toContain("soul_native_actor_session");
    expect(parameters).toEqual(Array(2).fill("00000000-0000-4000-8000-000000000010"));
  });

  test("fixed100 execution has a bounded priority page and one independent wider slot", async () => {
    const queries: Array<{sql:string,args:unknown[]}> = [], ids=Array.from({length:100},(_,i)=>i+1);
    const store=new ContinuousLifeStore({execute:async(sql:string,args:unknown[])=>{
      queries.push({sql,args});
      return [[{soul_id:sql.includes("NOT IN")?101:7,character_guid:101,actor_generation:4}],[]];
    }} as never);
    const result=await store.listQuestExecutionCandidates("boot",ids);
    expect(result.map(r=>[r.soul_id,r.fixed_cohort_execution])).toEqual([[7,true],[101,undefined]]);
    expect(queries).toHaveLength(2);
    expect(queries[0]!.sql).toContain("AND a.soul_id IN (");
    expect(queries[0]!.sql).toContain("ORDER BY a.expires_at,a.created_at,a.activity_id LIMIT 15");
    expect(queries[1]!.sql).toContain("AND a.soul_id NOT IN (");
    expect(queries[1]!.sql).toContain("ORDER BY a.expires_at,a.created_at,a.activity_id LIMIT 5");
    for(const query of queries){
      expect(query.args).toEqual(["boot","boot",...ids]);
      expect(query.sql).toContain("a.state='approved' AND a.expires_at>NOW(3)");
      expect(query.sql).toContain("c.online=1");
    }
    for(const invalid of [[],ids.slice(1),Array(100).fill(7),[0,...ids.slice(1)]]){
      queries.length=0;
      expect((await store.listQuestExecutionCandidates("boot",invalid))[0]!.fixed_cohort_execution).toBeUndefined();
      expect(queries).toHaveLength(1);
      expect(queries[0]!.sql).toContain("LIMIT 20");
      expect(queries[0]!.args).toEqual(["boot","boot"]);
    }
  });

  test("a newer observed body generation retires predecessor plans and leases before appraisal", async () => {
    const statements: Array<{ sql: string; args: unknown[] }> = [];
    const connection = {
      beginTransaction: async () => undefined,
      commit: async () => undefined,
      rollback: async () => undefined,
      release: () => undefined,
      execute: async (sql: string, args: unknown[] = []) => {
        statements.push({ sql, args });
        if (sql === "SELECT id FROM soul WHERE id=?") return [[{ id: 7 }], []];
        if (sql.includes("SELECT * FROM soul_life_state")) return [[{
          state_version: 1, motivation_version: 1, attention_version: 1, active_activity_id: "old-activity",
        }], []];
        if (sql.includes("SELECT * FROM soul_life_event")) return [[], []];
        if (sql.includes("next_sequence")) return [[{ next_sequence: 2 }], []];
        return [{ affectedRows: 1 }, []];
      },
    };
    const store = new ContinuousLifeStore({ getConnection: async () => connection } as never);
    await store.ingest({
      ...event,
      kind: "quest.snapshot",
      source: { kind: "native", identity: "worldserver.quest", boot_id: "boot-2" },
      actor_generation: 2,
      payload: { eligible_target_ids: [45], available_adapters: ["quest"] },
    });
    const retirement = statements.filter(({ sql }) => sql.includes("e.actor_generation<>?"));
    expect(retirement).toHaveLength(3);
    expect(retirement.every(({ args }) => args.at(-1) === 2 && args.at(-2) === "boot-2")).toBe(true);
  });

  test("expired quest leases without a terminal settle in-flight failure receipts and block stale trigger lease issue", async () => {
    const boot = "00000000-0000-4000-8000-000000000010";
    const activity = "00000000-0000-4000-8000-000000000011";
    const leaseId = "00000000-0000-4000-8000-000000000013";
    const settledArgs: unknown[][] = [];
    const connection = {
      beginTransaction: async () => undefined,
      commit: async () => undefined,
      rollback: async () => undefined,
      release: () => undefined,
      execute: async (sql: string, args: unknown[] = []) => {
        if (sql === "SELECT id FROM soul WHERE id=?") return [[{ id: 7 }], []];
        if (sql.includes("SELECT * FROM soul_life_state")) return [[{
          state_version: 1, motivation_version: 1, attention_version: 1, active_activity_id: null,
        }], []];
        if (sql.includes("SELECT * FROM soul_life_event")) return [[], []];
        if (sql.includes("UPDATE soul_activity_execution_lease l") && sql.includes("l.state='expired'")) {
          settledArgs.push(args);
          return [{ affectedRows: 1 }, []];
        }
        if (sql.includes("next_sequence")) return [[{ next_sequence: 2 }], []];
        if (sql.includes("FROM soul_native_runtime")) return [[{ boot_id: boot }], []];
        if (sql.includes("FROM soul_activity_plan a")) return [[{
          activity_id: activity, version: 1, parent_decision_id: "00000000-0000-4000-8000-000000000012",
          scope_json: { target_ids: [45] }, expires_at: new Date(Date.now() + 60_000),
          source_boot_id: boot, actor_generation: 9, occurred_at_ms: 1_000, character_guid: 101,
        }], []];
        if (sql.includes("acore_characters.character_queststatus")) return [[{ eligible: 1 }], []];
        if (sql.includes("FROM soul_activity_execution_lease WHERE activity_id")) return [[], []];
        if (sql.includes("UNIX_TIMESTAMP(issued_at)*1000 issued_ms")) {
          return [[{ issued_ms: 301_001, expires_at_ms: 601_001 }], []];
        }
        return [{ affectedRows: 1 }, []];
      },
    };
    const store = new ContinuousLifeStore({ getConnection: async () => connection } as never);
    await store.ingest({
      ...event,
      kind: "quest.execution.failed",
      source: { kind: "native", identity: "worldserver.quest", boot_id: boot },
      occurred_at_ms: 300_000,
      observed_at_ms: 300_500,
      payload: { quest_id: 45, execution_lease_id: leaseId, activity_id: activity, activity_version: 1,
        eligible_target_ids: [45], available_adapters: ["quest"] },
    });
    expect(settledArgs).toHaveLength(1);
    expect(settledArgs[0]?.slice(-3)).toEqual([300_000, "failed", 300_000]);
    await expect(store.claimQuestExecution({ soul_id: 7, boot_id: boot, character_guid: 101, actor_generation: 9 }))
      .rejects.toThrow("execution_unavailable");
  });
});
