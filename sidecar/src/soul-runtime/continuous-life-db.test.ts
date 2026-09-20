import "../test-env.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import mysql, { type Pool } from "mysql2/promise";
import { ContinuousLifeStore, LifeEventConflictError } from "./continuous-life-store.ts";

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
    for (const table of ["soul", "soul_goal", "soul_commitment", "soul_commitment_participant"]) {
      await db.query(`CREATE TABLE \`${table}\` LIKE ai_mmo.\`${table}\``);
    }
    const migration = await Bun.file(new URL("../../../sql/ai_mmo/040_continuous_soul_lives.sql", import.meta.url)).text();
    await db.query(migration.replace("USE ai_mmo;", `USE \`${schema}\`;`));
    await db.query(`INSERT INTO soul(id,creature_guid,creature_entry,name,persona_json,faction,spawn_zone)
      VALUES(1,1,1,'LifeFixtureOne',?,'alliance','fixture'),(2,2,2,'LifeFixtureTwo',?,'alliance','fixture')`,
    [JSON.stringify({ temperament: "curious" }), JSON.stringify({ temperament: "reserved" })]);
    await db.query(`INSERT INTO soul_goal(soul_id,goal_text) VALUES(1,'Legacy questing preference'),(2,'Legacy social preference')`);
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
    source: { kind: "native" as const, identity: "fixture-world", boot_id: "boot-1" },
    dedupe_key: `quest:44:completed:${eventId}`, kind: "quest.completed", actor_soul_id: soulId,
    actor_generation: 1, occurred_at_ms: 100, observed_at_ms: 101, audience: "group" as const,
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

  test("dedupe, atomic revision, stale retry and multi-recipient delivery", async () => {
    const store = new ContinuousLifeStore(db);
    const first = event();
    expect((await store.ingest(first)).duplicate).toBe(false);
    expect((await store.ingest(first)).duplicate).toBe(true);
    await expect(store.ingest({ ...first, payload: { quest_id: 45, available_adapters: ["quest"] } }))
      .rejects.toBeInstanceOf(LifeEventConflictError);
    const claim = await store.claim("fixture", 1);
    expect(claim?.event.event_id).toBe(first.event_id);
    expect((await store.commit(claim!, decision(first.event_id))).committed).toBe(true);
    const [states] = await db.query<any[]>("SELECT state_version,motivation_version,active_activity_id FROM soul_life_state WHERE soul_id=1");
    expect([Number(states[0].state_version), Number(states[0].motivation_version)]).toEqual([1, 1]);
    expect(states[0].active_activity_id).toBeString();

    expect((await store.ingest({ ...first, soul_id: 2 })).duplicate).toBe(true);
    expect((await store.claim("fixture", 2))?.event.event_id).toBe(first.event_id);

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
});
