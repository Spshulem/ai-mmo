// /soul/interaction — generate a 2-line in-character exchange between two
// nearby souls. The Eluna ambient-chatter loop calls this when a player is
// in earshot of any pair of soul-tagged creatures.
//
// Returns { soul_a: {id, name, line}, soul_b: {id, name, line}, ... }

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { RowDataPacket } from "mysql2";
import {
  SoulInteractionRequestSchema,
  SoulInteractionLLMSchema,
  type SoulInteractionResponse,
} from "../types.ts";
import { completeStructured, embed } from "../llm.ts";
import { env } from "../env.ts";
import { pool } from "../db.ts";
import { resolveCoreDialect } from "../core-dialect.ts";

interface SoulRow extends RowDataPacket {
  id: number;
  name: string;
  persona_json: unknown;
  spawn_zone: string;
}

interface RelationshipRow extends RowDataPacket {
  kind: string;
  notes: string | null;
}

interface SharedCommunityRow extends RowDataPacket {
  name: string;
  kind: string;
  description: string;
}

export const soulInteractionRoute = new Hono();

async function loadSoul(opts: {
  soulId?: number;
  creatureGuid?: number;
}): Promise<SoulRow | undefined> {
  const db = pool();
  if (opts.soulId != null) {
    const [rows] = await db.execute<SoulRow[]>(
      "SELECT id, name, persona_json, spawn_zone FROM soul WHERE id = ? LIMIT 1",
      [opts.soulId],
    );
    return rows[0];
  }
  if (opts.creatureGuid != null) {
    const [rows] = await db.execute<SoulRow[]>(
      "SELECT id, name, persona_json, spawn_zone FROM soul WHERE creature_guid = ? LIMIT 1",
      [opts.creatureGuid],
    );
    return rows[0];
  }
  return undefined;
}

soulInteractionRoute.post(
  "/",
  zValidator("json", SoulInteractionRequestSchema),
  async (c) => {
    const req = c.req.valid("json");
    const db = pool();

    const [a, b] = await Promise.all([
      loadSoul({ soulId: req.soul_a_id, creatureGuid: req.soul_a_creature_guid }),
      loadSoul({ soulId: req.soul_b_id, creatureGuid: req.soul_b_creature_guid }),
    ]);
    if (!a) return c.json({ error: "soul_a not found" }, 404);
    if (!b) return c.json({ error: "soul_b not found" }, 404);
    if (a.id === b.id) return c.json({ error: "soul_a == soul_b" }, 400);

    const personaA =
      typeof a.persona_json === "string" ? JSON.parse(a.persona_json) : a.persona_json;
    const personaB =
      typeof b.persona_json === "string" ? JSON.parse(b.persona_json) : b.persona_json;

    // Find any directional relationship between the two.
    const [relAB] = await db.execute<RelationshipRow[]>(
      `SELECT kind, notes FROM soul_relationship WHERE src_soul_id = ? AND dst_soul_id = ? LIMIT 1`,
      [a.id, b.id],
    );
    const [relBA] = await db.execute<RelationshipRow[]>(
      `SELECT kind, notes FROM soul_relationship WHERE src_soul_id = ? AND dst_soul_id = ? LIMIT 1`,
      [b.id, a.id],
    );

    // Find any shared community.
    const [shared] = await db.execute<SharedCommunityRow[]>(
      `SELECT c.name, c.kind, c.description
       FROM soul_community sca
       JOIN soul_community scb ON sca.community_id = scb.community_id
       JOIN community c ON c.id = sca.community_id
       WHERE sca.soul_id = ? AND scb.soul_id = ?
       LIMIT 1`,
      [a.id, b.id],
    );

    // Pull a few of the most-recent things they've said TO EACH OTHER in
    // earlier conversations so this one builds on history rather than
    // resetting every time.
    const [priorRows] = await db.execute<Array<RowDataPacket & {
      speaker_is_self: number; content: string; ts: Date;
    }>>(
      `SELECT speaker_is_self, content, ts FROM soul_memory
       WHERE src_soul_id = ? AND other_soul_id = ?
       ORDER BY ts DESC LIMIT 6`,
      [a.id, b.id],
    );
    const priorContext = priorRows.slice().reverse();

    const systemLines: string[] = [
      `You write a brief MULTI-TURN exchange between two NPCs in ${resolveCoreDialect().gameLabel} overheard by a passing player.`,
      `Generate 4-6 alternating lines starting with soul A, then B, then A, then B, ...`,
      `Stay strictly in character. Period-appropriate fantasy speech. 1 sentence per line, no narration.`,
      `Each line should advance the conversation: a quick exchange, a small disagreement, a piece of gossip,`,
      `a check-in about family or work. Mundane beats epic. Reference voice tics, secrets, recent_events.`,
      `Don't repeat or restate; each line moves forward. End naturally — last line doesn't need to be a question.`,
      `Never break the fourth wall. Never mention "AI" or modern tech.`,
    ];
    const userLines: string[] = [
      `=== Soul A: ${a.name} ===`,
      JSON.stringify(personaA, null, 2),
      ``,
      `=== Soul B: ${b.name} ===`,
      JSON.stringify(personaB, null, 2),
    ];
    if (shared.length > 0) {
      const s = shared[0]!;
      userLines.push(``, `=== They share community: ${s.name} (${s.kind}) ===`);
      userLines.push(s.description);
    }
    const relLines: string[] = [];
    if (relAB.length > 0) relLines.push(`${a.name} → ${b.name}: ${relAB[0]!.kind}${relAB[0]!.notes ? ` (${relAB[0]!.notes})` : ""}`);
    if (relBA.length > 0) relLines.push(`${b.name} → ${a.name}: ${relBA[0]!.kind}${relBA[0]!.notes ? ` (${relBA[0]!.notes})` : ""}`);
    if (relLines.length > 0) {
      userLines.push(``, `=== Known relationship ===`);
      userLines.push(...relLines);
    }
    if (priorContext.length > 0) {
      userLines.push(``, `=== What you've said to each other recently ===`);
      for (const m of priorContext) {
        const who = m.speaker_is_self ? a.name : b.name;
        userLines.push(`${who}: ${m.content}`);
      }
      userLines.push(``, `Continue from this — don't restart. Build on what was said before.`);
    }
    userLines.push(``, `Generate a 4-6 line exchange starting with ${a.name}.`);

    const { parsed, tokensIn, tokensOut } = await completeStructured({
      model: env.MODEL_CHATTER,
      system: systemLines.join("\n"),
      user: userLines.join("\n"),
      schema: SoulInteractionLLMSchema,
      schemaName: "soul_interaction",
      maxTokens: 700,
    });

    // Resolve speakers and persist to soul_memory so future interactions
    // build on this exchange.
    const lines = parsed.lines.map((l) => {
      const speakerSoul = l.speaker === "a" ? a : b;
      return {
        soul_id: speakerSoul.id,
        name: speakerSoul.name,
        text: l.text.trim(),
      };
    });

    // Best-effort embed each line for soul_memory.embedding.
    const embeddings = await Promise.all(
      lines.map((l) => embed(l.text).catch(() => null)),
    );

    // Insert into soul_memory: each line creates two rows — one from each
    // soul's perspective (speaker_is_self differs).
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i]!;
      const emb = embeddings[i];
      const embJson = emb ? JSON.stringify(emb) : null;
      const speakerIsA = ln.soul_id === a.id;
      // a's perspective
      await db.execute(
        `INSERT INTO soul_memory (src_soul_id, other_soul_id, speaker_is_self, content, embedding)
         VALUES (?, ?, ?, ?, ?)`,
        [a.id, b.id, speakerIsA ? 1 : 0, ln.text, embJson],
      );
      // b's perspective
      await db.execute(
        `INSERT INTO soul_memory (src_soul_id, other_soul_id, speaker_is_self, content, embedding)
         VALUES (?, ?, ?, ?, ?)`,
        [b.id, a.id, speakerIsA ? 0 : 1, ln.text, embJson],
      );
    }

    // Backwards-compat: surface first 'a' and first 'b' lines.
    const firstA = lines.find((l) => l.soul_id === a.id);
    const firstB = lines.find((l) => l.soul_id === b.id);
    const lineA = firstA?.text ?? "";
    const lineB = firstB?.text ?? "";

    const response: SoulInteractionResponse = {
      soul_a: { id: a.id, name: a.name, line: lineA },
      soul_b: { id: b.id, name: b.name, line: lineB },
      line_a: lineA,
      line_b: lineB,
      lines,
      model: env.MODEL_CHATTER,
      tokens_in: tokensIn,
      tokens_out: tokensOut,
    };
    return c.json(response);
  },
);
