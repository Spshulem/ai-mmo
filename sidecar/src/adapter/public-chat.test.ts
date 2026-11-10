// Port of lua/tests/public_chat_loop_test.lua (bot_alive_chat.lua) to the
// public_chat adapter controller.

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { CommunityAudit, setCommunityAuditForTests, type AuditRecord } from "./community-audit.ts";
import { PUBLIC_CHAT_TICK_MS, REPLY_DELAY_MS } from "./controllers/public-chat.ts";
import { featureRoutes } from "./feature-routes.ts";
import { setActivityDescriber } from "./soul-activity.ts";
import { deferred, SocialEngine } from "./social-test-engine.ts";

const original = { ...featureRoutes };
const ENV = ["AI_MMO_PLAYERBOT_PUBLIC_CHAT", "AI_MMO_PLAYERBOT_OVERNIGHT_CHAT", "AI_MMO_PLAYERBOT_DINGS"] as const;
const savedEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

class CapturingAudit extends CommunityAudit {
  records: AuditRecord[] = [];
  constructor() { super({ dir: null }); }
  override record(e: AuditRecord): boolean { this.records.push(e); return true; }
}

let audit: CapturingAudit;
let restoreDescriber = () => {};
beforeEach(() => {
  audit = new CapturingAudit();
  setCommunityAuditForTests(audit);
  restoreDescriber = setActivityDescriber(async () => "No measurable objective yet.");
  process.env.AI_MMO_PLAYERBOT_PUBLIC_CHAT = "1";
  process.env.AI_MMO_PLAYERBOT_OVERNIGHT_CHAT = "1";
  delete process.env.AI_MMO_PLAYERBOT_DINGS;
});
afterEach(() => {
  Object.assign(featureRoutes, original);
  setCommunityAuditForTests(null);
  restoreDescriber();
  for (const k of ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

const base = { level: 2, race: 1, class: 1, map: 0, zone: 1, x: 0, y: 0, z: 0, team: 0, instance: 0, phase: 1 };
const human = { ...base, guid: 1, name: "Human" };
const excluded = { ...base, guid: 2, name: "Excluded", is_bot: true };
const alpha = { ...base, guid: 3, name: "Alpha", is_bot: true };
const beta = { ...base, guid: 4, name: "Beta", is_bot: true };
const isolated = { ...base, guid: 99, name: "Isolated", is_bot: true, zone: 99 };
const SCOPE = "0:0:0:1:1";

interface Setup {
  engine: SocialEngine;
  requests: Array<{ body: Record<string, unknown>; reply: (status: number, json?: object) => void }>;
  members: Set<number>;
  grouped: Set<number>;
  channelOk: { value: boolean };
  cancels: () => number;
  deliveries: () => number;
}

let deliverySeq = 0;
function deliveryId(): string {
  deliverySeq += 1;
  return `00000000-0000-4000-8000-${deliverySeq.toString().padStart(12, "0")}`;
}

async function setup(features: string[] = ["public_chat"]): Promise<Setup> {
  const engine = new SocialEngine(features);
  const requests: Setup["requests"] = [];
  const members = new Set([1, 3, 4, 99]);
  const grouped = new Set<number>();
  const channelOk = { value: true };
  engine.routes["/lookup"] = (b) => ({ json: { soul_id: Number(b.character_guid) === 1 ? null : 40 + Number(b.character_guid) } });
  engine.routes["/chat"] = async (body) => {
    const d = deferred<{ status: number; json: unknown }>();
    requests.push({ body, reply: (status, json) => d.resolve({ status, json: json ?? { say: "yeah, heading that way too", delivery_id: deliveryId() } }) });
    return d.promise;
  };
  engine.routes["/chat-cancel"] = () => ({ json: { ok: true } });
  engine.routes["/chat-delivery"] = () => ({ json: { ok: true } });
  engine.readers.chat_audience = (guid, params) => ({
    observed_at_ms: engine.now(),
    scope: guid === 99 ? "0:0:0:1:99" : SCOPE,
    can_say: members.has(guid),
    in_group: grouped.has(guid),
    attending: false,
    shares: members.has(guid)
      ? (params.peers as number[]).filter((p) => members.has(p) && (p === 99) === (guid === 99))
      : [],
  });
  engine.responders["bot.channel"] = () => channelOk.value
    ? { ok: true, data: { scope: SCOPE, audience: [...members].filter((g) => g !== 99) } }
    : { ok: false, error: "cannot_say" };
  await engine.hello();
  return {
    engine, requests, members, grouped, channelOk,
    cancels: () => engine.routeCalls("/chat-cancel").length,
    deliveries: () => engine.routeCalls("/chat-delivery").length,
  };
}

function general(engine: SocialEngine, text: string, audience = [1, 3, 4]) {
  return engine.send([{ kind: "player.chat", player: human, channel: "general", text, audience, scope: SCOPE }]);
}

async function release(s: Setup, i: number, status = 200, json?: object) {
  s.requests[i]!.reply(status, json);
  await s.engine.pump();
}

describe("public chat (bot_alive_chat.lua)", () => {
  test("human General line -> A -> B chain, suppression, cancels, busy retries", async () => {
    const s = await setup();
    const { engine } = s;
    await engine.snapshot([human], [excluded, alpha, beta]);

    await engine.send([{ kind: "player.chat", player: human, channel: "lfg", text: "anyone around?", audience: [1, 3, 4] }]);
    expect(s.requests).toHaveLength(0); // only General enters public context

    await general(engine, "anyone around?");
    expect(s.requests).toHaveLength(1);
    expect(s.requests[0]!.body).toMatchObject({
      character_guid: 3, // the non-member is never selected
      channel: "general",
      original_msg: "anyone around?",
      activity_context: "No measurable objective yet.",
      offer_group: false,
      humans_online: 1,
      overnight_simulation: true,
      hint: "Reply to the last speaker, not a new topic. Do not promise group actions.",
    });
    expect(s.requests[0]!.body.context_lines).toHaveLength(1);

    await release(s, 0);
    expect(engine.of("bot.channel")).toHaveLength(1);
    expect(engine.of("bot.channel")[0]).toMatchObject({ bot: 3, channel: "general", text: "yeah, heading that way too" });
    expect(s.deliveries()).toBe(1);
    expect(audit.records).toHaveLength(1);
    expect(audit.records[0]!.safe).toBe(false); // human-derived reply is excluded from capture
    expect(engine.timers.map((t) => t.ms)).toEqual([REPLY_DELAY_MS]);

    await engine.fire(REPLY_DELAY_MS);
    expect(s.requests).toHaveLength(2);
    expect(s.requests[1]!.body.character_guid).toBe(4);
    expect(s.requests[1]!.body.context_lines).toHaveLength(2); // the second bot sees the actual prior reply
    await release(s, 1);
    expect(engine.of("bot.channel").map((a) => a.bot)).toEqual([3, 4]);
    expect(engine.timers).toHaveLength(0); // two replies end the chain
    expect(engine.actions.some((a) => a.kind === "bot.channel" && a.bot === 2)).toBe(false);

    engine.advance(301_000);
    await general(engine, "still around?");
    expect(s.requests).toHaveLength(3);
    await release(s, 2, 429, { error: "public_chat_suppressed", reason: "soul_cooldown" });
    expect(engine.of("bot.channel")).toHaveLength(2); // suppression never causes native output

    engine.advance(301_000);
    await general(engine, "trying again");
    expect(s.requests).toHaveLength(4); // the failed generation released the in-flight slot
    await release(s, 3, 503, { error: "model_empty_response" });
    expect(engine.of("bot.channel")).toHaveLength(2);

    engine.advance(301_000);
    await general(engine, "group?");
    expect(s.requests).toHaveLength(5);
    s.members.delete(3);
    await release(s, 4);
    expect(s.cancels()).toBe(1); // lost channel membership releases the reservation
    s.members.add(3);

    engine.advance(301_000);
    await general(engine, "another question");
    s.channelOk.value = false;
    await release(s, 5);
    expect(s.cancels()).toBe(2); // native rejection releases the reservation
    expect(engine.timers).toHaveLength(0); // failed sends never start reply chains
    s.channelOk.value = true;

    // A held generation defers the queued human reply, then stops after two retries.
    engine.advance(301_000);
    await general(engine, "first queued question");
    const before = s.requests.length;
    await general(engine, "followup while busy");
    await general(engine, "and another while busy");
    expect(engine.timers).toHaveLength(1); // one coalesced pending turn
    for (let i = 0; i < 3; i++) {
      expect(await engine.fireAll()).toBe(1);
      expect(s.requests.length).toBe(before); // busy retries never call the model
    }
    expect(engine.timers).toHaveLength(0);
    await release(s, before - 1, 503, { error: "model_empty_response" });
  });

  test("bot-only A -> B -> A: one return turn, audit eligible, ambient cooldown intact", async () => {
    const s = await setup();
    const { engine } = s;
    s.members.delete(1); // nobody but the bots is online
    await engine.snapshot([], [alpha, beta]);
    engine.advance(12_000);
    await engine.snapshot([], [alpha, beta]);
    expect(s.requests).toHaveLength(1);
    expect(s.requests[0]!.body).toMatchObject({ character_guid: 3, humans_online: 0, original_msg: "", hint: "" });
    await release(s, 0);
    await engine.fire(REPLY_DELAY_MS);
    expect(s.requests[1]!.body.character_guid).toBe(4);
    await release(s, 1);
    await engine.fire(REPLY_DELAY_MS);
    expect(s.requests).toHaveLength(3);
    expect(s.requests[2]!.body.character_guid).toBe(3); // the original speaker gets one return turn
    await release(s, 2);
    expect(engine.of("bot.channel").map((a) => a.bot)).toEqual([3, 4, 3]);
    expect(audit.records).toHaveLength(3);
    const [root, child, grandchild] = audit.records;
    for (const r of audit.records) expect(r).toMatchObject({ safe: true, scope: SCOPE });
    expect(root!).toMatchObject({ depth: 0, parent_id: "", root_id: root!.delivery_id });
    expect(child!).toMatchObject({ depth: 1, parent_id: root!.delivery_id, root_id: root!.delivery_id });
    expect(grandchild!).toMatchObject({ depth: 2, parent_id: child!.delivery_id, root_id: root!.delivery_id });
    expect(engine.timers).toHaveLength(0); // the return reply ends the chain

    engine.advance(PUBLIC_CHAT_TICK_MS);
    await engine.snapshot([], [alpha, beta]);
    expect(s.requests).toHaveLength(3); // the return turn did not weaken the ambient cooldown
  });

  test("a lone speaker cannot manufacture a reply; the skip is diagnosed without names or text", async () => {
    const s = await setup();
    const { engine } = s;
    s.members.delete(1);
    await engine.snapshot([], [alpha]);
    engine.advance(12_000);
    await engine.snapshot([], [alpha]);
    expect(s.requests).toHaveLength(1);
    await release(s, 0);
    const spy = spyOn(console, "log");
    try {
      await engine.fire(REPLY_DELAY_MS);
      expect(spy.mock.calls.map((c) => c[0])).toContain(
        "[ai-mmo] public reply skipped reason=no_mapped_peer depth=0 mapped=0 audience=0 shared=0");
    } finally {
      spy.mockRestore();
    }
    expect(s.requests).toHaveLength(1);
    expect(engine.timers).toHaveLength(0);
  });

  test("the ambient tick prefers a shared audience; an ungrouped pick offers a group 1 in 4", async () => {
    const s = await setup();
    const { engine } = s;
    await engine.snapshot([human], [isolated, alpha, beta]);
    engine.advance(12_000);
    engine.randoms = [0, 0]; // pick the first social candidate; offer roll 1 of 4
    await engine.snapshot([human], [isolated, alpha, beta]);
    expect(s.requests).toHaveLength(1);
    expect(s.requests[0]!.body).toMatchObject({ character_guid: 3, offer_group: true });
    // Grouped since the decision: the offer is cancelled before delivery.
    s.grouped.add(3);
    await release(s, 0);
    expect(engine.of("bot.channel")).toHaveLength(0);
    expect(s.cancels()).toBe(1);
  });

  test("a grouped bot never offers; the 90 s tick fires first at 12 s", async () => {
    const s = await setup();
    const { engine } = s;
    s.grouped.add(3);
    s.grouped.add(4);
    await engine.snapshot([human], [alpha, beta]);
    engine.advance(11_000);
    await engine.snapshot([human], [alpha, beta]);
    expect(s.requests).toHaveLength(0);
    engine.advance(1_000);
    await engine.snapshot([human], [alpha, beta]);
    expect(s.requests).toHaveLength(1);
    expect(s.requests[0]!.body.offer_group).toBe(false);
  });

  test("off by default, without the feature, and without a v2 engine", async () => {
    delete process.env.AI_MMO_PLAYERBOT_PUBLIC_CHAT;
    const off = await setup();
    await off.engine.snapshot([human], [alpha, beta]);
    off.engine.advance(12_000);
    await off.engine.snapshot([human], [alpha, beta]);
    await general(off.engine, "anyone?");
    expect(off.requests).toHaveLength(0);

    process.env.AI_MMO_PLAYERBOT_PUBLIC_CHAT = "1";
    const notHanded = await setup(["presence", "chatter"]);
    await notHanded.engine.snapshot([human], [alpha, beta]);
    await general(notHanded.engine, "anyone?");
    expect(notHanded.requests).toHaveLength(0);
    expect(notHanded.engine.routeCalls("/lookup")).toHaveLength(0);

    const v1 = new SocialEngine(["public_chat", "social"]);
    v1.routes["/lookup"] = () => ({ json: { soul_id: 43 } });
    await v1.snapshot([human], [alpha]);
    await v1.send([{ kind: "player.chat", player: human, channel: "general", text: "hi", audience: [1, 3] }]);
    expect(v1.of("soul.observe")).toHaveLength(0);
  });

  test("dings announce a mapped bot's level in General", async () => {
    process.env.AI_MMO_PLAYERBOT_DINGS = "1";
    delete process.env.AI_MMO_PLAYERBOT_PUBLIC_CHAT;
    const s = await setup();
    const { engine } = s;
    await engine.snapshot([human], [alpha]);
    await engine.send([{ kind: "player.level", player: { ...alpha, level: 3 }, old_level: 2 }]);
    expect(s.requests).toHaveLength(1);
    expect(s.requests[0]!.body).toMatchObject({
      character_guid: 3,
      hint: "You just reached level 3. Announce it naturally in one short MMO-style line.",
    });
    await release(s, 0);
    expect(engine.of("bot.channel")).toHaveLength(1);
  });
});
