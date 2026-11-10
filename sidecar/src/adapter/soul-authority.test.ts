// Port of lua/tests/soul_authority_test.lua: accept, refusal, failure, stale
// state, overlap, timeout, claim failure, and witnessed speech whose delivery
// evidence is retried without repeating the speech.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { BOOT, ChatEngine, status, stub, type Call } from "./chat-fixtures.ts";
import { featureRoutes } from "./feature-routes.ts";
import { AUTHORITY_LINES, authorityEnabled, candidates, DUEL_OPTION } from "./soul-authority.ts";
import type { ChatAuthority } from "./chat-observe.ts";

const original = { ...featureRoutes };
const env = { ...process.env };
afterEach(() => {
  Object.assign(featureRoutes, original);
  for (const k of ["AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED", "AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS", "AI_MMO_SOUL_DUEL_ENABLED"]) {
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
});

const human = { guid: 1, name: "Human", level: 20, race: 1, class: 1, o: 0, is_bot: false, map: 0, zone: 12, x: 0, y: 0, z: 0, generation: 4, team: 0 };
const bot = { guid: 2, name: "Soulbot", level: 20, race: 1, class: 1, o: 0, map: 0, zone: 12, x: 3, y: 0, z: 0, is_bot: true, generation: 7, team: 0 };

const ungrouped = { grouped: false, bot_in_other_group: false, sender_is_leader: false, allow_all_proven: false, in_lfg: false, in_dungeon: false, member_count: 0 };

function authority(over: Partial<ChatAuthority> = {}): ChatAuthority {
  return {
    observed_at_ms: 1, enrolled: true, ledger: "ledger-1", snapshot: "snap-1", peer_is_bot: false,
    peer_alive: true, bot_alive: true, peer_in_combat: false, bot_in_combat: false, near15: true, near25: true,
    peer_selected_guid: 0, group: ungrouped, ...over,
  };
}

interface World {
  engine: ChatEngine;
  calls: Call[];
  auth: ChatAuthority;
  native: Record<string, unknown> | null;
  decide: (body: Record<string, unknown>) => unknown | Promise<unknown>;
  claim: (body: Record<string, unknown>) => unknown | Promise<unknown>;
  delivery: (body: Record<string, unknown>) => unknown;
}

async function world(): Promise<World> {
  process.env.AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS = "2";
  const engine = new ChatEngine("forever");
  const w: World = {
    engine, calls: [], auth: authority(), native: null,
    decide: () => ({ choice: "decline", action: null, say: "no", reason: "busy" }),
    claim: () => ({ action: "invite" }),
    delivery: () => ({ recorded: true }),
  };
  stub("soulAuthority", w.calls, {
    "/decide": (b) => w.decide(b),
    "/claim": (b) => w.claim(b),
    "/receipt": () => ({ recorded: true }),
    "/delivery": (b) => w.delivery(b),
  });
  stub("playerbot", w.calls, {
    "/lookup": (b) => ({ soul_id: Number(b.character_guid) === 2 ? 77 : null }),
    "/whisper-delivery": () => ({ ok: true }),
  });
  engine.readers.chat_authority = () => w.auth as unknown as Record<string, unknown>;
  engine.readers.chat_context = () => (w.native ? { ready: true, ...w.native } : { ready: false, observed_at_ms: engine.now() });
  engine.readers.chat_audience = () => ({ observed_at_ms: 1, scope: "0:0:0:1:12", can_say: true, in_group: false, attending: false, shares: [] });
  engine.responders["bot.group"] = () => ({ ok: true, data: { status: "dispatched" } });
  await engine.send([
    { kind: "world.snapshot", humans: [human], bots: [bot], creatures: [] },
  ]);
  return w;
}

function whisper(w: World, text = "invite?") {
  return w.engine.send([{ kind: "player.chat", player: human, channel: "whisper", text, target: bot }]);
}

const paths = (w: World) => w.calls.filter((c) => c.route === "soulAuthority").map((c) => c.path);

describe("soul authority (02_soul_authority.lua)", () => {
  test("enabled for the configured canary, and for every mapped soul only on explicit opt-in", () => {
    expect(authorityEnabled(2, { AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS: "2" })).toBe(true);
    expect(authorityEnabled(3, { AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS: "2" })).toBe(false);
    expect(authorityEnabled(3, { AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS: "2", AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED: "1" })).toBe(true);
    expect(authorityEnabled(12, { AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS: "1, 12;30" })).toBe(true);
  });

  test("candidates: single-bot group commands for a human, a duel only when enabled and eligible", () => {
    const free = candidates("forever", authority(), {});
    expect(free.options.map((o) => o.action)).toEqual(["invite", "accept"]);
    expect(free.options[0]!.description).toBe("I will send you a party invitation.");
    const led = candidates("forever", authority({ group: { ...ungrouped, grouped: true, sender_is_leader: true, allow_all_proven: true, member_count: 2 } }), {});
    expect(led.options.map((o) => o.action)).toEqual(["follow", "leave"]);
    // Forever's leave needs owner authority; an unproven grouped leader gets no leave command.
    expect(candidates("forever", authority({ group: { ...ungrouped, grouped: true, member_count: 2 } }), {}).options).toEqual([]);
    expect(candidates("forever", authority({ peer_is_bot: true }), {}).options).toEqual([]);
    const duel = candidates("forever", authority(), { AI_MMO_SOUL_DUEL_ENABLED: "1" });
    expect(duel.options.at(-1)).toEqual({ action: "duel", description: DUEL_OPTION });
    expect(candidates("forever", authority({ bot_in_combat: true }), { AI_MMO_SOUL_DUEL_ENABLED: "1" }).actions.duel).toBeUndefined();
    expect(candidates("forever", authority({ near15: false }), { AI_MMO_SOUL_DUEL_ENABLED: "1" }).actions.duel).toBeUndefined();
  });

  test("refusals and model errors never dispatch", async () => {
    for (const choice of ["decline", "clarify", "continue", "error"]) {
      const w = await world();
      w.decide = () => (choice === "error" ? status(503, { error: "x" }) : { choice, action: null, say: "no", reason: "r" });
      await whisper(w);
      expect(w.engine.of("bot.group")).toEqual([]);
      if (choice === "error") expect(w.engine.lines()).toEqual([AUTHORITY_LINES.no_response]);
      else expect(w.engine.of("bot.whisper").map((a) => a.text)).toEqual(["no"]);
      expect(paths(w)).not.toContain("/claim");
    }
  });

  test("the decide request carries the authority snapshot, options and heard context", async () => {
    const w = await world();
    await whisper(w);
    const decide = w.calls.find((c) => c.path === "/decide")!.body;
    expect(decide).toMatchObject({
      character_guid: 2, player_guid: 1, channel: "whisper", message: "invite?", snapshot: "snap-1", context: "",
      options: [
        { action: "invite", description: "I will send you a party invitation." },
        { action: "accept", description: "I will join your party if an invite or open party slot is available." },
      ],
    });
    expect(decide.chat_observation).toBeUndefined();
    expect(String(decide.decision_id)).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("accept: the permit dispatch comes first, the acceptance is spoken only after `dispatched`", async () => {
    const w = await world();
    w.decide = () => ({ choice: "accept", action: "invite", say: "sure", reason: "r" });
    await whisper(w);
    const kinds = w.engine.actions.map((a) => a.kind);
    expect(kinds.indexOf("bot.group")).toBeLessThan(kinds.indexOf("bot.whisper"));
    const group = w.engine.of("bot.group")[0]!;
    const id = String(w.calls.find((c) => c.path === "/decide")!.body.decision_id);
    expect(group).toMatchObject({ bot: 2, sender: 1, chat_command: "invite", soul_decision_id: id, correlation_id: id, snapshot: "snap-1" });
    expect(w.engine.of("bot.whisper").map((a) => a.text)).toEqual(["sure"]);
    expect(paths(w)).toEqual(["/decide", "/claim", "/delivery", "/receipt"]);
    expect(w.calls.find((c) => c.path === "/receipt")!.body).toMatchObject({ outcome: "issued", decision_id: id });
    expect(w.calls.find((c) => c.path === "/whisper-delivery")!.body).toMatchObject({ outcome: "native_accepted", correlation_id: id });
  });

  test("a stale combat state after thinking dispatches nothing", async () => {
    const w = await world();
    let release!: () => void;
    w.decide = () => new Promise((r) => { release = () => r({ choice: "accept", action: "invite", say: "sure", reason: "r" }); });
    await whisper(w);
    w.auth = authority({ peer_in_combat: true, snapshot: "snap-combat" });
    release();
    await w.engine.pump();
    expect(w.engine.of("bot.group")).toEqual([]);
    expect(w.engine.lines()).toEqual([AUTHORITY_LINES.changed]);
  });

  test("overlapping requests to one soul are refused with a transport status", async () => {
    const w = await world();
    let release!: () => void;
    w.decide = () => new Promise((r) => { release = () => r({ choice: "decline", action: null, say: "no", reason: "r" }); });
    await whisper(w);
    await whisper(w, "again?");
    expect(paths(w).filter((p) => p === "/decide")).toHaveLength(1);
    expect(w.engine.lines()).toEqual([AUTHORITY_LINES.busy]);
    release();
    await w.engine.pump();
    expect(w.engine.of("bot.group")).toEqual([]);
  });

  test("a rejected or uncertain dispatch never speaks the acceptance", async () => {
    for (const reply of [{ ok: true, data: { status: "rejected", reason: "soul_native_permit_rejected" } }, { ok: false, error: "actor_unavailable" }, "hold" as const]) {
      const w = await world();
      w.decide = () => ({ choice: "accept", action: "invite", say: "sure", reason: "r" });
      w.engine.responders["bot.group"] = () => reply;
      await whisper(w);
      if (reply === "hold") {
        // No engine answer before the ack registry gives up: uncertain, never retried.
        w.engine.advance(40_000);
        w.engine.runtime.drain("forever", 64);
        await w.engine.pump();
      }
      expect(w.engine.lines()).not.toContain("sure");
      expect(w.engine.lines().at(-1)).toBe(AUTHORITY_LINES.dispatch);
      expect(w.calls.find((c) => c.path === "/receipt")!.body.outcome).toBe(reply === "hold" ? "unknown" : "rejected");
      expect(w.engine.of("bot.group")).toHaveLength(1);
    }
  });

  test("timeout: an explicit notice, and a late answer dispatches nothing", async () => {
    const w = await world();
    let release!: () => void;
    w.decide = () => new Promise((r) => { release = () => r({ choice: "accept", action: "invite", say: "sure", reason: "r" }); });
    await whisper(w);
    await w.engine.fire(60_000);
    expect(w.engine.lines()).toEqual([AUTHORITY_LINES.timeout]);
    release();
    await w.engine.pump();
    expect(w.engine.of("bot.group")).toEqual([]);
    expect(paths(w)).not.toContain("/claim");
  });

  test("a failed claim is reported and dispatches nothing", async () => {
    const w = await world();
    w.decide = () => ({ choice: "accept", action: "invite", say: "sure", reason: "r" });
    w.claim = () => status(409, { error: "approval_not_current" });
    await whisper(w);
    expect(w.engine.lines()).toEqual([AUTHORITY_LINES.claim]);
    expect(w.engine.of("bot.group")).toEqual([]);
  });

  test("an action no longer available after thinking is not claimed", async () => {
    const w = await world();
    w.decide = () => ({ choice: "accept", action: "follow", say: "sure", reason: "r" });
    await whisper(w);
    expect(w.engine.lines()).toEqual([AUTHORITY_LINES.gone]);
    expect(paths(w)).not.toContain("/claim");
  });

  test("an empty soul line and an unenrolled body are explicit", async () => {
    const w = await world();
    w.decide = () => ({ choice: "decline", action: null, say: "", reason: "r" });
    await whisper(w);
    expect(w.engine.lines()).toEqual([AUTHORITY_LINES.empty]);
    const u = await world();
    u.auth = authority({ ledger: null, enrolled: false });
    await whisper(u);
    expect(u.engine.lines()).toEqual([AUTHORITY_LINES.unavailable]);
    expect(paths(u)).toEqual([]);
  });
});

describe("witnessed speech", () => {
  const native = (snapshot: string) => ({
    format: "native-directed-chat-context-v1", boot_id: BOOT, channel: "whisper", snapshot, character_guid: 2,
    native_generation: 41, recipient_guid: 1, recipient_native_generation: 0, map_id: 0, instance_id: 0, phase_mask: 1,
    recipient_map_id: 0, recipient_instance_id: 0, recipient_phase_mask: 1, observed_at_ms: 10_000,
  });

  test("the witness follows the one send; delivery evidence is retried unchanged without resending", async () => {
    const w = await world();
    w.native = native(`${BOOT}:whisper:2:41:1:0:0:0:1:0:0:1`);
    let attempts = 0;
    w.delivery = () => (++attempts === 1 ? status(503, {}) : { recorded: true });
    w.engine.responders["bot.directed_chat"] = (a) => ({
      ok: true,
      data: { ...native(String((a as { fence: { snapshot: string } }).fence.snapshot)), format: "native-directed-chat-delivery-v1",
        decision_id: (a as { decision_id: string }).decision_id, evidence_source: "native_target_whisper_packet", client_read_verified: false },
    });
    await whisper(w, "hello");
    const decide = w.calls.find((c) => c.path === "/decide")!.body;
    expect(decide.chat_observation).toEqual({ ...native(w.native.snapshot as string), actor_generation: 7 });
    expect(String(decide.snapshot)).toBe(`snap-1|${w.native.snapshot}`);
    const sends = w.engine.of("bot.directed_chat");
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({ bot: 2, to: 1, channel: "whisper", text: "no",
      fence: { snapshot: w.native.snapshot, observed_at_ms: 10_000, authority_snapshot: "snap-1" } });
    expect(w.engine.of("bot.whisper")).toEqual([]);
    await w.engine.fire(2_000);
    const rows = w.calls.filter((c) => c.path === "/delivery").map((c) => c.body);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual(rows[0]!);
    expect(rows[0]).toMatchObject({ outcome: "native_accepted", native_witness: { decision_id: decide.decision_id, actor_generation: 7 } });
    expect(w.engine.of("bot.directed_chat")).toHaveLength(1);
  });

  test("a changed native body or boot does not speak a stale response", async () => {
    const w = await world();
    w.native = native("old");
    let release!: () => void;
    w.decide = () => new Promise((r) => { release = () => r({ choice: "decline", action: null, say: "no", reason: "r" }); });
    await whisper(w, "hello");
    w.native = native("new-boot");
    release();
    await w.engine.pump();
    expect(w.engine.of("bot.directed_chat")).toEqual([]);
    expect(w.engine.lines()).toEqual([AUTHORITY_LINES.changed]);
  });

  test("witnessed_only requests never fall back to a plain whisper", async () => {
    const w = await world();
    const { handleAuthority } = await import("./soul-authority.ts");
    const outcomes: unknown[] = [];
    const probe = w.engine.runtime;
    let started: boolean | undefined;
    probe.register({
      name: "probe", kinds: ["player.command"],
      handle(ctx) {
        ctx.background("probe", async (bg) => {
          started = await handleAuthority(bg, {
            player: human, bot, message: "hey", channel: "whisper", decision_id: "00000000-0000-4000-8000-000000000009",
            witnessed_only: true, on_delivery: (o) => outcomes.push(o),
          });
        });
      },
    });
    await w.engine.send([{ kind: "player.command", player: human, text: ".probe" }]);
    expect(started).toBe(true);
    expect(w.engine.of("bot.whisper")).toEqual([]);
    expect(outcomes).toEqual([{ delivered: false }]);
    expect(w.calls.find((c) => c.path === "/delivery")!.body).toMatchObject({ outcome: "unknown" });
  });
});

describe("directed /say through soul authority", () => {
  test("the selection must still hold when the soul answers", async () => {
    const w = await world();
    w.auth = authority({ peer_selected_guid: 2 });
    let release!: () => void;
    w.decide = () => new Promise((r) => { release = () => r({ choice: "decline", action: null, say: "hey", reason: "r" }); });
    await w.engine.send([{ kind: "player.chat", player: human, channel: "say", text: "hello there", selected_guid: 2 }]);
    expect(w.calls.find((c) => c.path === "/decide")!.body).toMatchObject({ channel: "say" });
    w.auth = authority({ peer_selected_guid: 0 });
    release();
    await w.engine.pump();
    expect(w.engine.of("bot.say")).toEqual([]);
    expect(w.engine.lines()).toEqual([AUTHORITY_LINES.changed]);
  });

  test("unwitnessed /say speaks only to the selecting human, and stays an unknown delivery", async () => {
    const w = await world();
    w.auth = authority({ peer_selected_guid: 2 });
    w.decide = () => ({ choice: "continue", action: null, say: "hey", reason: "r" });
    await w.engine.send([{ kind: "player.chat", player: human, channel: "say", text: "hello there", selected_guid: 2 }]);
    expect(w.engine.of("bot.say")).toEqual([{ kind: "bot.say", bot: 2, text: "hey", selected_by: 1 }]);
    expect(w.calls.find((c) => c.path === "/delivery")!.body).toMatchObject({ outcome: "unknown" });
  });
});

beforeEach(() => {
  delete process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED;
  delete process.env.AI_MMO_SOUL_DUEL_ENABLED;
});
