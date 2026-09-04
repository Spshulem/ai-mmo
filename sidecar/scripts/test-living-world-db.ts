// Explicit isolated-DB integration harness; never uses the live ai_mmo schema.
import mysql from "mysql2/promise";
import { randomUUID } from "node:crypto";
import { strict as assert } from "node:assert";
import { ActionStore } from "../src/living-world/actions.ts";
const name = process.env.LIVING_WORLD_TEST_DB ?? "";
if (!/^ai_mmo_test_[a-z0-9_]{8,40}$/.test(name)) throw new Error("set an explicit isolated LIVING_WORLD_TEST_DB");
const db = mysql.createPool({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT ?? 3306),
  user: process.env.MYSQL_USER ?? "root", password: process.env.MYSQL_PASSWORD,
  connectionLimit: 4, multipleStatements: true });
let created = false;
try {
  // No IF NOT EXISTS: an existing schema might belong to another test/user.
  await db.query(`CREATE DATABASE \`${name}\``);
  created = true;
  const sql = await Bun.file(new URL("../../sql/ai_mmo/025_living_world_work.sql", import.meta.url)).text();
  assert.deepEqual(sql.match(/\bUSE\s+[^;]+;/gi), ["USE ai_mmo;"], "unexpected migration database directive");
  const testDb = mysql.createPool({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT ?? 3306),
    user: process.env.MYSQL_USER ?? "root", password: process.env.MYSQL_PASSWORD, database: name,
    connectionLimit: 4, multipleStatements: true });
  try {
    await testDb.query(sql.replace("USE ai_mmo;", `USE \`${name}\`;`));
    await testDb.query(sql.replace("USE ai_mmo;", `USE \`${name}\`;`));
    let now = 1000;
    const store = new ActionStore(testDb, () => now);
    const input = { intent_id: randomUUID(), soul_id: 7, actor_generation: 1,
      command: { kind: "group.follow", leader_soul_id: 8 }, deadline_ms: 100_000 };
    const capabilities = new Set(["group.follow"]);
    const results = await Promise.all(Array.from({ length: 8 }, () => store.enqueue(input, capabilities)));
    assert.equal(new Set(results.map(r => r.action_id)).size, 1);
    await assert.rejects(() => store.enqueue({ ...input, soul_id: 9 }, capabilities));
    const leases = (await Promise.all([store.lease("worker-a"), store.lease("worker-b")])).flat();
    assert.equal(leases.length, 1);
    const [rows] = await testDb.query<any[]>("SELECT worker_id FROM soul_action WHERE action_id=?", [leases[0]!.action_id]);
    const receipt = { receipt_id: randomUUID(), action_id: leases[0]!.action_id, worker_id: rows[0].worker_id,
      fence: leases[0]!.fence, actor_generation: 1, status: "applied", evidence_id: "native:test-effect" };
    await assert.rejects(() => store.receipt({ ...receipt, actor_generation: 2 }));
    now = 40_000;
    assert.equal((await store.lease("worker-c")).length, 0, "uncertain effect was redispatched");
    assert.equal((await new ActionStore(testDb, () => now).receipt(receipt)).state, "applied");
    assert.equal((await store.receipt(receipt)).duplicate, true);
    await assert.rejects(() => store.receipt({ ...receipt, status: "rejected" }));
    now = 110_000;
    assert.equal((await store.enqueue(input, capabilities)).state, "applied", "late retry lost its durable outcome");
    await assert.rejects(() => store.enqueue({ ...input, intent_id: randomUUID() }, capabilities), /invalid action deadline/);
    const [counts] = await testDb.query<any[]>("SELECT (SELECT COUNT(*) FROM soul_action) actions, (SELECT COUNT(*) FROM soul_action_receipt) receipts, (SELECT COUNT(*) FROM soul_work_outbox) outbox");
    assert.deepEqual([Number(counts[0].actions), Number(counts[0].receipts), Number(counts[0].outbox)], [1, 1, 4]);
    console.log("PASS: migration replay, concurrent intent/lease, receipt fencing/deduplication, restart and uncertain-effect reconciliation");
  } finally { await testDb.end(); }
} finally {
  if (created) await db.query(`DROP DATABASE \`${name}\``);
  await db.end();
}
