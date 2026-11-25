// Ports of the decision assertions of lua/tests/quest_pairing_test.lua, quest_focus_catalog_test.lua,
// quest_pair_trial_test.lua, quest_opportunities_test.lua, quest_commitments_test.lua, quest_execution_test.lua,
// quest_recovery_test.lua, quest_abandonment_test.lua and quest_cancellation_test.lua: the quest operator trials on
// protocol v2 (quest_pair / quest_counters readers, group.invite / group.remove, quest_pair_focus / quest_cancel leases).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setPoolForTests } from "../db.ts";
import { sessionCohort } from "./controllers/native-sessions.ts";
import { featureRoutes } from "./feature-routes.ts";
import type { PlayerRef } from "./protocol.ts";
import { focusCatalog, inspectPair, type QuestPairRead } from "./quest-pairing.ts";
import { abandon, beginCommitment, beginExecution, FOCUS_RETENTION_MS, markers, pairInvite, propose, reconcileCancellation,
  trials, type Opportunity } from "./quest-trials.ts";
import { BOOT, FakeEngine, lookupStub } from "./test-engine.ts";

const ENV = ["AI_MMO_QUEST_ACTIVITY_GUIDS", "AI_MMO_BOT_PARTY_LEADER_GUID", "LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED",
  "LIVING_WORLD_QUEST_FOCUS_IDS", "LIVING_WORLD_QUEST_RENDEZVOUS_ENABLED", "LIVING_WORLD_QUEST_OPPORTUNITIES_ENABLED",
  "LIVING_WORLD_QUEST_COOPERATION_ENABLED", "LIVING_WORLD_QUEST_TRIAL_ID", "LIVING_WORLD_QUEST_ACTIVITY_TRIAL_ID",
  "LIVING_WORLD_QUEST_RESUME_TRIAL_ID", "LIVING_WORLD_QUEST_ABANDON_TRIAL_ID", "LIVING_WORLD_QUEST_CANCELLATION_TRIAL_ID",
  "LIVING_WORLD_QUEST_RELEASE_TRIAL_ENABLED", "LIVING_WORLD_NATIVE_EVIDENCE_ENABLED", "LIVING_WORLD_COHORT", "AI_MMO_TRIAL_MARKER_DIR", "LIVING_WORLD_ENABLED"];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const original = { ...featureRoutes };
const originalCohort = sessionCohort.souls;
const T0 = 1_000_000;
const ID = "11111111-1111-4111-8111-111111111111";
const HASH = "a".repeat(64);

beforeEach(() => {
  for (const k of ENV) delete process.env[k];
  process.env.AI_MMO_TRIAL_MARKER_DIR = mkdtempSync(join(tmpdir(), "quest-trials-"));
  process.env.LIVING_WORLD_COHORT = "7,8";
  // N.enrolled: the living-world native cohort (native evidence on).
  process.env.LIVING_WORLD_ENABLED = "1";
  process.env.LIVING_WORLD_NATIVE_EVIDENCE_ENABLED = "1";
  focusCatalog.supportedCache.clear();
  focusCatalog.mapCache.clear();
});
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  Object.assign(featureRoutes, original);
  sessionCohort.souls = originalCohort;
  setPoolForTests(null);
});


/** The engine answers queued actions on its own while a test awaits trial work (stopped after each test). */
const pumping: Array<{ stop: boolean }> = [];
function autoPump(e: FakeEngine): void {
  const flag = { stop: false };
  pumping.push(flag);
  const loop = async () => {
    while (!flag.stop) {
      const actions = e.runtime.drain("forever", 64);
      for (const q of actions) await (e as unknown as { answer(q: unknown): Promise<void> }).answer(q);
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  void loop();
}
afterEach(() => { for (const f of pumping.splice(0)) f.stop = true; });

const ref = (guid: number, generation = 1): PlayerRef => ({ guid, name: `B${guid}`, is_bot: true, generation, map: 0, zone: 1,
  x: guid, y: 0, z: 0 }) as PlayerRef;

function pairRead(patch: { a?: Record<string, unknown>; b?: Record<string, unknown> } & Record<string, unknown> = {}): QuestPairRead {
  const actor = (guid: number) => ({ guid, eligible: true, level: 4, team: 0, map: 0, instance: 0, phase: 0, x: 0, y: 0, z: 0 });
  const { a, b, ...rest } = patch;
  return { a: { ...actor(70), ...a }, b: { ...actor(80), ...b }, rendezvous_compatible: true, distance: 10, shared_quest_ids: [10],
    summon_on_group: true, ...rest } as QuestPairRead;
}

function facts(guid: number, patch: Record<string, unknown> = {}) {
  return { character_guid: guid, is_playerbot: true, in_world: true, alive: true, in_combat: false, team: 0, level: 4, map: 0,
    instance: 0, phase: 0, x: 0, y: 0, z: 0, group_id: 0, group_members: 0, group_leader: 0, pending_group_invite: false,
    in_battleground: false, in_bg_queue: false, using_lfg: false, in_dungeon: false, ...patch };
}

/** A FakeEngine with two cohort bodies (souls 7 and 8 at guids 70 and 80), confirmed native sessions and stub routes. */
async function world(routes: Record<string, (body: any) => { status?: number; json: unknown }> = {}) {
  const e = new FakeEngine(T0);
  sessionCohort.souls = () => [7, 8];
  const calls: Array<{ path: string; body: any }> = [];
  featureRoutes.playerbot = lookupStub({ 70: 7, 80: 8 });
  const counters: Record<number, Record<string, unknown>> = { 70: facts(70), 80: facts(80) };
  e.readers.quest_counters = () => null;
  await e.boot([{ guid: 70, generation: 1, native: 3 }, { guid: 80, generation: 1, native: 4 }], [7, 8]);
  const route = new Hono();
  route.post("/native/session", (c) => c.json({ result: "update" }));
  route.post("/native/boot", (c) => c.json({ boot_id: BOOT }));
  route.get("/native/cohort", (c) => c.json({ boot_id: BOOT, members: [{ soul_id: 7, character_guid: 70 }, { soul_id: 8, character_guid: 80 }] }));
  const handle = async (c: any, body: any) => {
    const path = c.req.path;
    calls.push({ path, body });
    const h = routes[path];
    if (!h) return c.json({}, 404);
    const r = h(body);
    return c.json(r.json as object, (r.status ?? 200) as 200);
  };
  route.post("/*", async (c) => handle(c, await c.req.json()));
  route.get("/*", async (c) => handle(c, Object.fromEntries(new URL(c.req.url).searchParams)));
  featureRoutes.livingWorld = route;
  // The bodies the trials resolve come from the world snapshot.
  await e.send([{ kind: "world.snapshot", humans: [], creatures: [], bots: [
    { ...ref(70), hp_pct: 100 }, { ...ref(80), hp_pct: 100 }] }]);
  await e.pump();
  e.readers.quest_counters = () => ({ ...counters[70] });
  autoPump(e);
  return { e, calls, counters };
}

describe("02 quest pairing and 04 focus catalog", () => {
  test("eligibility, activity pair and leader opt-ins, range, level and status", async () => {
    const { e } = await world();
    const read = (patch: Parameters<typeof pairRead>[0] = {}) => async () => pairRead(patch);
    const a = ref(70), b = ref(80);
    expect((await inspectPair(e.ctx, a, b, {}, read()))?.quest_id).toBe(10);
    for (const pair of ["70,80", "80,70", "70,90", "70,70", "070,80", "70,80,90", "70,4294967296", "invalid"]) {
      process.env.AI_MMO_QUEST_ACTIVITY_GUIDS = pair;
      expect(!!(await inspectPair(e.ctx, a, b, {}, read()))).toBe(pair === "70,80" || pair === "80,70");
    }
    delete process.env.AI_MMO_QUEST_ACTIVITY_GUIDS;
    for (const leader of ["70", "80", "invalid", "070"]) {
      process.env.AI_MMO_BOT_PARTY_LEADER_GUID = leader;
      expect(!!(await inspectPair(e.ctx, a, b, {}, read()))).toBe(leader === "70");
      expect(!!(await inspectPair(e.ctx, b, a, {}, read()))).toBe(leader === "80");
    }
    delete process.env.AI_MMO_BOT_PARTY_LEADER_GUID;
    for (const bad of [{ b: { eligible: false } }, { a: { eligible: false } }, { distance: 61 }, { rendezvous_compatible: false },
      { b: { level: 8 } }, { shared_quest_ids: [] }])
      expect(await inspectPair(e.ctx, a, b, {}, read(bad))).toBeNull();
    expect(await inspectPair(e.ctx, a, { ...b, is_bot: false }, {}, read())).toBeNull();
    // An unmapped soul is never a candidate.
    featureRoutes.playerbot = lookupStub({ 70: 7 });
    expect(await inspectPair(e.ctx, a, ref(90), {}, async () => pairRead({ b: { guid: 90 } }))).toBeNull();
  });

  test("the trial catalog: reviewed ids, structural check, cached; rendezvous needs a POI on the map", async () => {
    const { e } = await world();
    const queries: string[] = [];
    let row: Record<string, unknown> | null = { start_item: 0, kills: 1, other: 0 };
    setPoolForTests({ async execute(sql: string) { queries.push(sql); return [sql.includes("quest_poi") ? [{ QuestID: 12 }] : row ? [row] : [], []]; } } as never);
    process.env.AI_MMO_CORE_DIALECT = "forever";
    process.env.LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED = "1";
    process.env.LIVING_WORLD_QUEST_FOCUS_IDS = "12";
    const read = async () => pairRead({ shared_quest_ids: [10, 12] });
    expect((await inspectPair(e.ctx, ref(70), ref(80), {}, read))?.quest_id).toBe(12);   // skips the unreviewed common quest
    expect(await focusCatalog.supported(12)).toBe(true);
    expect(queries.filter((q) => q.includes("quest_template"))).toHaveLength(1);   // bounded, cached
    for (const [ids, bad] of [["12", { start_item: 5, kills: 1, other: 0 }], ["12", { start_item: 0, kills: 1, other: 1 }],
      ["12", { start_item: 0, kills: 0, other: 0 }], ["12", { start_item: 0, kills: 5, other: 0 }], ["12", null], ["", row],
      ["12,bad", row], ["0", row], ["2147483648", row], ["1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17", row]] as const) {
      focusCatalog.supportedCache.clear();
      process.env.LIVING_WORLD_QUEST_FOCUS_IDS = ids;
      row = bad as never;
      expect(await focusCatalog.supported(12)).toBe(false);
    }
    // Rendezvous: opt-ins, no summon on group, a compatible scope and an objective POI on the map.
    focusCatalog.supportedCache.clear();
    row = { start_item: 0, kills: 1, other: 0 };
    process.env.LIVING_WORLD_QUEST_FOCUS_IDS = "12";
    const remote = (patch: Record<string, unknown> = {}) => inspectPair(e.ctx, ref(70), ref(80), { rendezvous: true },
      async () => pairRead({ shared_quest_ids: [12], distance: 900, summon_on_group: false, ...patch }));
    expect(await remote()).toBeNull();   // rendezvous not enabled
    process.env.LIVING_WORLD_QUEST_RENDEZVOUS_ENABLED = "1";
    expect(await remote()).toMatchObject({ quest_id: 12, rendezvous: true });
    expect(await remote({ summon_on_group: true })).toBeNull();
    expect(await remote({ rendezvous_compatible: false })).toBeNull();
    delete process.env.AI_MMO_CORE_DIALECT;
  });
});

describe("03 pair trial", () => {
  test("one persisted native invitation; prepared before dispatch; a claimed trial never invites", async () => {
    const { e } = await world();
    const candidate = { a: { guid: 70, name: "B70", generation: 1 }, b: { guid: 80, name: "B80", generation: 1 }, quest_id: 10,
      expires_at: Math.floor(T0 / 1000) + 15 };
    e.readers.quest_pair = () => pairRead() as never;
    expect(await pairInvite(e.ctx, candidate)).toBe(true);
    await e.pump(5);
    expect(e.actions.filter((a) => a.kind === "group.invite")).toEqual([{ kind: "group.invite", leader: 70, member: 80 }]);
    const receipt = join(process.env.AI_MMO_TRIAL_MARKER_DIR!, "ai-mmo-quest-pair-trial.once", "outcomes.jsonl");
    const lines = readFileSync(receipt, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => l.outcome)).toEqual(["prepared", "invite_queued"]);
    expect(lines[0]).toMatchObject({ leader: 70, member: 80, quest: 10 });
    expect(await pairInvite(e.ctx, candidate)).toBe(false);   // one per process
    // A fresh process with the same marker never invites again.
    const w2 = await world();
    w2.e.readers.quest_pair = () => pairRead() as never;
    expect(await pairInvite(w2.e.ctx, candidate)).toBe(false);
    expect(w2.e.actions.filter((a) => a.kind === "group.invite")).toHaveLength(0);
    expect(trials(w2.e.ctx).pair.outcomes).toEqual(["already_claimed_or_unwritable"]);
  });
});

describe("10 opportunities and 11 commitments", () => {
  test("one proposal per boot, retried with the same identity; consent is never fabricated", async () => {
    process.env.LIVING_WORLD_QUEST_OPPORTUNITIES_ENABLED = "1";
    let fail = 1;
    let posted: any[] = [];
    const { e } = await world({ "/native/quest-opportunity": (body) => {
      posted.push(body);
      return fail-- > 0 ? { status: 503, json: {} } : { json: { commitment_id: body.opportunity_id } };
    } });
    e.readers.quest_pair = () => pairRead() as never;
    e.readers.quest_counters = () => facts(70) as never;
    const candidate = { a: { guid: 70, name: "B70", generation: 1 }, b: { guid: 80, name: "B80", generation: 1 }, quest_id: 10,
      expires_at: Math.floor(T0 / 1000) + 15 };
    // Native sessions are not confirmed yet: no proposal is consumed.
    expect(await propose(e.ctx, candidate)).toBe(false);
    expect(trials(e.ctx).opportunities.done).toBe(false);
    await e.session(70, 1, 3, true);
    await e.session(80, 1, 4, true);
    await e.pump();
    expect(await propose(e.ctx, candidate)).toBe(true);
    expect(await propose(e.ctx, candidate)).toBe(false);
    await e.pump();
    expect(posted).toHaveLength(2);
    expect(posted[0]).toEqual(posted[1]);
    expect(posted[0]).toMatchObject({ boot_id: BOOT, quest_id: 10, members: [{ soul_id: 7, character_guid: 70, decision: "none" },
      { soul_id: 8, character_guid: 80, decision: "none" }] });
    expect(trials(e.ctx).opportunities.commitment_id).toBe(posted[0].opportunity_id);
  });

  test("accept, accept, dispatch, one invitation, then the native group starts the commitment", async () => {
    process.env.LIVING_WORLD_QUEST_COOPERATION_ENABLED = "1";
    process.env.LIVING_WORLD_QUEST_TRIAL_ID = "99999999-9999-4999-8999-999999999999";
    const transitions: any[] = [], evidence: any[] = [];
    const { e } = await world({
      "/native/quest-evidence": (b) => { evidence.push(b); return { json: {} }; },
      "/commitments/transition": (b) => {
        transitions.push(b);
        const state = b.action === "start" ? "executing" : b.action === "dispatch" ? "indeterminate" : b.expected_version === 0 ? "proposed" : "accepted";
        return { json: { version: b.expected_version + 1, state, duplicate: false } };
      },
    });
    let grouped = false;
    // The invitee accepts: the next observation sees the native group.
    e.actionResult = (a) => { if (a.kind === "group.invite") grouped = true; return { ok: true }; };
    e.readers.quest_pair = () => pairRead() as never;
    e.readers.quest_counters = (p) => facts(0, { quest_status: "incomplete", ...(grouped ? { group_id: 50, group_members: 2, group_leader: 70 } : {}),
      ...(p ?? {}) }) as never;
    const input: Opportunity = { opportunity_id: ID, boot_id: BOOT, observed_ms: T0, quest_id: 10, members: [
      { soul_id: 7, character_guid: 70, generation: 1 }, { soul_id: 8, character_guid: 80, generation: 1 }] as never };
    const candidate = { a: { guid: 70, name: "B70", generation: 1 }, b: { guid: 80, name: "B80", generation: 1 }, quest_id: 10, expires_at: 2e9 };
    const response = { commitment_id: ID, terms_hash: HASH, version: 0, state: "proposed", deadline_ms: T0 + 900_000 };
    expect(await beginCommitment(e.ctx, input, candidate, { ...response, deadline_ms: 1 })).toBe(false);
    expect(await beginCommitment(e.ctx, input, candidate, response)).toBe(true);
    expect(await beginCommitment(e.ctx, input, candidate, response)).toBe(false);   // one trial per runtime
    await e.pump(40);
    // The invitation alone is not group presence: start follows only the native group's observation.
    expect(transitions.map((t) => t.action)).toEqual(["accept", "accept", "dispatch", "start"]);
    expect(evidence[2].members[0].group_id).toBe(0);
    expect(evidence[0].members.map((m: any) => m.decision)).toEqual(["accept", "none"]);
    expect(evidence[1].members.map((m: any) => m.decision)).toEqual(["none", "accept"]);
    expect(e.actions.filter((a) => a.kind === "group.invite")).toEqual([{ kind: "group.invite", leader: 70, member: 80 }]);
    expect(evidence[3].members[0].group_id).toBe(50);
    expect(trials(e.ctx).commitments.outcome).toBe("native_group_recorded");
    expect(e.actions.filter((a) => a.kind === "group.invite")).toHaveLength(1);   // the group receipt does not replay the invitation
  });
});

describe("12 execution and 13 recovery", () => {
  async function executionWorld(status = "incomplete") {
    process.env.LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED = "1";
    process.env.LIVING_WORLD_QUEST_FOCUS_IDS = "12";
    focusCatalog.supportedCache.set(12, true);
    const records: any[] = [];
    const w = await world({
      "/native/quest-evidence": (b) => { records.push(b); return { json: {} }; },
      "/commitments/transition": (b) => ({ json: { version: b.expected_version + 1, duplicate: false,
        state: b.action === "fulfill" ? "fulfilled" : b.action === "uncertain" ? "indeterminate" : "executing" } }),
    });
    const s = { status, count: 0, combat: false };
    w.e.readers.quest_counters = () => facts(0, { group_id: 50, group_members: 2, group_leader: 70, quest_status: s.status,
      in_combat: s.combat, objective_counts: [{ entry: 123, count: s.count }] }) as never;
    const input = { opportunity_id: ID, boot_id: BOOT, quest_id: 12, members: [{ soul_id: 7, character_guid: 70, generation: 1 },
      { soul_id: 8, character_guid: 80, generation: 1 }] as never };
    const candidate = { a: { guid: 70, name: "B70", generation: 1 }, b: { guid: 80, name: "B80", generation: 1 } };
    return { ...w, records, s, input, candidate };
  }

  test("baseline, one focus per body, progress every 30 s, fulfillment only on fresh native credit", async () => {
    const h = await executionWorld();
    expect(await beginExecution(h.e.ctx, h.input, h.candidate, HASH, 4, T0 + 900_000)).toBe(true);
    await h.e.pump(5);
    expect(h.records[0]).toMatchObject({ kind: "progress", expected_version: 4 });
    expect(h.records[0].members[0].objective_counts).toEqual([{ entry: 123, count: 0 }]);
    const focus = h.e.started.filter((l) => l.adapter === "quest_pair_focus");
    expect(focus.map((l) => l.fence.guid)).toEqual([70, 80]);
    expect(focus[0]!.params).toEqual({ quest_id: 12, commitment_id: ID, group_id: 50, mode: "focus", pair_guids: [] });
    expect(focus[0]!.fence.expires_at_ms).toBe(T0 + 900_000 + FOCUS_RETENTION_MS);
    expect(trials(h.e.ctx).execution.outcome).toBe("focus_sent_unacknowledged");
    expect(await beginExecution(h.e.ctx, h.input, h.candidate, HASH, 4, T0 + 900_000)).toBe(false);   // no command replay
    h.s.count = 1;
    await h.e.pump(10);
    expect(h.records.at(-1)!.members[0].objective_counts[0].count).toBe(1);
    h.s.status = "complete";
    await h.e.pump(40);
    expect(h.records.at(-1)!.kind).toBe("fulfill");
    expect(trials(h.e.ctx).execution.outcome).toBe("shared_credit_fulfilled_contribution_uncertified");
    expect(existsSync(join(process.env.AI_MMO_TRIAL_MARKER_DIR!, `ai-mmo-quest-focus-${ID}.once`))).toBe(true);
  });

  test("the activity trial id selects the grouped activity lease until the deadline", async () => {
    const h = await executionWorld();
    process.env.LIVING_WORLD_QUEST_ACTIVITY_TRIAL_ID = ID;
    process.env.LIVING_WORLD_QUEST_TRIAL_ID = ID;
    process.env.AI_MMO_QUEST_ACTIVITY_GUIDS = "70,80";
    await beginExecution(h.e.ctx, h.input, h.candidate, HASH, 4, T0 + 900_000);
    await h.e.pump(5);
    const focus = h.e.started.filter((l) => l.adapter === "quest_pair_focus");
    expect(focus[0]!.params).toMatchObject({ mode: "activity", group_id: 50, pair_guids: [70, 80] });
    expect(focus[0]!.fence.expires_at_ms).toBe(T0 + 900_000);
  });

  test("commands are blocked when disabled, claimed, protected or unsupported", async () => {
    for (const mode of ["disabled", "claimed", "combat", "unsupported", "absent"]) {
      const h = await executionWorld(mode === "absent" ? "absent" : "incomplete");
      if (mode === "disabled") delete process.env.LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED;
      if (mode === "claimed") markers.claim(`ai-mmo-quest-focus-${ID}.once`);
      if (mode === "combat") h.s.combat = true;
      if (mode === "unsupported") focusCatalog.supportedCache.set(12, false);
      await beginExecution(h.e.ctx, h.input, h.candidate, HASH, 4, T0 + 900_000);
      await h.e.pump(5);
      expect(h.e.started.filter((l) => l.adapter === "quest_pair_focus")).toHaveLength(0);
    }
  });

  test("recovery observes a prior boot's reservation without commands", async () => {
    process.env.LIVING_WORLD_NATIVE_EVIDENCE_ENABLED = "1";
    const h = await executionWorld();
    delete process.env.LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED;
    expect(await beginExecution(h.e.ctx, h.input, h.candidate, HASH, 4, T0 + 900_000, { observation_only: true, group_id: 50 })).toBe(true);
    await h.e.pump(5);
    expect(h.records[0].kind).toBe("progress");
    expect(trials(h.e.ctx).execution.outcome).toBe("observation_resumed_no_commands");
    expect(h.e.started).toHaveLength(0);
    expect(await beginExecution(h.e.ctx, h.input, h.candidate, HASH, 5, T0 + 900_000, { observation_only: true, group_id: 50 })).toBe(false);
  });
});

describe("14 abandonment and 15 cancellation", () => {
  const recovery = (patch: Record<string, unknown> = {}) => ({ commitment_id: ID, boot_id: BOOT, version: 3, quest_id: 12, group_id: 50,
    deadline_ms: T0 - 1, terms_hash: HASH, first_soul: 7, first_guid: 70, first_generation: 1, second_soul: 8, second_guid: 80,
    second_generation: 1, ...patch });

  test("an overdue unfocused reservation is prepared, released once and settled failed", async () => {
    process.env.LIVING_WORLD_QUEST_ABANDON_TRIAL_ID = ID;
    const records: any[] = [];
    const { e } = await world({
      "/native/quest-evidence": (b) => { records.push(b); return { json: {} }; },
      "/commitments/transition": (b) => ({ json: { version: b.expected_version + 1, state: b.action === "fail" ? "failed" : "indeterminate" } }),
    });
    let released = false;
    e.readers.quest_counters = () => facts(0, { quest_status: "incomplete", ...(released ? {} : { group_id: 50, group_members: 2, group_leader: 70 }) }) as never;
    e.actionResult = (a) => { if (a.kind === "group.remove") released = true; return { ok: true }; };
    await abandon(e.ctx, recovery({ state: "executing" }));
    expect(records).toHaveLength(0);   // not authorized
    await abandon(e.ctx, recovery({ state: "executing", abandonment_authorized: true, deadline_ms: T0 + 1 }));
    expect(records).toHaveLength(0);   // not overdue
    markers.claim(`ai-mmo-quest-focus-${ID}.once`);
    await abandon(e.ctx, recovery({ state: "executing", abandonment_authorized: true }));
    expect(records).toHaveLength(0);   // a dispatched focus is never abandoned here
    process.env.AI_MMO_TRIAL_MARKER_DIR = mkdtempSync(join(tmpdir(), "quest-trials-"));
    await abandon(e.ctx, recovery({ state: "executing", abandonment_authorized: true }));
    await e.pump();
    expect(records.map((r) => r.kind)).toEqual(["uncertain", "fail"]);
    expect(records[1].resolution).toEqual({ reason: "overdue_unfocused_group_released", original_group_id: 50, focus_never_dispatched: true });
    expect(records[1].members.map((m: any) => m.group_id)).toEqual([0, 0]);
    expect(e.actions.filter((a) => a.kind === "group.remove")).toEqual([{ kind: "group.remove", player: 70 }]);
    expect(trials(e.ctx).abandonment.outcome).toBe("settled_failed");
  });

  test("each body's owned focus is cancelled natively and acknowledged before the optional release", async () => {
    process.env.LIVING_WORLD_QUEST_CANCELLATION_TRIAL_ID = ID;
    process.env.LIVING_WORLD_QUEST_RELEASE_TRIAL_ENABLED = "1";
    const records: any[] = [], acks: any[] = [];
    const { e } = await world({
      "/native/quest-cancellation-intent": (b) => ({ json: { command_authorized: true, duplicate: false, intent: { ...b,
        character_guid: b.soul_id * 10, generation: 1, quest_id: 12, group_id: 50, issued_ms: T0, expires_ms: T0 + 30_000 } } }),
      "/native/quest-cancellation-ack": (b) => { acks.push(b); return { json: { acknowledged: true, duplicate: false, observed_ms: T0 } }; },
      "/native/quest-evidence": (b) => { records.push(b); return { json: {} }; },
      "/commitments/transition": (b) => ({ json: { version: b.expected_version + 1, state: "failed" } }),
    });
    let released = false;
    e.readers.quest_counters = () => facts(0, { quest_status: "incomplete", ...(released ? {} : { group_id: 50, group_members: 2, group_leader: 70 }) }) as never;
    e.actionResult = (a) => { if (a.kind === "group.remove") released = true; return { ok: true }; };
    await reconcileCancellation(e.ctx, recovery({ state: "executing" }));
    expect(e.started).toHaveLength(0);
    await reconcileCancellation(e.ctx, recovery({ state: "indeterminate" }));
    await e.pump();
    const cancels = e.started.filter((l) => l.adapter === "quest_cancel");
    expect(cancels.map((l) => l.fence.guid)).toEqual([70, 80]);
    expect(cancels[0]!.params).toMatchObject({ commitment_id: ID, boot_id: BOOT, expected_version: 3, soul_id: 7, character_guid: 70,
      generation: 1, quest_id: 12, group_id: 50, issued_ms: T0, expires_ms: T0 + 30_000 });
    expect(acks).toHaveLength(2);
    expect(records.map((r) => r.kind)).toEqual(["uncertain", "fail"]);
    expect(records[1].resolution).toMatchObject({ reason: "cancelled_owned_group_released", original_group_id: 50,
      acknowledgement_ids: acks.map((a) => a.acknowledgement_id), release_preparation_id: records[0].event_id });
    expect(trials(e.ctx).cancellation.outcomes.at(-1)).toBe("settled_failed");
    // The trial is one-shot.
    await reconcileCancellation(e.ctx, recovery({ state: "indeterminate" }));
    expect(e.started.filter((l) => l.adapter === "quest_cancel")).toHaveLength(2);
  });
});
