import { expect, test } from "bun:test";
import type { Pool } from "mysql2/promise";
import { createSoulObserveRoute } from "./routes/soul-observe.ts";
import { resolveCoreDialect } from "./core-dialect.ts";
const base = { player_guid: 42, player_name: "Testplayer", map: 0, x: 0, y: 0, event_kind: "quest", observation: "finished a quest" };
test('observed bots and legacy unknown actors are not human engagement', async () => {
  for (const kind of ['human','playerbot','unknown',undefined]) {
    const activities: unknown[][]=[];
    const db={execute:async(sql:string,args:unknown[])=>{
      if(sql.startsWith('SELECT'))return [[{id:3}],[]];
      if(sql.includes('INSERT INTO soul_activity_event'))activities.push(args);
      return [{affectedRows:1},[]];
    }} as unknown as Pool;
    const route=createSoulObserveRoute(()=>db,()=>100000);
    const r=await route.request('/',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
      ...base,actor_kind:kind,witnesses:{captured_at_ms:100000,instance:0,phase:1,character_guids:[7],creature_guids:[]}
    })});
    expect(r.status).toBe(200);
    expect(activities).toHaveLength(1);
    expect(activities[0]?.[4]).toBe(kind==='human');
    expect(JSON.parse(activities[0]?.[7] as string).actor_kind).toBe(kind??'unknown');
  }
});
test("legacy and stale observations do not query or write guessed witnesses", async () => {
  const route = createSoulObserveRoute(() => { throw new Error("must not touch database"); }, () => 100_000);
  for (const witnesses of [undefined, { captured_at_ms: 0, instance: 1, phase: 1, character_guids: [7], creature_guids: [] }]) {
    const response = await route.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...base, witnesses }) });
    expect(response.status).toBe(200);
    expect((await response.json() as { observers_notified: number }).observers_notified).toBe(0);
  }
});
test("only explicitly witnessed mapped actors receive memories", async () => {
  const memories: unknown[][] = [];
  const db = { execute: async (sql: string, args: unknown[]) => {
    if (sql.startsWith("SELECT")) { expect(args).toEqual([7]); return [[{ id: 3 }], []]; }
    if (sql.startsWith("INSERT INTO memory")) memories.push(args);
    return [{ affectedRows: 1 }, []];
  } } as unknown as Pool;
  const route = createSoulObserveRoute(() => db, () => 100_000);
  const response = await route.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
    ...base, witnesses: { captured_at_ms: 100_000, instance: 5, phase: 1, character_guids: [7, 7], creature_guids: [] },
  }) });
  expect((await response.json() as { observers_notified: number }).observers_notified).toBe(1);
  expect(memories).toHaveLength(1);
  expect(memories[0]?.[1]).toBe(3);
});
test("WoW Forever falls back to a live-position radius only when no witnesses are sent", async () => {
  const queries: string[] = [], memories: unknown[][] = [];
  const db = { execute: async (sql: string, args: unknown[]) => {
    if (sql.trimStart().startsWith("SELECT")) { queries.push(sql); expect(args).toEqual([0, 0, 0]); return [[{ id: 4 }], []]; }
    if (sql.startsWith("INSERT INTO memory")) memories.push(args);
    return [{ affectedRows: 1 }, []];
  } } as unknown as Pool;
  const forever = () => resolveCoreDialect({ AI_MMO_CORE_DIALECT: "forever" });
  const route = createSoulObserveRoute(() => db, () => 100_000, forever);
  const response = await route.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(base) });
  expect((await response.json() as { observers_notified: number }).observers_notified).toBe(1);
  expect(queries[0]).toContain("LEFT JOIN characters.characters ch");
  expect(memories[0]?.[1]).toBe(4);
  const stale = await route.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
    ...base, witnesses: { captured_at_ms: 0, instance: 1, phase: 1, character_guids: [7], creature_guids: [] },
  }) });
  expect((await stale.json() as { observers_notified: number }).observers_notified).toBe(0);
  expect(queries).toHaveLength(1);
});
