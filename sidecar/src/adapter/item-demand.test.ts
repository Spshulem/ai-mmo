// Port of lua/tests/item_demand_test.lua: on-demand demand publication on protocol v2
// (the soul's revision, the body's banked holdings from item_holdings, stable retries).

import { afterEach, expect, test } from "bun:test";
import { Hono } from "hono";
import { sessionCohort } from "./controllers/native-sessions.ts";
import { featureRoutes } from "./feature-routes.ts";
import { itemDemandBusy, publishItemDemand } from "./item-demand.ts";
import { BOOT, FakeEngine, lookupStub } from "./test-engine.ts";

const original = { ...featureRoutes };
const originalCohort = sessionCohort.souls;
afterEach(() => {
  Object.assign(featureRoutes, original);
  sessionCohort.souls = originalCohort;
});

test("banked counts, clearing shortages, stable retries, conflicts, stale sessions and bounded attempts", async () => {
  const e = new FakeEngine(20_000);
  const reads: Array<(json: unknown, status?: number) => void> = [];
  const posts: Array<{ body: any; answer: (json: unknown, status?: number) => void }> = [];
  const route = new Hono();
  route.post("/native/boot", (c) => c.json({ boot_id: BOOT }));
  route.post("/native/session", (c) => c.json({ result: "update" }));
  route.get("/native/cohort", (c) => c.json({ boot_id: c.req.query("boot_id"), members: [{ soul_id: 7, character_guid: 70 }] }));
  route.get("/souls/7/item-demand/118", async (c) => {
    const r = await new Promise<{ json: unknown; status: number }>((resolve) => reads.push((json, status = 200) => resolve({ json, status })));
    return c.json(r.json as object, r.status as 200);
  });
  route.post("/native/item-demand", async (c) => {
    const body = await c.req.json();
    const r = await new Promise<{ json: unknown; status: number }>((resolve) =>
      posts.push({ body, answer: (json, status = 200) => resolve({ json, status }) }));
    return c.json(r.json as object, r.status as 200);
  });
  sessionCohort.souls = () => [7];
  featureRoutes.playerbot = lookupStub({ 70: 7 });
  featureRoutes.livingWorld = route;
  await e.send([{ kind: "adapter.hello", adapter_version: 1, boot_id: BOOT, protocol: 2 }]);
  await e.pump();
  const online = async (generation: number) => {
    for (let i = 0; i < 2; i++) {
      await e.session(70, generation, 5, true);
      await e.send([{ kind: "world.snapshot", humans: [], bots: [], creatures: [] }]);
      await e.pump();
    }
  };
  await online(1);
  let owned = 2, usable = true;
  e.readers.item_holdings = (p) => {
    expect(p).toEqual({ item_id: 118 });
    return { item_id: 118, count: 0, count_with_bank: owned, usable, money: 0 };
  };
  const results: unknown[] = [];
  const done = (r: unknown) => results.push(r ?? "unavailable");
  const revision = { soul_id: 7, item_id: 118, version: 2 };
  const settle = () => e.pump();

  const first = publishItemDemand(e.ctx, 70, 118, 5, done);
  expect(await publishItemDemand(e.ctx, 70, 118, 5, done)).toBe(false);   // one in flight
  expect(await first).toBe(true);
  await settle();
  reads.shift()!(revision);
  await settle();
  expect(posts).toHaveLength(1);
  expect(posts[0]!.body).toMatchObject({ owned_count: 2, expected_version: 2, desired_count: 5, usable: true, soul_id: 7,
    character_guid: 70, generation: 1, boot_id: BOOT });
  const originalBody = posts[0]!.body;
  posts.shift()!.answer({ error: "native_evidence_unavailable" }, 503);
  await settle();
  expect(posts).toHaveLength(1);
  expect(posts[0]!.body).toEqual(originalBody);   // the retry keeps the event and observation identity
  posts.shift()!.answer({ version: 3 });
  await settle();
  expect(results).toHaveLength(1);
  expect(itemDemandBusy(e.ctx)).toBe(false);

  owned = 5;
  expect(await publishItemDemand(e.ctx, 70, 118, 5, done)).toBe(true);
  await settle();
  reads.shift()!(revision);
  await settle();
  expect(posts[0]!.body.owned_count).toBe(5);   // a fulfilled target is still reported
  posts.shift()!.answer({ error: "native_evidence_conflict" }, 409);
  await settle();
  expect(results[1]).toBe("unavailable");   // conflicts do not silently rebase
  expect(itemDemandBusy(e.ctx)).toBe(false);

  usable = false;
  expect(await publishItemDemand(e.ctx, 70, 118, 5, done)).toBe(true);
  await settle();
  reads.shift()!(revision);
  await settle();
  expect(posts[0]!.body.usable).toBe(false);
  await online(2);
  posts.shift()!.answer({ version: 3 });
  await settle();
  expect(results).toHaveLength(2);   // a stale session cannot deliver the receipt
  expect(itemDemandBusy(e.ctx)).toBe(false);

  expect(await publishItemDemand(e.ctx, 70, 118, 5, done)).toBe(true);
  await settle();
  reads.shift()!({ soul_id: 8, item_id: 118, version: 2 });
  await settle();
  expect(results[2]).toBe("unavailable");   // the wrong actor's revision is rejected

  expect(await publishItemDemand(e.ctx, 70, 118, 21, done)).toBe(false);
  expect(await publishItemDemand(e.ctx, 70, 0, 5, done)).toBe(false);

  expect(await publishItemDemand(e.ctx, 70, 118, 5, done)).toBe(true);
  await settle();
  reads.shift()!(revision);
  await settle();
  for (let attempt = 1; attempt <= 3; attempt++) {
    expect(posts).toHaveLength(1);
    posts.shift()!.answer({}, 503);
    await settle();
  }
  expect(posts).toHaveLength(0);   // at most three attempts
  expect(itemDemandBusy(e.ctx)).toBe(false);
  expect(results[3]).toBe("unavailable");
});
