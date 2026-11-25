// Shared-quest pair candidates (lua/scripts/02_quest_pairing.lua) and the reviewed quest focus catalog
// (lua/scripts/04_quest_focus_catalog.lua) on protocol v2. Read-only candidate evidence, NOT authorization to invite or
// control a bot: the native facts come from the engine's quest_pair reader, the soul mapping, opt-ins and catalog from
// here.

import type { RowDataPacket } from "mysql2/promise";
import { pool } from "../db.ts";
import { resolveCoreDialect } from "../core-dialect.ts";
import { knownSoulForBot, soulForBot } from "./bot-souls.ts";
import { capture, resolve, type ActorRef } from "./chat-runtime.ts";
import type { PlayerRef } from "./protocol.ts";
import type { AdapterContext } from "./runtime.ts";
import { AdapterActionError, observe } from "./v2.ts";

const env = (key: string) => process.env[key] ?? "";
const U32 = 4294967295;

// ---------- 04_quest_focus_catalog.lua ----------------------------------------

function allowedIds(): Set<number> {
  const out = new Set<number>();
  const raw = env("LIVING_WORLD_QUEST_FOCUS_IDS");
  for (const token of raw.split(",").filter((t) => t.length > 0)) {
    const id = Number(token);
    if (!Number.isInteger(id) || id <= 0 || id > 2147483647) return new Set();
    out.add(id);
    if (out.size > 16) return new Set();
  }
  return out;
}

/**
 * Explicitly reviewed quest ids only (LIVING_WORLD_QUEST_FOCUS_IDS, at most 16). A structural check is not capability
 * certification: no start item, no player kills, no item objectives, one to four creature kill objectives.
 */
export const focusCatalog = {
  supportedCache: new Map<number, boolean>(),
  mapCache: new Map<string, boolean>(),
  enabled(): boolean {
    return env("LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED") === "1";
  },
  async supported(id: number): Promise<boolean> {
    if (!this.enabled() || !allowedIds().has(id)) return false;
    const hit = this.supportedCache.get(id);
    if (hit !== undefined) return hit;
    let ok = false;
    try {
      const d = resolveCoreDialect();
      const world = d.schemas.world;
      if (d.dialect === "forever") {
        // Forever objectives: every row a creature kill (Type 0) with a positive entry and count; no start item.
        const [rows] = await pool().execute<RowDataPacket[]>(
          `SELECT t.StartItem start_item,
             (SELECT COUNT(*) FROM ${world}.quest_objectives o WHERE o.QuestID=t.ID AND o.Type=0 AND o.ObjectID>0 AND o.Amount>0) kills,
             (SELECT COUNT(*) FROM ${world}.quest_objectives o WHERE o.QuestID=t.ID AND NOT (o.Type=0 AND o.ObjectID>0 AND o.Amount>0)) other
           FROM ${world}.quest_template t WHERE t.ID=?`, [id]);
        const r = rows[0];
        ok = !!r && Number(r.start_item) === 0 && Number(r.other) === 0 && Number(r.kills) > 0 && Number(r.kills) <= 4;
      } else {
        const [rows] = await pool().execute<RowDataPacket[]>(
          `SELECT StartItem,RequiredPlayerKills,RequiredItemId1,RequiredItemId2,RequiredItemId3,RequiredItemId4,RequiredItemId5,
             RequiredItemId6,RequiredNpcOrGo1,RequiredNpcOrGo2,RequiredNpcOrGo3,RequiredNpcOrGo4,RequiredNpcOrGoCount1,
             RequiredNpcOrGoCount2,RequiredNpcOrGoCount3,RequiredNpcOrGoCount4 FROM ${world}.quest_template WHERE ID=?`, [id]);
        const r = rows[0];
        if (r) {
          const zero = ["StartItem", "RequiredPlayerKills", "RequiredItemId1", "RequiredItemId2", "RequiredItemId3", "RequiredItemId4",
            "RequiredItemId5", "RequiredItemId6"].every((k) => Number(r[k]) === 0);
          let objectives = 0;
          let valid = zero;
          for (let i = 1; i <= 4 && valid; i++) {
            const entry = Number(r[`RequiredNpcOrGo${i}`]), n = Number(r[`RequiredNpcOrGoCount${i}`]);
            if (entry < 0 || (entry === 0 && n !== 0) || (entry > 0 && n === 0)) valid = false;
            if (entry > 0) objectives++;
          }
          ok = valid && objectives > 0;
        }
      }
    } catch {
      ok = false;
    }
    this.supportedCache.set(id, ok);
    return ok;
  },
  async onMap(id: number, map: number): Promise<boolean> {
    if (!(await this.supported(id)) || !Number.isInteger(map) || map < 0 || map > 65535) return false;
    const key = `${id}:${map}`;
    const hit = this.mapCache.get(key);
    if (hit !== undefined) return hit;
    let ok = false;
    try {
      const world = resolveCoreDialect().schemas.world;
      const [rows] = await pool().execute<RowDataPacket[]>(
        `SELECT QuestID FROM ${world}.quest_poi WHERE QuestID=? AND ObjectiveIndex>=0 AND MapID=? LIMIT 1`, [id, map]);
      ok = rows.length > 0;
    } catch {
      ok = false;
    }
    this.mapCache.set(key, ok);
    return ok;
  },
};

// ---------- 02_quest_pairing.lua ------------------------------------------------

export interface PairCandidate {
  a: ActorRef;
  b: ActorRef;
  quest_id: number;
  /** Seconds (os.time) after which the candidate is stale. */
  expires_at: number;
  rendezvous?: true;
}

interface PairActor {
  guid: number;
  eligible: boolean;
  level: number;
  team: number;
  map: number;
  instance: number;
  phase: number;
  x: number;
  y: number;
  z: number;
}

export interface QuestPairRead {
  a: PairActor;
  b: PairActor;
  rendezvous_compatible: boolean;
  distance: number;
  shared_quest_ids: number[];
  summon_on_group: boolean;
}

/** AI_MMO_QUEST_ACTIVITY_GUIDS: exactly two distinct bodies, or null when unset; [] when malformed. */
export function activityPair(): number[] | null {
  const raw = env("AI_MMO_QUEST_ACTIVITY_GUIDS");
  if (raw === "") return null;
  const m = /^([1-9]\d*),([1-9]\d*)$/.exec(raw);
  if (!m || m[1]!.length > 10 || m[2]!.length > 10 || Number(m[1]) > U32 || Number(m[2]) > U32 || m[1] === m[2]) return [];
  return [Number(m[1]), Number(m[2])];
}

async function mappedSoul(ctx: AdapterContext, guid: number): Promise<number | null> {
  return knownSoulForBot(ctx, guid) ?? (await soulForBot(ctx, guid));
}

/** P.inspect(a, b, {rendezvous}): the one shared, unrewarded, incomplete quest of two idle soul bots, or null. */
export async function inspectPair(ctx: AdapterContext, a: PlayerRef, b: PlayerRef, options: { rendezvous?: boolean } = {},
  read?: (a: PlayerRef, b: PlayerRef) => Promise<QuestPairRead | null>): Promise<PairCandidate | null> {
  const remote = options.rendezvous === true;
  try {
    // Match invitation direction to the native bot-party leader opt-in.
    const leader = env("AI_MMO_BOT_PARTY_LEADER_GUID");
    if (leader !== "" && (!/^[1-9]\d*$/.test(leader) || leader !== String(a.guid))) return null;
    // Do not consume a one-shot activity trial with an unselected partner.
    const pair = activityPair();
    if (pair && (pair.length !== 2 || !((a.guid === pair[0] && b.guid === pair[1]) || (a.guid === pair[1] && b.guid === pair[0])))) return null;
    if (!a.is_bot || !b.is_bot || a.guid === b.guid) return null;
    const r = read ? await read(a, b) : await readPair(ctx, a, b);
    if (!r || !r.a.eligible || !r.b.eligible) return null;
    const [sa, sb] = [await mappedSoul(ctx, a.guid), await mappedSoul(ctx, b.guid)];
    if (!sa || sa <= 0 || !sb || sb <= 0) return null;
    const trial = focusCatalog.enabled();
    if (remote) {
      if (env("LIVING_WORLD_QUEST_RENDEZVOUS_ENABLED") !== "1" || r.summon_on_group || !trial || !r.rendezvous_compatible) return null;
    } else if (!r.rendezvous_compatible || !(r.distance >= 0 && r.distance <= 60)) return null;
    if (Math.abs(r.a.level - r.b.level) > 3) return null;
    for (const id of r.shared_quest_ids) {
      if (trial && !(await focusCatalog.supported(id))) continue;
      if (remote && !(await focusCatalog.onMap(id, r.a.map))) continue;
      return { a: capture(a), b: capture(b), quest_id: id, expires_at: Math.floor(ctx.now() / 1000) + 15,
        ...(remote ? { rendezvous: true as const } : {}) };
    }
    return null;
  } catch {
    return null;   // missing readers or stale handles fail closed
  }
}

async function readPair(ctx: AdapterContext, a: PlayerRef, b: PlayerRef): Promise<QuestPairRead | null> {
  try {
    const data = await observe(ctx, a.guid, a.generation ?? 0, ["quest_pair"], { peer: b.guid });
    return (data.quest_pair as unknown as QuestPairRead) ?? null;
  } catch (err) {
    if (!(err instanceof AdapterActionError)) throw err;
    return null;
  }
}

/** P.revalidate(candidate): the same quest is still shared by the same live bodies. */
export async function revalidatePair(ctx: AdapterContext, c: PairCandidate | null,
  read?: (a: PlayerRef, b: PlayerRef) => Promise<QuestPairRead | null>): Promise<PairCandidate | null> {
  if (!c || Math.floor(ctx.now() / 1000) > c.expires_at) return null;
  const a = resolve(ctx, c.a), b = resolve(ctx, c.b);
  if (!a || !b) return null;
  const fresh = await inspectPair(ctx, a, b, { rendezvous: c.rendezvous === true }, read);
  return fresh && fresh.quest_id === c.quest_id ? fresh : null;
}
