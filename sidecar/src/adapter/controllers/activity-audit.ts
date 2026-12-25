// Bounded native activity sample, the Forever home of
// lua/scripts/06_native_activity_audit.lua. Every 60 s it rotates through at
// most 1,200 of the bodies in the latest world.snapshot (a 3,000-body roster is
// covered over three samples) and prints aggregate counts. Counts are not
// objective or completion receipts. Never logs identities, chat, inventory or
// human positions.

import { knownSoulForBot } from "../bot-souls.ts";
import type { BotState, PlayerRef } from "../protocol.ts";
import type { AdapterContext, Controller } from "../runtime.ts";

export const SCAN_WINDOW = 1200;
export const MAX_PLAYERS = 3200;
const SAMPLE_MS = 60_000;
/** Battleground and arena maps of the 3.3.5 list; Classic has 489, 529 and 30. */
const PVP_MAPS = new Set([489, 529, 30, 566, 628, 559, 562, 572, 617, 618]);
const WARSONG_MAP = 489;
const WARSONG_TYPE = 2;

export type ActivityCounts = Record<
  | "sampled" | "souls" | "bots_uncached" | "humans" | "unknown" | "read_errors" | "dead" | "moving" | "combat"
  | "grouped" | "lfg" | "queued" | "in_pvp" | "ws_alliance" | "ws_horde" | "ws_instances"
  | "bracket_alliance" | "bracket_horde" | "truncated",
  number
>;

type Body = ({ kind: "human" } & PlayerRef) | ({ kind: "bot" } & BotState);

interface AuditState { cursor: number; nextSample: number }

function auditState(ctx: AdapterContext): AuditState {
  return ctx.state<AuditState>("activity-audit", () => ({ cursor: 0, nextSample: 0 }));
}

/** A.sample(players): `soul` reads the cached soul mapping only, like cached_playerbot_soul. */
export function sampleActivity(state: { cursor: number }, players: readonly Body[], soul: (guid: number) => number | null): ActivityCounts {
  const c: ActivityCounts = {
    sampled: 0, souls: 0, bots_uncached: 0, humans: 0, unknown: 0, read_errors: 0,
    dead: 0, moving: 0, combat: 0, grouped: 0, lfg: 0, queued: 0, in_pvp: 0,
    ws_alliance: 0, ws_horde: 0, ws_instances: 0, bracket_alliance: 0, bracket_horde: 0,
    truncated: players.length > SCAN_WINDOW ? 1 : 0,
  };
  const instances = new Set<number>();
  const total = Math.min(players.length, MAX_PLAYERS);
  const sample = Math.min(total, SCAN_WINDOW);
  for (let i = 0; i < sample; i++) {
    state.cursor = (state.cursor % total) + 1;
    c.sampled++;
    const p = players[state.cursor - 1]!;
    if (p.kind === "human") { c.humans++; continue; }
    const mapped = soul(p.guid);
    if (typeof mapped !== "number" || mapped <= 0) { c.bots_uncached++; continue; }
    c.souls++;
    const alive = p.alive ?? p.hp_pct > 0;
    const bg = p.bg_instance ?? 0;
    if (!alive) c.dead++;
    if (p.moving) c.moving++;
    if (p.in_combat) c.combat++;
    if (p.in_group) c.grouped++;
    if (p.in_lfg) c.lfg++;
    if (p.bg_queued) c.queued++;
    if (PVP_MAPS.has(p.map) && bg > 0) c.in_pvp++;
    const faction = p.team === 0 ? "alliance" : p.team === 1 ? "horde" : null;
    if (faction && p.level >= 50 && p.level <= 59) c[`bracket_${faction}`]++;
    if (faction && p.map === WARSONG_MAP && p.bg_type === WARSONG_TYPE && bg > 0) {
      c[`ws_${faction}`]++;
      instances.add(bg);
    }
  }
  c.ws_instances = instances.size;
  return c;
}

export function formatActivity(c: ActivityCounts): string {
  const fields = Object.entries(c).map(([k, v]) => `${k}=${v}`).sort();
  return `[ai-mmo] native_activity_sample ${fields.join(" ")}`;
}

export const activityAuditController: Controller<"world.snapshot"> = {
  name: "activity-audit",
  feature: "activity_audit",
  kinds: ["world.snapshot"],
  handle(ctx, event) {
    const s = auditState(ctx);
    if (ctx.now() < s.nextSample) return;
    s.nextSample = ctx.now() + SAMPLE_MS;
    try {
      const players: Body[] = [
        ...event.humans.map((h) => ({ kind: "human" as const, ...h })),
        ...event.bots.map((b) => ({ kind: "bot" as const, ...b })),
      ];
      console.log(formatActivity(sampleActivity(s, players, (guid) => knownSoulForBot(ctx, guid))));
    } catch {
      console.log("[ai-mmo] native_activity_sample sample_failed=1");
    }
  },
};
