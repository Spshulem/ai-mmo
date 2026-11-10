// /soul/decide — per-soul autonomous decision tick.
//
// Eluna calls this for each soul near an active player every ~30-60s. The
// LLM picks an intent: idle, walk_to_soul, start_conversation, return_home,
// wander, rest. State persists in ai_mmo.soul_state so cooldowns and
// recent-partner avoidance work across calls.

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { RowDataPacket } from "mysql2";
import {
  SoulDecideRequestSchema,
  SoulDecideLLMSchema,
  type SoulDecideResponse,
} from "../types.ts";
import { completeStructured } from "../llm.ts";
import { env } from "../env.ts";
import { pool } from "../db.ts";
import { resolveCoreDialect } from "../core-dialect.ts";

interface SoulRow extends RowDataPacket {
  id: number;
  name: string;
  persona_json: unknown;
  spawn_zone: string;
  map: number;
  home_x: number | null;
  home_y: number | null;
  home_z: number | null;
  work_x: number | null;
  work_y: number | null;
  work_z: number | null;
}

interface VenueRow extends RowDataPacket {
  kind: string;
  name: string;
  map: number;
  x: number;
  y: number;
  z: number;
}

interface StateRow extends RowDataPacket {
  current_intent: string;
  target_soul_id: number | null;
  intent_started_at: Date;
  last_partner_id: number | null;
  last_partner_at: Date | null;
}

interface InsightRow extends RowDataPacket {
  insight_text: string;
  trust_level: number;
}

// Don't pick the same conversation partner more than once every N seconds.
const PARTNER_COOLDOWN_SEC = 90;

export const soulDecideRoute = new Hono();

soulDecideRoute.post(
  "/",
  zValidator("json", SoulDecideRequestSchema),
  async (c) => {
    const req = c.req.valid("json");
    const db = pool();

    // Resolve self by creature_guid.
    const [selfRows] = await db.execute<SoulRow[]>(
      `SELECT id, name, persona_json, spawn_zone, map,
              home_x, home_y, home_z, work_x, work_y, work_z
       FROM soul WHERE creature_guid = ? LIMIT 1`,
      [req.creature_guid],
    );
    const self = selfRows[0];
    if (!self) return c.json({ error: "soul not found" }, 404);

    // Look up the zone's social venue (prefer 'inn', fall back to any).
    const [venues] = await db.execute<VenueRow[]>(
      `SELECT kind, name, map, x, y, z FROM zone_venue
       WHERE zone = ? ORDER BY (kind = 'inn') DESC LIMIT 1`,
      [self.spawn_zone],
    );
    const social = venues[0];

    const persona =
      typeof self.persona_json === "string"
        ? JSON.parse(self.persona_json)
        : (self.persona_json as Record<string, unknown>);

    // ---------- Deterministic schedule short-circuit -------------------------
    //
    // Before the LLM, check: is this soul where they should be at this time?
    // If they're > THRESHOLD yards from their expected location, skip the LLM
    // and force the matching go_to_* intent. This guarantees visible
    // schedule-driven movement and saves an LLM call.
    if (
      req.current_x != null &&
      req.current_y != null &&
      self.home_x != null &&
      self.work_x != null
    ) {
      // What location does the soul "belong at" right now?
      let target: { x: number; y: number; z: number; intent: SoulDecideResponse["intent"] } | null = null;
      const tod = req.time_of_day;
      // Stationary occupations cap the distance from home — a smith won't
      // wander to the inn at night the way a teamster might. Detect via
      // location.stationary in persona.
      const isStationary = !!(
        persona.location &&
        typeof persona.location === "object" &&
        (persona.location as Record<string, unknown>).stationary === true
      );

      // 30% chance to skip the schedule even when far — gives some randomness.
      const skipSchedule = Math.random() < 0.3;
      if (!skipSchedule) {
        if (tod === "night") {
          target = { x: self.home_x, y: self.home_y!, z: self.home_z!, intent: "go_home" };
        } else if (tod === "morning") {
          // 50/50 between home and work in the morning
          if (Math.random() < 0.5) {
            target = { x: self.work_x, y: self.work_y!, z: self.work_z!, intent: "go_to_work" };
          } else {
            target = { x: self.home_x, y: self.home_y!, z: self.home_z!, intent: "go_home" };
          }
        } else if (tod === "afternoon") {
          target = { x: self.work_x, y: self.work_y!, z: self.work_z!, intent: "go_to_work" };
        } else if (tod === "evening" && social && !isStationary) {
          target = { x: social.x, y: social.y, z: social.z, intent: "go_to_social" };
        } else if (tod === "evening" && isStationary) {
          target = { x: self.home_x, y: self.home_y!, z: self.home_z!, intent: "go_home" };
        }
      }

      if (target) {
        const dx = req.current_x - target.x;
        const dy = req.current_y - target.y;
        const dist = Math.hypot(dx, dy);
        const THRESHOLD = 18;
        if (dist > THRESHOLD) {
          // Force the schedule move. No LLM call — saves $0.001 per skip.
          await db.execute(
            `INSERT INTO soul_state (soul_id, current_intent, target_soul_id)
             VALUES (?, ?, NULL)
             ON DUPLICATE KEY UPDATE current_intent=VALUES(current_intent),
                                      target_soul_id=NULL,
                                      intent_started_at=NOW()`,
            [self.id, target.intent],
          );
          const response: SoulDecideResponse = {
            intent: target.intent,
            target_soul_id: null,
            target_creature_guid: null,
            target_player_guid: null,
            target_map: self.map,
            target_x: target.x,
            target_y: target.y,
            target_z: target.z,
            reasoning: `(schedule) it's ${tod}; ${dist.toFixed(0)}y from where i should be`,
            soul_id: self.id,
            soul_name: self.name,
            model: "(deterministic)",
          };
          return c.json(response);
        }
      }
    }
    // ---------- end short-circuit -------------------------------------------

    // Resolve nearby creature_guids to soul_ids via one batch query.
    if (req.nearby.length > 0) {
      const guids = req.nearby.map((n) => n.creature_guid);
      const placeholders = guids.map(() => "?").join(",");
      const [resolved] = await db.execute<Array<RowDataPacket & { id: number; creature_guid: number }>>(
        `SELECT id, creature_guid FROM soul WHERE creature_guid IN (${placeholders})`,
        guids,
      );
      const guidToId = new Map<number, number>();
      for (const r of resolved) guidToId.set(r.creature_guid, r.id);
      for (const n of req.nearby) {
        const sid = guidToId.get(n.creature_guid);
        if (sid != null) n.soul_id = sid;
      }
      // Drop any that didn't resolve (not real souls).
      req.nearby = req.nearby.filter((n) => n.soul_id > 0);
    }

    // Current state.
    const [stateRows] = await db.execute<StateRow[]>(
      "SELECT current_intent, target_soul_id, intent_started_at, last_partner_id, last_partner_at FROM soul_state WHERE soul_id = ? LIMIT 1",
      [self.id],
    );
    const state = stateRows[0];

    // Filter nearby to exclude recent partner (cooldown).
    const now = Date.now();
    const lastPartnerCooldownMs = PARTNER_COOLDOWN_SEC * 1000;
    const cooledNearby = req.nearby.filter((n) => {
      if (n.soul_id === self.id) return false;
      if (state?.last_partner_id === n.soul_id && state?.last_partner_at) {
        if (now - new Date(state.last_partner_at).getTime() < lastPartnerCooldownMs) {
          return false;
        }
      }
      return true;
    });

    // Build prompt.
    const systemLines = [
      `You are ${self.name}, an NPC in a ${resolveCoreDialect().gameLabel} RP world. Decide what to do RIGHT NOW.`,
      `You are a real person with goals, opinions, and impatience. The world is alive — you should`,
      `mostly be DOING something, not standing still. Plan your action like a person mid-day, not a`,
      `statue waiting to be addressed.`,
      ``,
      `=== Daily rhythm matters ===`,
      `Most souls follow a loose schedule: morning at home or beginning work, afternoon at work,`,
      `evening at the social hub (inn/plaza), night at home. Pick "go_home", "go_to_work", or`,
      `"go_to_social" when your CURRENT location doesn't match where you'd realistically be at`,
      `this hour. If you're already at the right place, do something there (idle, wander, rest,`,
      `or engage a nearby soul/player).`,
      ``,
      `=== Available intents ===`,
      `- "approach_player": walk up to a specific player nearby. Use this when you have something to`,
      `  say to them or want to size them up. STRONGLY PREFER this if a player is within 25y and you`,
      `  haven't engaged them yet.`,
      `- "walk_to_soul": physically walk toward a specific other soul nearby because you want to`,
      `  talk to, work with, or check on them.`,
      `- "start_conversation": you're already next to a specific soul (~5y); begin chatting now.`,
      `- "errand": small purposeful walk for a specific reason that isn't home/work/social.`,
      `- "go_home": walk back to your home (your spawn point).`,
      `- "go_to_work": walk to your usual workplace.`,
      `- "go_to_social": walk to the zone's social hub (inn or plaza).`,
      `- "wander": shuffle a few yards aimlessly.`,
      `- "rest": sit or kneel where you are. Pick this only if you'd realistically be sitting now.`,
      `- "idle": stand still for a moment. Pick this RARELY — only if you have a specific reason.`,
      ``,
      `Bias of decision distribution:`,
      `  - If a player is within 25y and you have something to express → approach_player`,
      `  - If a friend/relative is within 10y you haven't talked to recently → start_conversation`,
      `  - If a friend/relative is 10-30y away you want to engage → walk_to_soul`,
      `  - Otherwise mix errand, wander, rest, idle, return_home based on your persona/schedule`,
      `  - "idle" should be ~10% of decisions, not the default.`,
      ``,
      `Stationary occupations (innkeeper, smith) shouldn't go on long errands but CAN approach`,
      `nearby players or chat with neighbors.`,
      ``,
      `=== Your persona ===`,
      JSON.stringify(persona, null, 2),
    ];
    const userLines: string[] = [
      `Time of day: ${req.time_of_day}.`,
      ``,
      `Your most recent intent: ${state?.current_intent ?? "idle"} (started ${state?.intent_started_at ?? "—"})`,
      `Last conversation partner soul_id: ${state?.last_partner_id ?? "none"}`,
      ``,
      `=== Where you are vs where you usually are ===`,
      self.home_x != null
        ? `Home (your spawn): map=${self.map} (${self.home_x.toFixed(0)}, ${self.home_y!.toFixed(0)})`
        : "Home unknown",
      self.work_x != null
        ? `Work: (${self.work_x.toFixed(0)}, ${self.work_y!.toFixed(0)}) — about ${Math.hypot((self.work_x ?? 0) - (self.home_x ?? 0), (self.work_y ?? 0) - (self.home_y ?? 0)).toFixed(0)}y from home`
        : "No defined workplace",
      social
        ? `Zone social hub: ${social.name} (${social.x.toFixed(0)}, ${social.y.toFixed(0)})`
        : "No social hub mapped for your zone",
      ``,
    ];
    if (req.players.length > 0) {
      userLines.push(`Players nearby (these are real human players you could engage):`);
      for (const p of req.players
        .slice()
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 4)) {
        userLines.push(`  - player_guid=${p.player_guid} ${p.name} (${p.distance.toFixed(0)}y away)`);
      }
      userLines.push(``);
    }
    if (cooledNearby.length > 0) {
      userLines.push(`Nearby souls (sorted by distance):`);
      for (const n of cooledNearby
        .slice()
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 8)) {
        userLines.push(`  - soul_id=${n.soul_id} ${n.name} (${n.distance.toFixed(0)}y away)`);
      }
    } else {
      userLines.push(`No fresh nearby souls (you've talked to everyone recently or you're alone).`);
    }
    userLines.push(``, `What do you do RIGHT NOW?`);

    const { parsed, tokensIn, tokensOut } = await completeStructured({
      model: env.MODEL_CHATTER,
      system: systemLines.join("\n"),
      user: userLines.join("\n"),
      schema: SoulDecideLLMSchema,
      schemaName: "soul_decide",
      maxTokens: 200,
    });

    // Resolve target_creature_guid for the intent if applicable.
    let targetCreatureGuid: number | null = null;
    let targetSoulId: number | null = parsed.target_soul_id ?? null;
    let targetPlayerGuid: number | null = parsed.target_player_guid ?? null;
    if (
      (parsed.intent === "walk_to_soul" || parsed.intent === "start_conversation") &&
      targetSoulId != null
    ) {
      const target = req.nearby.find((n) => n.soul_id === targetSoulId);
      if (target) targetCreatureGuid = target.creature_guid;
      else targetSoulId = null; // LLM hallucinated — clear it
    }
    if (parsed.intent === "approach_player" && targetPlayerGuid != null) {
      const target = req.players.find((p) => p.player_guid === targetPlayerGuid);
      if (!target) targetPlayerGuid = null; // hallucinated
    } else {
      targetPlayerGuid = null;
    }

    // Update state. If intent is start_conversation, also record partner/time
    // so cooldown kicks in on subsequent decides.
    const isPartnerIntent =
      (parsed.intent === "walk_to_soul" || parsed.intent === "start_conversation") &&
      targetSoulId != null;
    if (isPartnerIntent) {
      await db.execute(
        `INSERT INTO soul_state (soul_id, current_intent, target_soul_id, last_partner_id, last_partner_at)
         VALUES (?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE current_intent=VALUES(current_intent),
                                  target_soul_id=VALUES(target_soul_id),
                                  intent_started_at=NOW(),
                                  last_partner_id=VALUES(last_partner_id),
                                  last_partner_at=VALUES(last_partner_at)`,
        [self.id, parsed.intent, targetSoulId, targetSoulId],
      );
    } else {
      await db.execute(
        `INSERT INTO soul_state (soul_id, current_intent, target_soul_id)
         VALUES (?, ?, NULL)
         ON DUPLICATE KEY UPDATE current_intent=VALUES(current_intent),
                                  target_soul_id=NULL,
                                  intent_started_at=NOW()`,
        [self.id, parsed.intent],
      );
    }

    // Resolve target coords for go_home / go_to_work / go_to_social.
    let targetMap: number | null = null;
    let targetX: number | null = null;
    let targetY: number | null = null;
    let targetZ: number | null = null;
    if (parsed.intent === "go_home" && self.home_x != null) {
      targetMap = self.map;
      targetX = self.home_x;
      targetY = self.home_y;
      targetZ = self.home_z;
    } else if (parsed.intent === "go_to_work" && self.work_x != null) {
      targetMap = self.map;
      targetX = self.work_x;
      targetY = self.work_y;
      targetZ = self.work_z;
    } else if (parsed.intent === "go_to_social" && social) {
      targetMap = social.map;
      targetX = social.x;
      targetY = social.y;
      targetZ = social.z;
    }

    const response: SoulDecideResponse = {
      intent: parsed.intent,
      target_soul_id: targetSoulId,
      target_creature_guid: targetCreatureGuid,
      target_player_guid: targetPlayerGuid,
      target_map: targetMap,
      target_x: targetX,
      target_y: targetY,
      target_z: targetZ,
      reasoning: parsed.reasoning,
      soul_id: self.id,
      soul_name: self.name,
      model: env.MODEL_CHATTER,
      tokens_in: tokensIn,
      tokens_out: tokensOut,
    };
    return c.json(response);
  },
);
