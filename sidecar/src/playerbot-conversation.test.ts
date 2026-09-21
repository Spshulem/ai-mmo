import { describe, expect, test } from "bun:test";
import type { Pool } from "mysql2/promise";
import {
  buildConversation,
  type ConversationRuntime,
} from "./conversation.ts";

interface StoredMemory {
  id: number;
  player_guid: number;
  soul_id: number;
  speaker: "player" | "soul" | "overheard";
  content: string;
  ts: Date;
  embedding: string | null;
}

function memoryHarness() {
  const memories: StoredMemory[] = [];
  const gossipQueries: string[] = [];
  const activityCorrelations: Array<string | null> = [];
  let id = 0;

  function insert(sql: string, values: unknown[]) {
    const speaker = sql.includes("'player'")
      ? "player"
      : sql.includes("'overheard'") ? "overheard" : "soul";
    memories.push({
      id: ++id,
      player_guid: Number(values[0]),
      soul_id: Number(values[1]),
      speaker,
      content: String(values[2]),
      ts: new Date(id * 1_000),
      embedding: (values[3] as string | null | undefined) ?? null,
    });
  }

  const connection = {
    beginTransaction: async () => undefined,
    commit: async () => undefined,
    rollback: async () => undefined,
    release: () => undefined,
    execute: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("eavesdropper_id")) {
        gossipQueries.push(sql);
        return [[{ eavesdropper_id: 9, eavesdropper_name: "Example Merchant" }], []];
      }
      if (sql.includes("INSERT INTO memory")) insert(sql, values);
      return [[], []];
    },
  };

  const db = {
    execute: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("FROM insight")) return [[], []];
      if (sql.includes("FROM memory")) {
        const [playerGuid, soulId] = values.map(Number);
        return [memories
          .filter((row) => row.player_guid === playerGuid && row.soul_id === soulId)
          .sort((a, b) => b.ts.getTime() - a.ts.getTime()), []];
      }
      if (sql.includes("FROM world_event")) return [[], []];
      if (sql.includes("INSERT INTO soul_activity_event")) {
        activityCorrelations.push((values[5] as string | null | undefined) ?? null);
        return [[], []];
      }
      throw new Error(`unexpected query: ${sql}`);
    },
    getConnection: async () => connection,
  } as unknown as Pool;

  return { db, memories, gossipQueries, activityCorrelations };
}

describe("directed Playerbot conversation", () => {
  test("reactive replies use protected capacity but proactive speech stays background", async () => {
    for (const proactive of [false, true]) {
      const harness = memoryHarness();
      let observed: string | undefined;
      await buildConversation(harness.db, {
        soul: { id: 7, name: "Example Scout", persona_json: {} },
        player_guid: 42, player_name: "Testplayer", player_message: "hello",
        actionMode: "none", speakerDescriptor: "a player", proactive,
      }, {
        embed: async () => { throw new Error("background embedding allowance exhausted"); },
        complete: async (input) => { observed = input.budgetClass; return { say: "hello" }; },
        enqueueReflection: async () => undefined,
      });
      expect(observed).toBe(proactive ? "background" : "interactive");
    }
  });
  test("writes both turns, recalls them on turn two, keeps directed speech private, and reflects", async () => {
    const harness = memoryHarness();
    const prompts: string[] = [];
    const reflections: Array<{ player_guid: number; soul_id: number; max_pairs: number }> = [];
    let responseNumber = 0;
    const runtime: ConversationRuntime = {
      embed: async () => [0.25, 0.75],
      complete: async ({ user }) => {
        prompts.push(user);
        responseNumber += 1;
        return { say: responseNumber === 1 ? "I will remember the blue feather." : "The blue feather, aye." };
      },
      enqueueReflection: async (input) => {
        reflections.push(input);
      },
    };
    const base = {
      soul: { id: 7, name: "Example Scout", persona_json: { occupation: "scout" } },
      player_guid: 42,
      player_name: "Testplayer",
      actionMode: "none" as const,
      speakerDescriptor: "a real player-character",
    };

    const firstCorrelation = "11111111-1111-4111-8111-111111111111";
    const first = await buildConversation(harness.db, {
      ...base,
      player_message: "Remember my blue feather.",
      correlationId: firstCorrelation,
      commitmentContext: "Historical shared agreement: overdue; outcome unknown.",
    }, runtime);
    await buildConversation(harness.db, { ...base, player_message: "What did I ask you to remember?" }, runtime);

    expect(prompts[1]).toContain("Testplayer: Remember my blue feather.");
    expect(prompts[0]).toContain("Historical shared agreement: overdue; outcome unknown.");
    expect(prompts[1]).not.toContain("Historical shared agreement");
    expect(harness.memories.some(row => row.content.includes("Historical shared agreement"))).toBeFalse();
    expect(prompts[1]).toContain("Example Scout: I will remember the blue feather.");
    expect(harness.memories.filter((row) => row.soul_id === 7).map((row) => row.speaker))
      .toEqual(["player", "soul", "player", "soul"]);
    expect(reflections).toEqual([
      { player_guid: 42, soul_id: 7, max_pairs: 1 },
      { player_guid: 42, soul_id: 7, max_pairs: 1 },
    ]);
    expect(harness.gossipQueries).toEqual([]);
    expect(harness.memories.some((row) => row.soul_id === 9)).toBeFalse();
    expect(first.correlationId).toBe(firstCorrelation);
    expect(harness.activityCorrelations.slice(0, 2)).toEqual([firstCorrelation, firstCorrelation]);
  });

  test("places a synthetic player profile in the system prompt without fantasy-only rules", async () => {
    const harness = memoryHarness();
    let system = "";
    const runtime: ConversationRuntime = {
      embed: async () => [],
      complete: async (input) => { system = input.system; return { say: "yeah, tank works for me" }; },
      enqueueReflection: async () => undefined,
    };
    await buildConversation(harness.db, {
      soul: { id: 7, name: "Example Scout", persona_json: { occupation: "scout" } },
      player_guid: 42, player_name: "Testplayer", player_message: "want to tank?",
      actionMode: "none", speakerDescriptor: "a synthetic player-character",
      systemProfile: "Use ordinary modern MMO chat. Preferred role: tank.",
      nativeActivity: "My plan is level 31; I'm 30 now, with 120 XP gained.",
      contextLines: [{speaker:'Otherbot',text:'anyone want to group?'}],
    }, runtime);
    expect(system).toContain("Use ordinary modern MMO chat. Preferred role: tank.");
    expect(system).not.toContain("period-appropriate fantasy speech");
    expect(system).not.toContain('Never mention "AI"');
    expect(system).toContain('legacy fantasy biography and memories are background');
    expect(system).toContain('Do not invent spare items');
    expect(system).toContain("My plan is level 31; I'm 30 now, with 120 XP gained.");
    expect(system).toContain('only authoritative present-tense objective');
  });
});
