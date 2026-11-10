// Sidecar-side parts of lua/tests/playerbot_group_test.lua and
// soul_native_group_test.lua: classification, planning against observed state,
// and the permit-carrying dispatch. Snapshot reading, fan-out, polling and the
// follow-after-group step are engine reflexes on both realms (native tests).

import { describe, expect, test } from "bun:test";
import { ChatEngine } from "./chat-fixtures.ts";
import { classifyGroupRequest, dispatchGroup, planGroup, type GroupDispatch } from "./group-dispatch.ts";
import type { AdapterContext } from "./runtime.ts";

const free = { grouped: false, bot_in_other_group: false, sender_is_leader: false, allow_all_proven: false, in_lfg: false, in_dungeon: false, member_count: 0 };
const ledUnproven = { ...free, grouped: true, sender_is_leader: true, member_count: 2 };
const ledProven = { ...ledUnproven, allow_all_proven: true };

describe("group.classify (playerbot_group.lua)", () => {
  test("plain phrase table, first match wins", () => {
    const cases: Array<[string, unknown]> = [
      ["what's the party status?", { kind: "status" }],
      ["Who is in the party", { kind: "status" }],
      ["please leave the group", { kind: "leave" }],
      ["disband", { kind: "leave" }],
      ["lfg", { kind: "queue" }],
      ["can you queue us", { kind: "queue" }],
      ["let's run a dungeon", { kind: "queue" }],
      ["fill the party please", { kind: "queue" }],
      ["can you tank", { kind: "role", role: "tank" }],
      ["be our healer", { kind: "role", role: "healer" }],
      ["you go dps", { kind: "role", role: "damage" }],
      ["what role are you", { kind: "role", role: "auto" }],
      ["follow me", { kind: "follow" }],
      ["come with me", { kind: "follow" }],
      ["invite me", { kind: "invite" }],
      ["send me an invite", { kind: "invite" }],
      ["join my party", { kind: "accept" }],
      ["group up?", { kind: "accept" }],
      ["inv me", null],
      ["hello", null],
      ["   ", null],
    ];
    for (const [text, intent] of cases) expect([text, classifyGroupRequest(text)] as unknown[]).toEqual([text, intent]);
    expect(classifyGroupRequest("x".repeat(501))).toBeNull();
    // "queue" outranks "follow"; "tank" outranks "invite".
    expect(classifyGroupRequest("follow me into the queue")).toEqual({ kind: "queue" });
    expect(classifyGroupRequest("invite me as tank")).toEqual({ kind: "role", role: "tank" });
  });
});

describe("group.plan per core", () => {
  test("follow: join first when ungrouped, never follow without proven ownership", () => {
    const acoreJoin = planGroup("acore", { kind: "follow" }, free);
    expect([acoreJoin.chat_command, acoreJoin.completion, acoreJoin.follow_after_group]).toEqual(["lfg 5", "follow_after_group", true]);
    expect(planGroup("acore", { kind: "follow" }, ledUnproven).chat_command).toBeNull();
    expect(planGroup("acore", { kind: "follow" }, ledProven).chat_command).toBe("follow");

    const foreverJoin = planGroup("forever", { kind: "follow" }, free);
    expect([foreverJoin.chat_command, foreverJoin.completion, foreverJoin.follow_after_group]).toEqual(["accept", "follow_after_group", true]);
    expect(planGroup("forever", { kind: "follow" }, ledUnproven).chat_command).toBeNull();
    expect(planGroup("forever", { kind: "follow" }, ledProven).chat_command).toBe("follow");
  });

  test("party fill is bounded to four and uses each core's own command", () => {
    expect(planGroup("acore", { kind: "queue" }, free)).toMatchObject({ chat_command: "lfg 5", fanout_limit: 4, completion: "party_filled" });
    expect(planGroup("forever", { kind: "queue" }, free)).toMatchObject({ chat_command: "lfg_fill", fanout_limit: 4, completion: "party_filled" });
    expect(planGroup("forever", { kind: "invite" }, { ...free, bot_in_other_group: true }).chat_command).toBeNull();
  });
});

async function run<T>(engine: ChatEngine, work: (ctx: AdapterContext) => Promise<T>): Promise<T> {
  let out!: T;
  engine.runtime.register({
    name: `probe-${Math.random()}`, kinds: ["player.command"],
    handle(ctx) { ctx.background("probe", async (bg) => { out = await work(bg); }); },
  });
  await engine.send([{ kind: "player.command", player: { guid: 1, name: "H" }, text: ".probe" }]);
  return out;
}

describe("group.dispatch", () => {
  const plan = planGroup("forever", { kind: "invite" }, free);
  const d: GroupDispatch = { bot: 2, sender: 1, plan, correlation_id: "00000000-0000-4000-8000-000000000001" };

  test("an approved command carries its permit and the snapshot it was approved against", async () => {
    const engine = new ChatEngine();
    engine.responders["bot.group"] = () => ({ ok: true, data: { status: "dispatched" } });
    const result = await run(engine, (ctx) => dispatchGroup(ctx, { ...d, soul_decision_id: d.correlation_id, snapshot: "snap" }));
    expect(result).toEqual({ status: "dispatched" });
    expect(engine.of("bot.group")).toEqual([{
      kind: "bot.group", bot: 2, sender: 1, chat_command: "invite", completion: "grouped",
      acknowledgement: "I will send you a party invitation.", correlation_id: d.correlation_id, timeout_ms: 4000,
      fanout_limit: 1, follow_after_group: false, soul_decision_id: d.correlation_id, snapshot: "snap",
    }]);
  });

  test("an unapproved command carries no permit; engine statuses pass through", async () => {
    for (const [reply, expected] of [
      [{ ok: true, data: { status: "busy" } }, { status: "busy" }],
      [{ ok: true, data: { status: "rejected", reason: "soul_native_permit_rejected" } }, { status: "rejected", reason: "soul_native_permit_rejected" }],
      [{ ok: false, error: "actor_unavailable" }, { status: "rejected", reason: "actor_unavailable" }],
    ] as const) {
      const engine = new ChatEngine();
      engine.responders["bot.group"] = () => reply as never;
      expect(await run(engine, (ctx) => dispatchGroup(ctx, d))).toEqual(expected as never);
      expect(engine.of("bot.group")[0]).not.toHaveProperty("soul_decision_id");
    }
  });
});
