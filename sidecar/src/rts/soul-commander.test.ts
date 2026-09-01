import { describe, expect, test } from "bun:test";
import type { CommanderContext } from "./commander.ts";
import { SoulAgentCommanderPolicy, runCommanderTurn } from "./commander.ts";
import { RtsDomain } from "./domain.ts";
import { makeSimulationFixture } from "./fixtures.ts";
import { DeterministicRuleBot } from "./rule-bot.ts";
import {
  InMemoryAiPlanStore,
  SoulStrategyPreferenceSource,
  StrategyModelFailure,
  hashSanitizedSnapshot,
  sanitizeCommanderSnapshot,
  type StrategyPlanModelClient,
  type StrategyPlanModelRequest,
  type StrategyPlanModelResponse,
} from "./soul-commander.ts";
import {
  makeStrategyPlanFixture,
  parseRTSStrategyPlanV1,
  strategyPlanToPreferences,
} from "./strategy-plan.ts";
import { InMemoryRtsStore } from "./store.ts";
import { DeterministicIdFactory } from "./testing.ts";

class FakeModelClient implements StrategyPlanModelClient {
  readonly requests: StrategyPlanModelRequest[] = [];

  constructor(private readonly behavior: (
    request: StrategyPlanModelRequest,
    call: number,
  ) => StrategyPlanModelResponse | Promise<StrategyPlanModelResponse>) {}

  async compile(request: StrategyPlanModelRequest): Promise<StrategyPlanModelResponse> {
    this.requests.push(request);
    return this.behavior(request, this.requests.length);
  }
}

function contextFor(
  fixture: ReturnType<typeof makeSimulationFixture>,
  actorId = fixture.actorB,
): CommanderContext {
  const participant = fixture.state.participants[actorId]!;
  return {
    matchId: fixture.state.matchId,
    actorId,
    teamId: participant.teamId,
    snapshot: fixture.state,
  };
}

function sourceFor(
  fixture: ReturnType<typeof makeSimulationFixture>,
  modelClient: StrategyPlanModelClient,
  store = new InMemoryAiPlanStore(),
  overrides: Partial<ConstructorParameters<typeof SoulStrategyPreferenceSource>[0]> = {},
) {
  const source = new SoulStrategyPreferenceSource({
    identity: {
      soulId: 42,
      name: "Example Scout",
      persona: "A patient quartermaster who fortifies first and never wastes a soldier.",
      goal: "Win through a protected economy.",
    },
    modelClient,
    store,
    clock: fixture.clock,
    timeoutMs: 50,
    minReplanIntervalMs: 1_000,
    ...overrides,
  });
  return { source, store };
}

describe("RTSStrategyPlanV1", () => {
  test("strictly accepts the published bounded schema and rejects extensions", () => {
    const plan = makeStrategyPlanFixture();
    expect(parseRTSStrategyPlanV1(JSON.stringify(plan))).toEqual(plan);
    expect(() => parseRTSStrategyPlanV1({ ...plan, commands: [{ type: "attack" }] })).toThrow();
    expect(() => parseRTSStrategyPlanV1({
      ...plan,
      attack_threshold: 0,
    })).toThrow();
    expect(() => parseRTSStrategyPlanV1({
      ...plan,
      build_priority: ["tower", "tower"],
    })).toThrow();
    expect(() => parseRTSStrategyPlanV1("{not json"))
      .toThrow("RTSStrategyPlanV1 must be valid JSON");
  });

  test("converts plans only into frozen, bounded preferences", () => {
    const preferences = strategyPlanToPreferences(makeStrategyPlanFixture({
      economy_bias: "lumber",
      attack_threshold: 7,
      army_mix: { grunt: 1, archer: 8, catapult: 1 },
    }));
    expect(preferences.resourcePriority).toEqual(["wood", "gold", "stone"]);
    expect(preferences.attackThreshold).toBe(7);
    expect(preferences.armyMix.archer).toBe(8);
    expect(Object.isFrozen(preferences)).toBeTrue();
    expect("intent" in preferences).toBeFalse();
  });
});

describe("Luna-medium soul strategy compilation", () => {
  test("sanitizes model context and persists accepted plan metadata, tokens, and latency", async () => {
    const fixture = makeSimulationFixture({ solo: true });
    const plan = makeStrategyPlanFixture();
    const client = new FakeModelClient((_request) => {
      fixture.clock.advance(37);
      return { output: plan, tokensIn: 321, tokensOut: 87 };
    });
    const { source, store } = sourceFor(fixture, client);
    const preferences = await source.compileNow(contextFor(fixture));

    expect(preferences?.attackThreshold).toBe(plan.attack_threshold);
    expect(client.requests).toHaveLength(1);
    const request = client.requests[0]!;
    expect(request.model).toBe("gpt-5.6-luna");
    expect(request.reasoningEffort).toBe("medium");
    expect(request.promptVersion).toBe("rts-soul-strategy-prompt-v1");
    expect(request.user).toContain("patient quartermaster");
    expect(request.user).not.toContain(fixture.state.matchId);
    expect(request.user).not.toContain(fixture.actorA);
    expect(request.user).not.toContain(fixture.actorB);
    expect(request.user).not.toContain(":entity:");
    expect(store.records).toHaveLength(1);
    expect(store.records[0]).toMatchObject({
      soulId: 42,
      model: "gpt-5.6-luna",
      reasoningEffort: "medium",
      promptVersion: "rts-soul-strategy-prompt-v1",
      schemaVersion: "rts-strategy-plan-v1",
      validationStatus: "accepted",
      fallbackReason: null,
      latencyMs: 37,
      tokensIn: 321,
      tokensOut: 87,
      plan,
    });
    expect(store.records[0]!.inputSnapshotHash).toMatch(/^[0-9a-f]{64}$/);

    const sanitized = sanitizeCommanderSnapshot(fixture.state, "team_b", fixture.clock.now());
    expect(JSON.stringify(sanitized)).not.toContain("actorId");
    expect(JSON.stringify(sanitized)).not.toContain("position");
    const reorderedState = structuredClone(fixture.state);
    reorderedState.entities = Object.fromEntries(Object.entries(reorderedState.entities).reverse());
    const reordered = sanitizeCommanderSnapshot(reorderedState, "team_b", fixture.clock.now());
    expect(hashSanitizedSnapshot(reordered)).toBe(hashSanitizedSnapshot(sanitized));
  });

  test("compiles once per phase and persona produces measurable strategic diversity", async () => {
    const fixture = makeSimulationFixture({ solo: true });
    const client = new FakeModelClient((request) => {
      const defensive = request.user.includes("quartermaster");
      return {
        output: makeStrategyPlanFixture(defensive ? {
          economy_bias: "lumber",
          attack_threshold: 8,
          build_priority: ["tower", "barracks"],
        } : {
          economy_bias: "military_rush",
          attack_threshold: 2,
          build_priority: ["barracks", "shrine"],
        }),
        tokensIn: 100,
        tokensOut: 50,
      };
    });
    const defensive = sourceFor(fixture, client).source;
    const raider = new SoulStrategyPreferenceSource({
      identity: { name: "Karg", persona: "A reckless raider who attacks at the first opening." },
      modelClient: client,
      store: new InMemoryAiPlanStore(),
      clock: fixture.clock,
    });
    const first = await defensive.compileNow(contextFor(fixture));
    const cached = await defensive.compileNow(contextFor(fixture));
    const second = await raider.compileNow(contextFor(fixture));
    expect(first).toEqual(cached);
    expect(first?.attackThreshold).toBe(8);
    expect(second?.attackThreshold).toBe(2);
    expect(first?.buildPriority).not.toEqual(second?.buildPriority);
    expect(client.requests).toHaveLength(2);
  });

  test("never activates an unpersisted model plan", async () => {
    const fixture = makeSimulationFixture({ solo: true });
    const source = new SoulStrategyPreferenceSource({
      identity: { name: "Example Scout", persona: "A careful commander." },
      modelClient: new FakeModelClient(() => ({ output: makeStrategyPlanFixture() })),
      store: { save: async () => { throw new Error("database unavailable"); } },
      clock: fixture.clock,
    });
    expect(await source.compileNow(contextFor(fixture))).toBeNull();
  });

  test.each([
    ["refusal", new StrategyModelFailure("refusal", "no"), "refusal"],
    ["rate limit", new StrategyModelFailure("rate_limited", "slow down"), "rate_limited"],
    ["daily cost limit", new StrategyModelFailure("cost_limited", "budget"), "cost_limited"],
    ["malformed output", null, "invalid"],
  ] as const)("uses the rule bot immediately after %s", async (_label, failure, status) => {
    const fixture = makeSimulationFixture({ solo: true });
    const client = new FakeModelClient(() => {
      if (failure) throw failure;
      return { output: { ...makeStrategyPlanFixture(), unbounded_command: "kill all" } };
    });
    const { source, store } = sourceFor(fixture, client);
    const fallback = new DeterministicRuleBot(fixture.clock);
    const policy = new SoulAgentCommanderPolicy(source, fallback, fallback);
    const decision = await policy.decide(contextFor(fixture));
    expect(decision).not.toBeNull();
    await source.waitForPlanning();
    expect(store.records[0]?.validationStatus).toBe(status);
    expect(store.records[0]?.plan).toBeNull();
  });

  test("times out without waiting for the model and falls back in the same turn", async () => {
    const fixture = makeSimulationFixture({ solo: true });
    const client = new FakeModelClient((request) => new Promise((_resolve, reject) => {
      request.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }));
    const store = new InMemoryAiPlanStore();
    const { source } = sourceFor(fixture, client, store, { timeoutMs: 10 });
    const fallback = new DeterministicRuleBot(fixture.clock);
    const policy = new SoulAgentCommanderPolicy(source, fallback, fallback);
    const started = performance.now();
    const decision = await policy.decide(contextFor(fixture));
    // The test runner can be CPU-starved by parallel repository work, but the
    // policy must still return far below any model/network timeout envelope.
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(decision).not.toBeNull();
    await source.waitForPlanning();
    expect(store.records[0]?.validationStatus).toBe("timeout");
    expect(store.records[0]?.fallbackReason).toBe("model_timeout");
  });

  test("bounds planning calls and total token cost across rare phase transitions", async () => {
    const fixture = makeSimulationFixture({ solo: true });
    const plan = makeStrategyPlanFixture({ phase_triggers: [{ when: "under_attack", stance: "defend" }] });
    const client = new FakeModelClient(() => ({ output: plan, tokensIn: 8, tokensOut: 4 }));
    const store = new InMemoryAiPlanStore();
    const { source } = sourceFor(fixture, client, store, {
      maxPlanCallsPerMatch: 4,
      maxTokensPerMatch: 10,
    });
    expect(await source.compileNow(contextFor(fixture))).not.toBeNull();
    const ownHall = Object.values(fixture.state.entities)
      .find((entity) => entity.teamId === "team_b" && entity.primary)!;
    ownHall.health = Math.floor(ownHall.maxHealth / 2);
    fixture.clock.advance(1_001);
    expect(await source.compileNow(contextFor(fixture))).not.toBeNull();
    expect(client.requests).toHaveLength(1);
    expect(store.records.map((record) => record.validationStatus)).toEqual(["accepted", "cost_limited"]);

    const callLimited = sourceFor(fixture, new FakeModelClient(() => ({ output: plan })),
      new InMemoryAiPlanStore(), { maxPlanCallsPerMatch: 0 });
    expect(await callLimited.source.compileNow(contextFor(fixture))).toBeNull();
    expect(callLimited.store.records[0]?.validationStatus).toBe("rate_limited");
  });
});

describe("soul commander deterministic execution evals", () => {
  test("every plan-backed tactical decision goes through the legal domain command contract", async () => {
    const fixture = makeSimulationFixture({ solo: true, seed: 808 });
    const model = new FakeModelClient(() => ({
      output: makeStrategyPlanFixture({
        attack_threshold: 3,
        build_priority: ["barracks"],
        upgrade_priority: ["attack"],
      }),
    }));
    const { source } = sourceFor(fixture, model);
    const tactical = new DeterministicRuleBot(fixture.clock);
    const policy = new SoulAgentCommanderPolicy(source, tactical, tactical);
    const store = new InMemoryRtsStore();
    await store.create(fixture.state);
    const domain = new RtsDomain({ store, clock: fixture.clock });
    const ids = new DeterministicIdFactory("eeeeeeee-eeee-4eee-8eee");
    const results = [];
    for (let turn = 0; turn < 80; turn += 1) {
      const result = await runCommanderTurn(domain, policy, fixture.state.matchId, fixture.actorB, ids);
      if (result) results.push(result);
      const state = await domain.snapshot(fixture.state.matchId);
      if (state?.status === "completed") break;
      fixture.clock.advance(5_000);
    }
    expect(results.length).toBeGreaterThan(5);
    expect(results.every((result) => result.status === "accepted")).toBeTrue();
    expect(model.requests.length).toBeLessThanOrEqual(4);
  });

  test("mirrored bounded AI-vs-AI doctrines finish without side privilege", async () => {
    const wins = { team_a: 0, team_b: 0 };
    for (let match = 0; match < 2; match += 1) {
      const fixture = makeSimulationFixture({ seed: 900 + match });
      const store = new InMemoryRtsStore();
      await store.create(fixture.state);
      const domain = new RtsDomain({ store, clock: fixture.clock });
      const aggressive = makeStrategyPlanFixture({
        economy_bias: "military_rush", attack_threshold: 3,
        army_mix: { grunt: 6, archer: 3, catapult: 1 },
        build_priority: ["barracks"], upgrade_priority: ["attack"],
      });
      const cautious = makeStrategyPlanFixture({
        economy_bias: "lumber", attack_threshold: 50,
        army_mix: { grunt: 2, archer: 6, catapult: 2 },
        build_priority: ["barracks"], upgrade_priority: ["armor"],
      });
      const planA = match % 2 === 0 ? aggressive : cautious;
      const planB = match % 2 === 0 ? cautious : aggressive;
      const policy = (plan: ReturnType<typeof makeStrategyPlanFixture>, name: string) => {
        const source = new SoulStrategyPreferenceSource({
          identity: { name, persona: `${name} follows a distinct but bounded doctrine.` },
          modelClient: new FakeModelClient(() => ({ output: plan, tokensIn: 80, tokensOut: 40 })),
          store: new InMemoryAiPlanStore(),
          clock: fixture.clock,
          minReplanIntervalMs: 60_000,
        });
        const tactical = new DeterministicRuleBot(fixture.clock);
        return new SoulAgentCommanderPolicy(source, tactical, tactical);
      };
      const a = policy(planA, "Raider");
      const b = policy(planB, "Warden");
      const idsA = new DeterministicIdFactory(`aaaaaaaa-aaa${match}-4aaa-8aaa`);
      const idsB = new DeterministicIdFactory(`bbbbbbbb-bbb${match}-4bbb-8bbb`);
      const order = match % 2 === 0
        ? [[fixture.actorA, a, idsA], [fixture.actorB, b, idsB]] as const
        : [[fixture.actorB, b, idsB], [fixture.actorA, a, idsA]] as const;
      let rejected = 0;
      for (let turn = 0; turn < 400; turn += 1) {
        for (const [actor, commander, ids] of order) {
          const result = await runCommanderTurn(domain, commander, fixture.state.matchId, actor, ids);
          if (result?.status === "rejected") rejected += 1;
        }
        const state = await domain.snapshot(fixture.state.matchId);
        if (state?.status === "completed") break;
        fixture.clock.advance(5_000);
      }
      const final = await domain.snapshot(fixture.state.matchId);
      expect(final?.status).toBe("completed");
      expect(final?.finishReason).toBe("primary_town_hall_destroyed");
      expect(rejected).toBe(0);
      if (final?.winnerTeamId) wins[final.winnerTeamId] += 1;
    }
    expect(wins.team_a).toBeGreaterThan(0);
    expect(wins.team_b).toBeGreaterThan(0);
  }, 15_000);
});
