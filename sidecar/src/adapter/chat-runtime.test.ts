// Port of lua/tests/chat_runtime_test.lua. The engine-side shares() predicate
// (channel membership, mute, ignore) is a native reader here, so tests pass it
// in; the sidecar side keeps the epochs, scopes, TTLs, offers and bounds.

import { describe, expect, test } from "bun:test";
import { ChatEngine } from "./chat-fixtures.ts";
import {
  accept, attend, attending, auditSafe, capture, context, heardSpeakers, isAcceptance, mayReply, observe, offer,
  releaseAttention, resolve, SCAN_WINDOW,
} from "./chat-runtime.ts";
import type { PlayerRef } from "./protocol.ts";
import type { AdapterContext } from "./runtime.ts";

const base = { level: 2, map: 0, zone: 1, x: 0, y: 0, z: 0, team: 0, generation: 1, is_bot: true };
const player = (name: string, guid: number, over: Partial<PlayerRef> = {}): PlayerRef =>
  ({ ...base, name, guid, race: 0, class: 0, o: 0, ...over }) as PlayerRef;

async function setup(bodies: PlayerRef[]) {
  const engine = new ChatEngine("forever", []);
  let ctx!: AdapterContext;
  engine.runtime.register({ name: "probe", kinds: ["player.command"], handle(c) { ctx = c.queued(); } });
  await engine.send([{ kind: "player.command", player: { guid: 1, name: "x" }, text: ".probe" }]);
  const world = (list: PlayerRef[]) => engine.send([{ kind: "world.snapshot", humans: [], bots: list, creatures: [] }]);
  await world(bodies);
  return { engine, ctx, world };
}

const everyone = () => true;
const live = { human_in_group: false, bot_in_group: false, shares: true };

describe("chat runtime (01_chat_runtime.lua)", () => {
  test("references survive a fresh view, but not a logout or a relogin", async () => {
    const a = player("Alpha", 1);
    const { engine, ctx } = await setup([a]);
    const ref = capture(a);
    expect(resolve(ctx, ref)).toMatchObject({ guid: 1, generation: 1 });
    engine.advance(1);
    await engine.send([{ kind: "actor.session", player: a, online: false, generation: 1, native_generation: 0, observed_ms: engine.now() }]);
    expect(resolve(ctx, ref)).toBeNull();
    engine.advance(1);
    await engine.send([{ kind: "actor.session", player: { ...a, generation: 2 }, online: true, generation: 2, native_generation: 0, observed_ms: engine.now() }]);
    expect(resolve(ctx, ref)).toBeNull();
  });

  test("public history: heard once, scoped, expiring; audit provenance is stricter", async () => {
    const a = player("Alpha", 1), b = player("Beta", 2), c = player("Gamma", 3);
    const { engine, ctx, world } = await setup([a, b, c]);
    observe(ctx, a, "anyone questing?", [b], false, 0);
    expect(auditSafe(ctx, b, everyone)).toBe(false);
    expect(context(ctx, b, everyone)).toEqual([{ speaker: "Alpha", text: "anyone questing?" }]);
    expect(heardSpeakers(ctx, b)).toEqual([1]);
    expect(context(ctx, c, everyone)).toEqual([]);
    expect(context(ctx, b, () => false)).toEqual([]);
    await world([a, { ...b, zone: 2 }, c]);
    expect(context(ctx, { ...b, zone: 2 }, everyone)).toEqual([]);
    await world([a, b, c]);

    offer(ctx, a, [b], "general", everyone);
    expect(accept(ctx, b, a, "im down", live)).toBe("invite me");
    expect(accept(ctx, b, a, "im down", live)).toBeNull();
    offer(ctx, a, [b], "general", everyone);
    engine.advance(181_000);
    expect(accept(ctx, b, a, "yes", live)).toBeNull();
    expect(context(ctx, b, everyone)).toEqual([]);
    expect(auditSafe(ctx, b, everyone)).toBe(true);

    const safe = observe(ctx, a, "synthetic fixture", [b], true, 0);
    safe.audit_safe = true;
    expect(auditSafe(ctx, b, everyone)).toBe(true);
    const tainted = observe(ctx, a, "reply derived from human text", [b], true, 1);
    tainted.audit_safe = false;
    expect(auditSafe(ctx, b, everyone)).toBe(false);
    expect(accept(ctx, c, a, "sure", live)).toBeNull();
    expect(mayReply(2)).toBe(false);
    expect(mayReply(1)).toBe(true);
  });

  test("acceptance needs live eligibility and, for General offers, a shared channel", async () => {
    const a = player("Alpha", 1), b = player("Beta", 2);
    const { ctx } = await setup([a, b]);
    expect(isAcceptance("Yes!")).toBe(true);
    expect(isAcceptance("yes please")).toBe(false);
    for (const state of [{ ...live, bot_in_group: true }, { ...live, human_in_group: true }, { ...live, shares: false }]) {
      offer(ctx, a, [b], "general", everyone);
      expect(accept(ctx, b, a, "yes", state)).toBeNull();
    }
    offer(ctx, a, [b], "whisper");
    expect(accept(ctx, b, a, "yes", { human_in_group: false, bot_in_group: false })).toBe("invite me");
    offer(ctx, a, [b], "general", everyone);
    expect(accept(ctx, b, { ...a, level: 9 }, "yes", live)).toBeNull();
  });

  test("a 3,000-body realm: the bounded audience covers human headroom and never bypasses membership", async () => {
    const a = player("Alpha", 1);
    const crowd = Array.from({ length: SCAN_WINDOW + 1 }, (_, i) => player(`Crowd${i + 1}`, 100 + i));
    const { ctx } = await setup([a, ...crowd]);
    observe(ctx, a, "public fixture", crowd, true, 0);
    expect(context(ctx, crowd[999]!, everyone)).toHaveLength(1);
    expect(context(ctx, crowd[SCAN_WINDOW - 1]!, everyone)).toHaveLength(1);
    expect(context(ctx, crowd[SCAN_WINDOW]!, everyone)).toHaveLength(0);
    offer(ctx, a, crowd, "general", everyone);
    expect(accept(ctx, crowd[999]!, a, "yes", live)).toBe("invite me");
    const member = (viewer: number, speaker: number) => viewer !== crowd[999]!.guid && speaker === a.guid;
    observe(ctx, a, "private fixture must not leak", crowd, true, 0);
    expect(context(ctx, crowd[999]!, member)).toEqual([]);
  });

  test("attention is bounded, released, and voided by a login or logout", async () => {
    const b = player("Beta", 2);
    const { engine, ctx } = await setup([b]);
    attend(ctx, 2, 120);
    expect(attending(ctx, 2)).toBe(true);
    engine.advance(121_000);
    expect(attending(ctx, 2)).toBe(false);
    attend(ctx, 2, 5_000);
    engine.advance(601_000);
    expect(attending(ctx, 2)).toBe(false);
    attend(ctx, 2, 30);
    releaseAttention(ctx, 2);
    expect(attending(ctx, 2)).toBe(false);
    attend(ctx, 2, 30);
    await engine.send([{ kind: "player.logout", player: b }]);
    expect(attending(ctx, 2)).toBe(false);
  });
});
