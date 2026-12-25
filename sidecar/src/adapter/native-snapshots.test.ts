// F21 on Forever: the objective / activity / quest-cancellation lines come from
// the engine's adapter readers and go through the unchanged 3.3.5 parsers.

import { afterEach, expect, test } from "bun:test";
import { readNativeActivity, readNativeObjective, readNativeQuestCancellation } from "../native-objective-reader.ts";
import { createAdapterRuntime } from "./controllers/index.ts";

const originalDialect = process.env.AI_MMO_CORE_DIALECT;
afterEach(() => {
  if (originalDialect === undefined) delete process.env.AI_MMO_CORE_DIALECT;
  else process.env.AI_MMO_CORE_DIALECT = originalDialect;
});

const options = { enabled: true, host: "unused", port: 1 };
const player = { guid: 42, name: "Kaelen", is_bot: true, generation: 2, team: 0 };

async function withEngine(lines: Record<string, string>, read: () => Promise<unknown>) {
  process.env.AI_MMO_CORE_DIALECT = "forever";
  const runtime = createAdapterRuntime();
  await runtime.dispatch("forever", [{ kind: "actor.session", player, online: true, generation: 2, native_generation: 7, observed_ms: Date.now() }], ["v2"]);
  const seen: Record<string, unknown>[] = [];
  const pending = read();
  for (let i = 0; i < 50; i++) {
    const actions = runtime.drain("forever", 16);
    for (const q of actions) {
      seen.push(q.action as Record<string, unknown>);
      const a = q.action as { kind: string; guid: number; generation: number; kinds: string[] };
      const data: Record<string, unknown> = {};
      for (const k of a.kinds) data[k] = { observed_at_ms: Date.now(), text: lines[k] };
      await runtime.dispatch("forever", [{ kind: "action.result", action_id: q.id, ok: a.generation === 2, data }]);
    }
    if (actions.length) break;
    await new Promise((r) => setTimeout(r, 1));
  }
  return { result: await pending, seen };
}

test("the objective line is read through soul.observe and parsed like 3.3.5", async () => {
  const line = "format=native-objective-v1 captured_ms=1000 quest_id=33 objective_index=1 target_set=1 target_distance=42.5 " +
    "moving=1 in_combat=0 strategy_new_rpg=1 strategy_follow=0 stuck_attempts=0 summon_on_group=1 read_ms=1200";
  const { result, seen } = await withEngine({ objective: line }, () => readNativeObjective(42, options));
  expect(seen[0]).toMatchObject({ kind: "soul.observe", guid: 42, generation: 2, kinds: ["objective"] });
  expect(result).toMatchObject({ available: true, age_ms: 200, quest_id: 33, objective_index: 1, target_distance: 42.5,
    moving: true, strategy_new_rpg: true, summon_on_group: true, completion_certified: false });
});

test("activity and cancellation lines keep their exact formats", async () => {
  const activity = "gate_0=unknown gate_1=unknown gate_2=unknown gate_3=unknown gate_4=unknown gate_5=unknown " +
    "gate_6=unknown gate_7=unknown gate_8=unknown travel_index=3 detailed_move_index=6 party_index=7";
  const a = await withEngine({ activity }, () => readNativeActivity(42, options));
  expect(a.result).toMatchObject({ available: true, general: "unknown", travel: "unknown", party: "unknown" });
  const q = await withEngine({ quest_cancellation: "format=native-quest-cancellation-v1 unavailable=1 captured_ms=5 read_ms=5" },
    () => readNativeQuestCancellation(42, options));
  expect(q.result).toEqual({ available: false, reason: "not_observed" });
});

test("disabled still fails before the engine; an unknown body is unreachable", async () => {
  process.env.AI_MMO_CORE_DIALECT = "forever";
  expect(await readNativeObjective(42, { ...options, enabled: false })).toEqual({ available: false, reason: "disabled" });
  createAdapterRuntime();
  expect(await readNativeObjective(77, options)).toEqual({ available: false, reason: "unreachable" });
});
