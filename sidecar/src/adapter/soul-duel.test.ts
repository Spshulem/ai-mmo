// Port of lua/tests/soul_duel_test.lua: request parsing, gating, the claim,
// native duel.event receipts strictly in order, and the 5 s no-request timer.

import { afterEach, describe, expect, test } from "bun:test";
import { ChatEngine, status, stub, type Call } from "./chat-fixtures.ts";
import { featureRoutes } from "./feature-routes.ts";
import { DUEL_LINES, isDuelRelated, isDuelRequest } from "./soul-duel.ts";

const original = { ...featureRoutes };
afterEach(() => {
  Object.assign(featureRoutes, original);
  delete process.env.AI_MMO_SOUL_DUEL_ENABLED;
  delete process.env.AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS;
});

const player = { guid: 1, name: "Human", level: 20, map: 0, zone: 1, x: 0, y: 0, z: 0, generation: 1, team: 0 };
const bot = { guid: 2, name: "Bot", level: 20, class: 1, map: 0, zone: 1, x: 3, y: 0, z: 0, is_bot: true, generation: 1, team: 0 };

interface World {
  engine: ChatEngine;
  calls: Call[];
  near15: boolean;
  claim: () => unknown;
  receipt: () => unknown;
}

async function world(): Promise<World> {
  process.env.AI_MMO_SOUL_DUEL_ENABLED = "1";
  const engine = new ChatEngine("forever");
  const w: World = { engine, calls: [], near15: true, claim: () => ({ dispatch: true, say: "x" }), receipt: () => ({ state: "x" }) };
  stub("playerbot", w.calls, {
    "/lookup": () => ({ soul_id: 9 }),
    "/chat": () => ({ say: "chat" }),
    "/whisper-delivery": () => ({ ok: true }),
    "/duel/claim": () => w.claim(),
    "/duel/receipt": () => w.receipt(),
  });
  engine.readers.chat_authority = () => ({
    observed_at_ms: 1, enrolled: false, ledger: null, snapshot: "s", peer_is_bot: false, peer_alive: true, bot_alive: true,
    peer_in_combat: false, bot_in_combat: false, near15: w.near15, near25: true, peer_selected_guid: 0,
    group: { grouped: false, bot_in_other_group: false, sender_is_leader: false, allow_all_proven: false, in_lfg: false, in_dungeon: false, member_count: 0 },
  });
  engine.readers.body = () => ({ alive: true, in_combat: false, moving: false });
  await engine.send([{ kind: "world.snapshot", humans: [player], bots: [bot], creatures: [] }]);
  return w;
}

const ask = (w: World, text: string) => w.engine.send([{ kind: "player.chat", player, channel: "whisper", text, target: bot }]);
const duel = (w: World, phase: "requested" | "started" | "ended", challenger: object, target: object, end_type?: string) =>
  w.engine.send([{ kind: "duel.event", phase, challenger, target, ...(end_type ? { end_type } : {}) }]);
const receipts = (w: World) => w.calls.filter((c) => c.path === "/duel/receipt").map((c) => c.body.state);
const challenges = (w: World) => w.engine.of("bot.duel_challenge");
const whispers = (w: World) => w.engine.of("bot.whisper").map((a) => a.text);

describe("chat duels (05_soul_duel.lua)", () => {
  test("explicit requests only", () => {
    for (const s of ["duel", "duel me", "DUEL ME HERE", "duel me now", "can we duel?", "let's duel!"]) expect(isDuelRequest(s)).toBe(true);
    for (const s of ["don't duel me", "no duel", "duel someone else", "I won a duel", "can we trade?"]) expect(isDuelRequest(s)).toBe(false);
    expect(isDuelRelated("I won a duel")).toBe(true);
    expect(isDuelRelated("Dueling later?")).toBe(true);
    expect(isDuelRelated("the duelist's hat")).toBe(true);
    expect(isDuelRelated("fonduel")).toBe(false);
  });

  test("ambiguous, negative, disabled and ineligible requests send no challenge", async () => {
    const w = await world();
    await ask(w, "duel me at the gate");
    await ask(w, "don't duel me");
    process.env.AI_MMO_SOUL_DUEL_ENABLED = "0";
    await ask(w, "duel");
    process.env.AI_MMO_SOUL_DUEL_ENABLED = "1";
    w.near15 = false;
    await ask(w, "duel");
    expect(challenges(w)).toEqual([]);
    expect(whispers(w)).toEqual([DUEL_LINES.guidance, DUEL_LINES.guidance, DUEL_LINES.disabled, DUEL_LINES.ineligible]);
    expect(w.calls.some((c) => c.path === "/duel/claim" || c.path === "/chat")).toBe(false);
  });

  test("a claimed request casts once; native events post requested, started, completed in order", async () => {
    const w = await world();
    await ask(w, "DUEL ME HERE");
    expect(w.calls.find((c) => c.path === "/duel/claim")!.body).toMatchObject({ character_guid: 2, player_guid: 1 });
    const id = w.calls.find((c) => c.path === "/duel/claim")!.body.intent_id;
    expect(challenges(w)).toEqual([{ kind: "bot.duel_challenge", bot: 2, target: 1, decision_id: id as string }]);
    await ask(w, "duel me now");
    expect(whispers(w)).toEqual([DUEL_LINES.busy]);
    expect(challenges(w)).toHaveLength(1);
    await duel(w, "requested", bot, player);
    await duel(w, "started", bot, player);
    await duel(w, "ended", player, bot, "won");
    expect(receipts(w)).toEqual(["requested", "started", "completed"]);
    expect(whispers(w).slice(1)).toEqual([DUEL_LINES.requested, DUEL_LINES.started, DUEL_LINES.completed]);
    // Terminal: native events are not replayable.
    await duel(w, "ended", player, bot, "won");
    expect(receipts(w)).toHaveLength(3);
    // The job is gone: a new request can start.
    await ask(w, "duel");
    expect(challenges(w)).toHaveLength(2);
  });

  test("an end before the start, or an interrupted duel, is reported as interrupted", async () => {
    const w = await world();
    await ask(w, "duel");
    await duel(w, "requested", bot, player);
    await duel(w, "ended", bot, player, "interrupted");
    expect(receipts(w)).toEqual(["requested", "interrupted"]);
    expect(whispers(w).at(-1)).toBe(DUEL_LINES.interrupted);
  });

  test("a lost or duplicate claim casts nothing", async () => {
    for (const reply of [status(500, {}), { dispatch: false, say: "still handling a duel request - give me a moment" }]) {
      const w = await world();
      w.claim = () => reply;
      await ask(w, "duel");
      expect(challenges(w)).toEqual([]);
      expect(whispers(w)).toEqual([DUEL_LINES.unclaimed]);
    }
  });

  test("actors gone or no longer eligible after the claim: indeterminate, no cast", async () => {
    const w = await world();
    let release!: (v: unknown) => void;
    w.claim = () => new Promise((r) => { release = r; });
    await ask(w, "duel");
    w.near15 = false;
    release({ dispatch: true });
    await w.engine.pump();
    expect(challenges(w)).toEqual([]);
    expect(receipts(w)).toEqual(["indeterminate"]);
  });

  test("no native request within 5 s: indeterminate and an honest whisper", async () => {
    const w = await world();
    await ask(w, "duel");
    expect(challenges(w)).toHaveLength(1);
    await w.engine.fire(5_000);
    expect(receipts(w)).toEqual(["indeterminate"]);
    expect(whispers(w).at(-1)).toBe(DUEL_LINES.no_request);
    await duel(w, "requested", bot, player);
    expect(receipts(w)).toEqual(["indeterminate"]);
    for (const line of whispers(w)) expect(line.toLowerCase()).not.toMatch(/goldshire|heading out/);
  });

  test("the 10 minute limit ends a started duel as indeterminate", async () => {
    const w = await world();
    await ask(w, "duel");
    await duel(w, "requested", bot, player);
    await duel(w, "started", bot, player);
    await w.engine.fire(600_000);
    expect(receipts(w)).toEqual(["requested", "started", "indeterminate"]);
  });

  test("a failed receipt stops the chain instead of reordering later evidence", async () => {
    const w = await world();
    w.receipt = () => status(500, {});
    await ask(w, "duel");
    await duel(w, "requested", bot, player);
    w.receipt = () => ({ state: "started" });
    await duel(w, "started", bot, player);
    await duel(w, "ended", bot, player, "won");
    expect(receipts(w)).toEqual(["requested"]);
  });

  test("a duel accepted through soul authority skips the authority loop and challenges", async () => {
    process.env.AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS = "2";
    const w = await world();
    const calls = w.calls;
    stub("soulAuthority", calls, {
      "/decide": (b) => ({ choice: "accept", action: "duel", say: "you're on", reason: "r", decision_id: b.decision_id }),
      "/claim": () => ({ action: "duel" }),
      "/receipt": () => ({ recorded: true }),
      "/delivery": () => ({ recorded: true }),
    });
    w.engine.readers.chat_authority = () => ({
      observed_at_ms: 1, enrolled: true, ledger: "l", snapshot: "s", peer_is_bot: false, peer_alive: true, bot_alive: true,
      peer_in_combat: false, bot_in_combat: false, near15: true, near25: true, peer_selected_guid: 0,
      group: { grouped: true, bot_in_other_group: false, sender_is_leader: false, allow_all_proven: false, in_lfg: false, in_dungeon: false, member_count: 2 },
    });
    w.engine.readers.chat_context = () => ({ ready: false, observed_at_ms: 1 });
    await ask(w, "wanna duel?");
    const decide = calls.find((c) => c.path === "/decide")!.body;
    expect((decide.options as Array<{ action: string }>).map((o) => o.action)).toEqual(["duel"]);
    expect(calls.find((c) => c.path === "/duel/claim")!.body.intent_id).toBe(decide.decision_id);
    expect(challenges(w)).toHaveLength(1);
    // The duel flow speaks for itself; the soul's acceptance line is not delivered.
    expect(whispers(w)).not.toContain("you're on");
    expect(calls.find((c) => c.path === "/receipt")!.body.outcome).toBe("unknown");
  });
});
