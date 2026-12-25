// Decision assertions of lua/tests/playerbot_coordination_test.lua, ported to the
// Forever coordination controller. A fake engine answers coordination_context,
// bot.coordinate, group.set_leader and bot.group_chat the way AiSoulCoordination.cpp
// does; completion polling and witnesses are engine reflexes (C++ tests).

import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { classify } from "./coordination-classify.ts";
import { createAdapterRuntime } from "./controllers/index.ts";
import { featureRoutes } from "./feature-routes.ts";
import type { AdapterRuntime } from "./runtime.ts";

const original = { ...featureRoutes };
const originalEnv = process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED;
afterEach(() => {
  Object.assign(featureRoutes, original);
  if (originalEnv === undefined) delete process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED;
  else process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED = originalEnv;
});

type Body = Record<string, unknown>;
type Handler = (body: Body) => { status?: number; json: unknown } | Promise<{ status?: number; json: unknown }> | null;

function stub(name: keyof typeof featureRoutes, handlers: Record<string, Handler>, calls: { path: string; body: Body }[]) {
  const route = new Hono();
  route.post("/*", async (c) => {
    const body = (await c.req.json()) as Body;
    calls.push({ path: c.req.path, body });
    const h = handlers[c.req.path];
    const r = h ? await h(body) : null;
    if (!r) return c.json({ error: "not stubbed" }, 404);
    return c.json(r.json as object, (r.status ?? 200) as 200);
  });
  featureRoutes[name] = route;
}

interface P {
  guid: number; name: string; bot: boolean; map: number; instance: number; x: number; y: number; z: number;
  role: "tank" | "healer" | "damage"; quest?: number; selected?: number; combat?: boolean; bg?: boolean;
  bound?: boolean; denied?: boolean; online?: boolean; dungeon?: boolean;
}

class World {
  players = new Map<number, P>();
  groups: { leader: number; members: number[] }[] = [];
  souls = new Set<number>();
  commands: Body[] = [];
  lines: Body[] = [];
  outcomes: string[] = [];
  boundCalls = 0;
  onClaim: (() => void) | null = null;

  add(p: Partial<P> & { guid: number }): P {
    const full: P = { name: `P${p.guid}`, bot: false, map: 529, instance: 2, x: 0, y: 0, z: 0, role: "damage", ...p };
    this.players.set(full.guid, full);
    if (full.bot) this.souls.add(full.guid);
    return full;
  }
  group(leader: number, members: number[]) {
    const g = { leader, members };
    this.groups = this.groups.filter((x) => !x.members.some((m) => members.includes(m)));
    this.groups.push(g);
    return g;
  }
  groupOf(guid: number) {
    return this.groups.find((g) => g.members.includes(guid)) ?? null;
  }
  ref(p: P) {
    return { guid: p.guid, name: p.name, level: 60, map: p.map, is_bot: p.bot, generation: 1, team: 0 };
  }
  snapshotOf(bot: P, speaker: P, command: string) {
    return [bot.guid, speaker.guid, bot.map, bot.instance, speaker.selected ?? 0, command].join(":");
  }
  context(guid: number, params: Body) {
    const bot = this.players.get(guid)!;
    const speaker = this.players.get(Number(params.speaker))!;
    const g = this.groupOf(guid);
    const command = typeof params.command === "string" ? params.command : null;
    return {
      observed_at_ms: 1000,
      scoped: bot.bound === true,
      ...(command && bot.bound ? { binding: { snapshot: this.snapshotOf(bot, speaker, command), observed_at_ms: 1000 } } : {}),
      bot: { guid, name: bot.name, race: 1, class: 1, level: 60, map: bot.map, instance: bot.instance, team: 0, alive: true,
        in_combat: !!bot.combat, moving: false, x: bot.x, y: bot.y, z: bot.z, selection: null, role: bot.role,
        tank: bot.role === "tank", in_battleground: bot.bg !== false, ...(params.quest_id ? { quest_status: bot.quest ?? 0 } : {}) },
      speaker: { guid: speaker.guid, online: speaker.online !== false, map: speaker.map, instance: speaker.instance,
        in_combat: !!speaker.combat, selection: speaker.selected ?? null, distance: 5,
        is_leader: g?.leader === speaker.guid, same_group: !!g && g === this.groupOf(speaker.guid) },
      group: g ? { leader: g.leader, member_count: g.members.length, raid: false, battleground: false,
        speaker_in_dungeon: speaker.dungeon === true,
        members: g.members.map((m) => { const x = this.players.get(m)!; return { guid: m, name: x.name, online: x.online !== false,
          map: x.map, instance: x.instance, in_combat: !!x.combat, is_bot: x.bot, tank: x.bot && x.role === "tank" }; }) } : null,
    };
  }
  chat(speaker: P, text: string, channel: "party" | "raid" | "battleground", leaderChat = false) {
    const g = this.groupOf(speaker.guid)!;
    const members = g.members.filter((m) => this.players.get(m)!.online !== false);
    return {
      kind: "player.chat", player: this.ref(speaker), channel, text, members,
      audience: members.filter((m) => { const x = this.players.get(m)!; return x.map === speaker.map && x.instance === speaker.instance; }),
      speaker_is_leader: g.leader === speaker.guid,
      scope: `${speaker.map}:${speaker.instance}:${g.leader}`,
      chat_observation: { team: 0, leader: g.leader, leader_chat: leaderChat,
        bots: members.filter((m) => this.players.get(m)!.bot).map((m) => { const x = this.players.get(m)!;
          return { guid: m, name: x.name, generation: 1, battleground: x.bg !== false && x.map === speaker.map && x.instance === speaker.instance }; }) },
    };
  }
  /** The engine side of one action; returns events to send back. */
  act(a: Body): unknown[] {
    const ok = (data?: Body, error?: string) => ({ kind: "action.result", action_id: a.id, ok: !error, ...(data ? { data } : {}), ...(error ? { error } : {}) });
    if (a.kind === "soul.observe") {
      const p = this.players.get(Number(a.guid));
      if (!p || p.online === false) return [ok(undefined, "actor_unavailable")];
      return [ok({ coordination_context: this.context(Number(a.guid), (a.params ?? {}) as Body) })];
    }
    if (a.kind === "bot.group_chat") { this.lines.push(a); return []; }
    if (a.kind === "bot.coordinate") {
      const bot = this.players.get(Number(a.bot))!;
      const speaker = this.players.get(Number(a.speaker))!;
      const outcome = (o: string) => ({ kind: "coordination.outcome", bot: this.ref(bot), speaker: this.ref(speaker),
        correlation_id: a.correlation_id, intent: a.intent, command: o === "rejected-none" ? "" : a.command,
        outcome: o === "rejected-none" ? "rejected" : o, moved: o === "completed", in_combat: false, map: bot.map, instance: bot.instance });
      if (a.objective && bot.map !== 529) return [outcome("rejected-none"), ok(undefined, "no_command")];
      if (a.binding_required) {
        const binding = a.binding as Body | undefined;
        if (!binding || typeof a.expires_at_ms !== "number") return [outcome("rejected"), ok(undefined, "native_denied")];
        this.boundCalls++;
        if (binding.snapshot !== this.snapshotOf(bot, speaker, String(a.command)) || bot.denied || a.expires_at_ms !== 46000) {
          return [outcome("rejected"), ok(undefined, "native_denied")];
        }
        this.commands.push({ bot: bot.guid, command: a.command, bound_peer: speaker.guid, target: speaker.selected });
      } else {
        if (bot.denied) return [outcome("rejected"), ok(undefined, "native_denied")];
        this.commands.push({ bot: bot.guid, command: a.command });
      }
      return [outcome("issued"), ok(), outcome("completed")];
    }
    if (a.kind === "group.set_leader") {
      const g = this.groupOf(Number(a.group_of))!;
      g.leader = Number(a.leader);
      const tank = this.players.get(Number(a.leader))!;
      const pos = { map: tank.map, instance: tank.instance, in_combat: false, x: 0, y: 0, z: 0 };
      return [ok({ changed: true, observed: true, before: pos, after: pos })];
    }
    return [];
  }
}

function harness() {
  const world = new World();
  const receipts: Body[] = [];
  const authority: { path: string; body: Body }[] = [];
  const playerbot: { path: string; body: Body }[] = [];
  let chatSay = "go mines";
  stub("playerbot", {
    "/lookup": (b) => ({ json: { soul_id: world.souls.has(Number(b.character_guid)) ? Number(b.character_guid) : null } }),
    "/chat": () => ({ json: { say: chatSay } }),
    "/coordination-event": (b) => { receipts.push(b); return { json: { ok: true } }; },
  }, playerbot);
  const runtime: AdapterRuntime = createAdapterRuntime();
  const pump = async () => {
    for (let idle = 0; idle < 6;) {
      const actions = runtime.drain("forever", 64);
      if (actions.length === 0) { idle++; await new Promise((r) => setTimeout(r, 1)); continue; }
      idle = 0;
      for (const q of actions) {
        const events = world.act({ ...q.action, id: q.id } as Body);
        if (events.length) await deliver(events);
      }
    }
  };
  const deliver = async (events: unknown[]) => {
    const res = await runtime.dispatch("forever", events);
    for (const q of res.actions) {
      const more = world.act({ ...q.action, id: q.id } as Body);
      if (more.length) await deliver(more);
    }
  };
  const say = async (event: unknown) => { await deliver([event]); await pump(); };
  return { world, receipts, authority, playerbot, runtime, pump, say,
    setSay(s: string) { chatSay = s; },
  };
}

describe("coordination classifier", () => {
  test("closed tactical vocabulary", () => {
    const lm = classify("go LM", "battleground");
    expect(lm?.kind).toBe("battleground_tactics");
    expect(lm?.objective).toBe("lumber_mill");
    expect(classify("help with |Hquest:123:1|h[Test]|h", "party")?.quest_id).toBe(123);
    expect(classify("nice heal", "party")).toBeNull();
    expect(classify("let the tank lead", "party")?.kind).toBe("tank_lead");
    expect(classify("go mines", "party")).toBeNull();
    expect(classify("follow me", "party")?.kind).toBe("follow_leader");
  });
});

describe("coordination (leader callouts, no model consent)", () => {
  test("a battleground node callout dispatches every bounded actor and answers once", async () => {
    delete process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED;
    const h = harness();
    const human = h.world.add({ guid: 1 }), b1 = h.world.add({ guid: 2, bot: true }), b2 = h.world.add({ guid: 3, bot: true });
    h.world.group(human.guid, [1, 2, 3]);
    await h.say(h.world.chat(human, "go LM", "battleground"));
    expect(h.world.commands.map((c) => c.command)).toEqual(["go 857.674;1146.16;11.529", "go 857.674;1146.16;11.529"]);
    expect(h.receipts.length).toBe(4);
    expect(h.receipts.filter((r) => r.outcome === "issued").length).toBe(2);
    expect(h.receipts.filter((r) => r.outcome === "completed").length).toBe(2);
    expect(h.receipts[0]!.reader_count).toBe(2);
    expect(h.receipts[0]!.actor_count).toBe(2);
    expect(h.receipts[0]!.speaker_is_playerbot).toBe(false);
    expect(h.world.lines.length).toBe(1);
    expect(h.world.lines[0]!.channel).toBe("battleground");
    expect(["trying that switch", "changing course"]).toContain(String(h.world.lines[0]!.text));
    void b1; void b2;
  });

  test("non-leader party commands do not execute", async () => {
    const h = harness();
    const human = h.world.add({ guid: 1 }), nonleader = h.world.add({ guid: 4 });
    h.world.add({ guid: 2, bot: true }); h.world.add({ guid: 3, bot: true });
    h.world.group(human.guid, [1, 4, 2, 3]);
    await h.say(h.world.chat(nonleader, "follow me", "party"));
    expect(h.world.commands.length).toBe(0);
    expect(h.world.lines.length).toBe(0);
  });

  test("quest help follows only for an incomplete quest; the first reply speaks", async () => {
    const h = harness();
    const human = h.world.add({ guid: 1, bg: false });
    h.world.add({ guid: 2, bot: true, quest: 6, bg: false }); h.world.add({ guid: 3, bot: true, quest: 3, bg: false });
    h.world.group(human.guid, [1, 2, 3]);
    await h.say(h.world.chat(human, "help with |Hquest:123:1|h[Test]|h", "party"));
    expect(h.world.commands).toEqual([{ bot: 3, command: "do follow" }]);
    const rejected = h.receipts.find((r) => r.intent === "quest_help")!;
    expect(rejected.outcome).toBe("rejected");
    expect(rejected.command).toBeNull();
    expect(h.world.lines.length).toBe(1);
    expect(h.world.lines[0]!.text).toBe("already finished that quest");
  });

  test("one soul may propose; generated dialogue is not a vote; two independent souls act", async () => {
    const h = harness();
    const human = h.world.add({ guid: 1 }), b1 = h.world.add({ guid: 2, bot: true }), b2 = h.world.add({ guid: 3, bot: true });
    h.world.group(human.guid, [1, 2, 3]);
    await h.say(h.world.chat(human, "where to folks?", "battleground"));
    expect(h.world.commands.length).toBe(0);
    expect(h.world.lines.length).toBe(1);
    expect(h.world.lines[0]!.text).toBe("go mines");
    await h.say(h.world.chat(b1, "go mines", "battleground"));
    expect(h.world.commands.length).toBe(0);
    await h.say(h.world.chat(b2, "go mines", "battleground"));
    expect(h.world.commands).toEqual([{ bot: 2, command: "go 1144.9;850.049;-110.522" }]);
  });

  test("party and raid questions get one soul reply on their own channel", async () => {
    const h = harness();
    const h2 = h.world.add({ guid: 10, bg: false }); h.world.add({ guid: 11, bot: true, bg: false }); h.world.add({ guid: 12, bot: true, bg: false });
    h.world.group(10, [10, 11, 12]);
    await h.say(h.world.chat(h2, "should we run a dungeon?", "party", true));
    expect(h.world.commands.length).toBe(0);
    expect(h.world.lines.length).toBe(1);
    expect(h.world.lines[0]!.bot).toBe(11);
    expect(h.world.lines[0]!.channel).toBe("party");
    const h3 = h.world.add({ guid: 20, bg: false }); h.world.add({ guid: 21, bot: true, bg: false });
    h.world.group(20, [20, 21]);
    await h.say(h.world.chat(h3, "what is the plan?", "raid"));
    expect(h.world.lines.length).toBe(2);
    expect(h.world.lines[1]!.channel).toBe("raid");
  });

  test("tank lead goes to the one verified tank of a gathered dungeon party", async () => {
    const h = harness();
    const base = { dungeon: true, instance: 7, bg: false, map: 36 };
    const lead = h.world.add({ guid: 30, ...base });
    h.world.add({ guid: 31, bot: true, role: "tank", ...base }); h.world.add({ guid: 32, bot: true, role: "healer", ...base });
    h.world.add({ guid: 33, bot: true, ...base }); h.world.add({ guid: 34, bot: true, ...base });
    const g = h.world.group(30, [30, 31, 32, 33, 34]);
    await h.say(h.world.chat(lead, "tank lead please", "party"));
    expect(g.leader).toBe(31);
    expect(h.receipts.map((r) => r.outcome)).toEqual(["issued", "completed"]);
    expect(h.receipts[0]!.intent).toBe("tank_lead");
    expect(h.receipts[1]!.target_guid).toBe(31);
    expect(h.world.lines.length).toBe(1);
    expect(h.world.lines[0]!.bot).toBe(31);
    expect(h.world.lines[0]!.text).toBe("lead transferred to P31 - /follow P31");
  });

  test("a split party fails closed", async () => {
    const h = harness();
    const base = { dungeon: true, instance: 7, bg: false, map: 36 };
    const lead = h.world.add({ guid: 30, ...base });
    h.world.add({ guid: 31, bot: true, role: "tank", ...base }); h.world.add({ guid: 32, bot: true, ...base });
    h.world.add({ guid: 33, bot: true, ...base }); h.world.add({ guid: 35, bot: true, ...base, instance: 8 });
    const g = h.world.group(30, [30, 31, 32, 33, 35]);
    await h.say(h.world.chat(lead, "make the tank leader", "party"));
    expect(g.leader).toBe(30);
    expect(h.receipts.length).toBe(1);
    expect(h.receipts[0]!.outcome).toBe("rejected");
  });
});

describe("coordination with independent soul consent", () => {
  type Mode = "independent" | "failure" | "stale" | "delay" | "missing_deadline" | "target_change" | "follow_delivery_retry";
  function consent(mode: { value: Mode }, h: ReturnType<typeof harness>, groupRef: { leaderSwap?: () => void; retarget?: () => void }) {
    const delayed: (() => void)[] = [];
    let followPosts = 0;
    stub("soulAuthority", {
      "/decide": (b) => {
        if (mode.value === "failure") return { status: 503, json: { error: "down" } };
        const accept = Number(b.character_guid) % 2 === 0;
        const reply = { json: { choice: accept ? "accept" : "decline", action: accept ? "coordinate" : null,
          say: accept ? "I can try that node." : "I am staying with my current task." } };
        if (mode.value === "delay") return new Promise((resolve) => delayed.push(() => resolve(reply)));
        return reply;
      },
      "/claim": () => {
        if (mode.value === "stale") groupRef.leaderSwap?.();
        if (mode.value === "target_change") groupRef.retarget?.();
        return { json: { action: "coordinate", ...(mode.value !== "missing_deadline" ? { expires_at_ms: 46000 } : {}) } };
      },
      "/receipt": () => ({ json: { recorded: true } }),
      "/delivery": () => ({ json: { recorded: true } }),
      "/coordination-follow": () => ({ status: mode.value === "follow_delivery_retry" && ++followPosts === 1 ? 503 : 200, json: {} }),
      "/coordination-attack": () => ({ json: {} }),
    }, h.authority);
    return delayed;
  }

  async function trial(mode: Mode, base: number, message = "go LM", opts: Partial<P> = {}, channel: "battleground" | "party" = "battleground") {
    process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED = "1";
    const h = harness();
    const m = { value: mode };
    const human = h.world.add({ guid: base + 1, selected: 9001 });
    const b1 = h.world.add({ guid: base + 2, bot: true, ...opts });
    const b2 = h.world.add({ guid: base + 3, bot: true, bound: opts.bound });
    const g = h.world.group(human.guid, [human.guid, b1.guid, b2.guid]);
    const delayed = consent(m, h, { leaderSwap: () => { g.leader = b2.guid; }, retarget: () => { human.selected = 9002; } });
    await h.say(h.world.chat(human, message, channel));
    return { h, human, b1, b2, g, delayed, mode: m };
  }

  test("each soul independently accepts before native action; only model speech", async () => {
    const { h } = await trial("independent", 100);
    expect(h.world.commands.map((c) => c.bot)).toEqual([102]);
    expect(h.world.lines.length).toBe(1);
    expect(h.world.lines[0]!.text).toBe("I can try that node.");
    const decides = h.authority.filter((r) => r.path === "/decide");
    expect(decides.length).toBe(2);
    expect(decides[0]!.body.message).toBe("go LM");
    expect((decides[0]!.body.options as Body[])[0]!.action).toBe("coordinate");
    expect(h.authority.filter((r) => r.path === "/claim").length).toBe(1);
    const accepted = decides.find((d) => d.body.character_guid === 102)!;
    expect(h.receipts[0]!.correlation_id).toBe(accepted.body.decision_id);
  });

  test("provider failure cannot fall back to deterministic commands or canned speech", async () => {
    const { h } = await trial("failure", 200);
    expect(h.world.commands.length).toBe(0);
    expect(h.world.lines.length).toBe(0);
  });

  test("leadership changed during claim revokes the pending proposal", async () => {
    const { h } = await trial("stale", 300);
    expect(h.world.commands.length).toBe(0);
  });

  test("no command or reply precedes the model; a departed soul cannot act on an old message", async () => {
    const { h, b1, g, delayed } = await trial("delay", 400);
    expect(h.world.commands.length).toBe(0);
    expect(h.world.lines.length).toBe(0);
    g.members = g.members.filter((m) => m !== b1.guid);
    for (const resolve of delayed) resolve();
    await h.pump();
    expect(h.world.commands.length).toBe(0);
  });

  test("quest help shows the native log status to the model; only an incomplete quest is executable", async () => {
    process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED = "1";
    const h = harness();
    consent({ value: "delay" }, h, {});
    const human = h.world.add({ guid: 501, bg: false });
    h.world.add({ guid: 502, bot: true, quest: 6, bg: false }); h.world.add({ guid: 503, bot: true, quest: 3, bg: false });
    h.world.group(501, [501, 502, 503]);
    await h.say(h.world.chat(human, "help with |Hquest:123:1|h[Test]|h", "party"));
    const decides = h.authority.filter((r) => r.path === "/decide").sort((a, b) => Number(a.body.character_guid) - Number(b.body.character_guid));
    expect((decides[0]!.body.options as Body[]).length).toBe(0);
    expect(String(decides[0]!.body.context)).toContain("log status: 6");
    expect((decides[1]!.body.options as Body[])[0]!.action).toBe("coordinate");
    expect(String(decides[1]!.body.context)).toContain("log status: 3");
  });

  test("tank consent still permits the native leadership transfer, with model speech", async () => {
    process.env.AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED = "1";
    const h = harness();
    consent({ value: "independent" }, h, {});
    const base = { dungeon: true, instance: 7, bg: false, map: 36 };
    const lead = h.world.add({ guid: 601, ...base });
    h.world.add({ guid: 602, bot: true, role: "tank", ...base }); h.world.add({ guid: 603, bot: true, role: "healer", ...base });
    const g = h.world.group(601, [601, 602, 603]);
    await h.say(h.world.chat(lead, "tank lead please", "party"));
    expect(g.leader).toBe(602);
    expect(h.world.lines.length).toBe(1);
    expect(h.world.lines[0]!.text).toBe("I can try that node.");
  });

  test("one consent reaches the exact observed leader target through the native binding once", async () => {
    const { h } = await trial("independent", 800, "attack my target", { bound: true }, "party");
    expect(h.world.boundCalls).toBe(1);
    expect(h.world.commands).toEqual([{ bot: 802, command: "do attack my target", bound_peer: 801, target: 9001 }]);
    expect(String(h.authority.find((r) => r.path === "/decide")!.body.snapshot)).toContain("do attack my target");
  });

  test("follow binds the consenting callout leader", async () => {
    const { h } = await trial("independent", 810, "follow me", { bound: true }, "party");
    expect(h.world.boundCalls).toBe(1);
    expect(h.world.commands).toEqual([{ bot: 812, command: "do follow", bound_peer: 811, target: 9001 }]);
  });

  test("a missing database deadline fails closed", async () => {
    const { h } = await trial("missing_deadline", 820, "attack my target", { bound: true }, "party");
    expect(h.world.boundCalls).toBe(0);
    expect(h.world.commands.length).toBe(0);
  });

  test("a native permission rejection never falls back to a self-command", async () => {
    const { h } = await trial("independent", 830, "attack my target", { bound: true, denied: true }, "party");
    expect(h.world.boundCalls).toBe(1);
    expect(h.world.commands.length).toBe(0);
    expect(h.receipts[0]!.outcome).toBe("rejected");
    expect(h.authority.find((r) => r.path === "/receipt")!.body.outcome).toBe("rejected");
  });

  test("a changed leader target during claim invalidates consent", async () => {
    const { h } = await trial("target_change", 840, "attack my target", { bound: true }, "party");
    expect(h.world.boundCalls).toBe(0);
    expect(h.world.commands.length).toBe(0);
  });

  test("model failure cannot borrow the native binding", async () => {
    const { h } = await trial("failure", 850, "attack my target", { bound: true }, "party");
    expect(h.world.boundCalls).toBe(0);
  });

  test("witness transport failure retries the frozen receipt, never the action", async () => {
    const { h, b1, human } = await trial("follow_delivery_retry", 860, "follow me", { bound: true }, "party");
    expect(h.world.boundCalls).toBe(1);
    const witness = { format: "native-consented-follow-arrival-v1", decision_id: "x", actor_generation: 1 };
    await h.say({ kind: "coordination.witness", decision_id: "11111111-1111-4111-8111-111111111111",
      bot: h.world.ref(b1), peer: h.world.ref(human), witness_kind: "follow", native_witness: witness });
    await h.runtime.settle();
    const posts = h.authority.filter((r) => r.path === "/coordination-follow");
    expect(posts.length).toBe(2);
    expect(posts[0]!.body).toEqual(posts[1]!.body);
    expect((posts[0]!.body.native_witness as Body).actor_generation).toBe(1);
    expect(h.world.boundCalls).toBe(1);
  });
});
