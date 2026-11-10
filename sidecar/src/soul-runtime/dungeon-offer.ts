import { createHash } from "node:crypto";
import { z } from "zod";
import type { Pool, RowDataPacket } from "mysql2/promise";
import type { SoulLifeDecision, SoulLifeEvent } from "./continuous-life.ts";
import { DungeonObservationSchema } from "./dungeon-observation.ts";
import { fixedCohortSize } from "../jev.ts";
import { coreSchemas } from "../core-dialect.ts";
import { DEADMINES_LFG_DUNGEON_ID, DEADMINES_MAP_ID } from "./dungeon-ids.ts";

const member = z.object({ soul_id: z.number().int().safe().positive(), observation: DungeonObservationSchema }).strict();
export const DungeonPreparationOfferSchema = z.object({
  run_id: z.string().uuid(), boot_id: z.string().min(1).max(128),
  dungeon_id: z.literal(DEADMINES_LFG_DUNGEON_ID), dungeon_map_id: z.literal(DEADMINES_MAP_ID),
  window_start_ms: z.number().int().safe().nonnegative(), expires_at_ms: z.number().int().safe().positive(),
  members: z.array(member).length(5), preparation_available: z.literal(true), execution_available: z.literal(false),
  evidence_source: z.literal("persisted_native_roster"),
}).strict().refine(o => o.expires_at_ms === o.window_start_ms + 300_000 &&
  new Set(o.members.map(m => m.soul_id)).size === 5 && new Set(o.members.map(m => m.observation.character_guid)).size === 5 &&
  new Set(o.members.map(m => m.observation.team_id)).size === 1 &&
  o.members.every(m => m.observation.native_generation > 0 && m.observation.level_in_catalog_range &&
    !m.observation.native_lock_present && m.observation.idle_for_lfg && m.observation.talent_points > 0) &&
  o.members.filter(m => m.observation.native_role === "tank").length === 1 &&
  o.members.filter(m => m.observation.native_role === "healer").length === 1 &&
  o.members.filter(m => m.observation.native_role === "damage").length === 3);
export type DungeonPreparationOffer = z.infer<typeof DungeonPreparationOfferSchema>;

/** The staged pilot must be able to ask five independent owners BEFORE native
 * execution is enabled. This gate permits only a finite readiness-backed offer;
 * it is deliberately not used by any lease, queue, dispatch or motor endpoint. */
export function dungeonPreparationOfferingEnabled(config: {
  mode: string; samplePercent: number; cohort: readonly number[];
}, flags: Readonly<Record<string, string | undefined>> = process.env) {
  return config.mode === "hybrid" && config.samplePercent === 0 && config.cohort.length === fixedCohortSize() &&
    new Set(config.cohort).size === fixedCohortSize() && config.cohort.every(id => Number.isSafeInteger(id) && id > 0) &&
    (flags.AI_MMO_SOUL_DUNGEON_ENABLED === "1" || flags.AI_MMO_SOUL_DUNGEON_CONSENT_ENABLED === "1");
}

function preparationWindowStart(event: SoulLifeEvent, cohort: ReadonlySet<number>, nowMs: number) {
  if (cohort.size !== fixedCohortSize() || [...cohort].some(id => !Number.isSafeInteger(id) || id <= 0) ||
      !cohort.has(event.soul_id) || !Number.isSafeInteger(nowMs) ||
      event.source.kind !== "native" || event.source.identity !== "worldserver.quest" ||
      event.kind !== "quest.snapshot" || event.authority !== "observed" || event.audience !== "self" ||
      event.actor_soul_id !== event.soul_id) return null;
  const start = Math.floor(event.occurred_at_ms / 300_000) * 300_000;
  if (nowMs < event.observed_at_ms || nowMs >= start + 290_000) return null;
  return start;
}

/** A roster suggestion is not any participant's consent or native permission.
 * Same-boot identities share a finite observation window, never a renewable run. */
export function buildDungeonPreparationOffer(event: SoulLifeEvent,
  candidates: readonly { event: SoulLifeEvent; characterGuid: number }[], cohort: ReadonlySet<number>, nowMs = Date.now()) {
  const start = preparationWindowStart(event, cohort, nowMs);
  if (start === null) return null;
  const members: z.infer<typeof member>[] = [], seen = new Set<number>();
  for (const candidate of candidates) {
    const e = candidate.event, parsed = DungeonObservationSchema.safeParse(e.payload.dungeon_observation);
    if (!cohort.has(e.soul_id) || e.source.kind !== "native" || e.source.identity !== "worldserver.quest" ||
        e.source.boot_id !== event.source.boot_id || e.kind !== "quest.snapshot" || e.authority !== "observed" ||
        e.audience !== "self" || e.actor_soul_id !== e.soul_id || e.observed_at_ms > nowMs ||
        e.occurred_at_ms > e.observed_at_ms || e.occurred_at_ms < start || e.occurred_at_ms >= start + 300_000 ||
        !parsed.success || parsed.data.character_guid !== candidate.characterGuid ||
        parsed.data.actor_generation !== e.actor_generation || parsed.data.native_generation === 0 ||
        !parsed.data.level_in_catalog_range || parsed.data.native_lock_present || !parsed.data.idle_for_lfg ||
        parsed.data.talent_points === 0 || parsed.data.native_role === "unknown") continue;
    // Ambiguous same-soul inputs cannot be ranked into fabricated freshness.
    if (seen.has(e.soul_id)) return null;
    seen.add(e.soul_id); members.push({ soul_id: e.soul_id, observation: parsed.data });
  }
  if (new Set(members.map(m => m.observation.character_guid)).size !== members.length) return null;
  members.sort((a,b) => a.soul_id-b.soul_id);
  for (const team of [0,1]) {
    const same = members.filter(m => m.observation.team_id === team);
    const tanks = same.filter(m => m.observation.native_role === "tank");
    const healers = same.filter(m => m.observation.native_role === "healer");
    const damage = same.filter(m => m.observation.native_role === "damage");
    for (let i=0; i<Math.min(tanks.length,healers.length,Math.floor(damage.length/3)); i++) {
      const roster = [tanks[i]!,healers[i]!,...damage.slice(i*3,i*3+3)].sort((a,b) => a.soul_id-b.soul_id);
      const own = roster.find(m => m.soul_id === event.soul_id);
      const observed = DungeonObservationSchema.safeParse(event.payload.dungeon_observation);
      if (!own || !observed.success || observed.data.actor_generation !== event.actor_generation ||
          JSON.stringify(own.observation) !== JSON.stringify(observed.data)) continue;
      const digest = createHash("sha256").update(JSON.stringify({ boot: event.source.boot_id, start, roster })).digest("hex");
      const run = `${digest.slice(0,8)}-${digest.slice(8,12)}-5${digest.slice(13,16)}-8${digest.slice(17,20)}-${digest.slice(20,32)}`;
      return DungeonPreparationOfferSchema.parse({ run_id:run, boot_id:event.source.boot_id, dungeon_id:DEADMINES_LFG_DUNGEON_ID, dungeon_map_id:DEADMINES_MAP_ID,
        window_start_ms:start, expires_at_ms:start+300_000, members:roster, preparation_available:true,
        execution_available:false, evidence_source:"persisted_native_roster" });
    }
  }
  return null;
}

export function validateDungeonPreparationScope(decision: SoulLifeDecision, event: SoulLifeEvent, nowMs = Date.now()) {
  const offer = DungeonPreparationOfferSchema.parse(event.payload.dungeon_preparation_offer);
  const own = offer.members.find(m => m.soul_id === event.soul_id), activity = decision.activity;
  const observation = DungeonObservationSchema.parse(event.payload.dungeon_observation);
  const peers = activity?.scope.participant_soul_ids.slice().sort((a,b)=>a-b);
  const expected = offer.members.filter(m=>m.soul_id!==event.soul_id).map(m=>m.soul_id).sort((a,b)=>a-b);
  if (!own || !activity || activity.adapter !== "dungeon" || event.source.kind !== "native" ||
      event.source.identity !== "worldserver.quest" || event.source.boot_id !== offer.boot_id ||
      event.kind !== "quest.snapshot" || event.authority !== "observed" || event.audience !== "self" ||
      event.actor_soul_id !== event.soul_id || event.actor_generation !== own.observation.actor_generation ||
      !Number.isSafeInteger(nowMs) || event.observed_at_ms > nowMs || event.occurred_at_ms < offer.window_start_ms ||
      event.occurred_at_ms >= offer.expires_at_ms || nowMs >= offer.expires_at_ms ||
      JSON.stringify(observation) !== JSON.stringify(own.observation) ||
      activity.expires_after_ms > offer.expires_at_ms-nowMs ||
      activity.scope.target_ids.length !== 1 || activity.scope.target_ids[0] !== 6 ||
      peers?.length !== 4 || peers.some((id,i)=>id!==expected[i]) ||
      activity.scope.item_id !== null || activity.scope.quantity !== null || activity.scope.max_price_copper !== null ||
      activity.scope.constraints.length !== 1 || activity.scope.constraints[0] !== `dungeon_run:${offer.run_id}`) {
    throw new Error("dungeon_requires_exact_preparation_offer");
  }
  return offer;
}

/** Bounded fixed-cohort lookup. Caller flags cannot supply consent, roster or
 * timestamps. The incoming self observation replaces only its own prior row. */
export async function hydrateDungeonPreparationOffer(db: Pick<Pool,"query">, event: SoulLifeEvent,
  characterGuid: number, cohort: ReadonlySet<number>, enabled: boolean, nowMs = Date.now()) {
  if (!enabled) return null;
  const start = preparationWindowStart(event, cohort, nowMs);
  if (start === null) return null;
  // Admission already rejects peers before this finite window. The schema and
  // DB CHECK guarantee observed >= occurred, so both lower bounds preserve the
  // latest eligible row while permitting bounded existing timestamp-index reads.
  // Do not add an upper bound: a newer future/invalid observation must continue
  // to suppress the older ready row, not resurrect it as permission.
  const [rows] = await db.query<RowDataPacket[]>(`SELECT p.soul_id,p.character_guid,e.event_id,e.source_boot_id,
    e.actor_generation,e.occurred_at_ms,e.observed_at_ms,e.payload_json
    FROM soul_playerbot p JOIN ${coreSchemas().characters}.characters c ON c.guid=p.character_guid AND c.online=1
    LEFT JOIN soul_life_state s ON s.soul_id=p.soul_id
    LEFT JOIN soul_activity_plan a ON a.activity_id=s.active_activity_id
    LEFT JOIN soul_life_event e ON e.event_id=(SELECT latest.event_id FROM soul_life_event latest
      WHERE latest.actor_soul_id=p.soul_id AND latest.source_kind='native' AND latest.source_identity='worldserver.quest'
        AND latest.source_boot_id=? AND latest.event_kind='quest.snapshot'
        AND latest.audience='self' AND latest.authority='observed'
        AND latest.observed_at_ms>=? AND latest.occurred_at_ms>=?
      ORDER BY latest.occurred_at_ms DESC,latest.observed_at_ms DESC,latest.event_id DESC LIMIT 1)
    WHERE p.soul_id IN (?) AND (a.activity_id IS NULL OR a.state NOT IN ('approved','active')
      OR a.expires_at<=NOW(3) OR a.adapter='dungeon') ORDER BY p.soul_id LIMIT 100`,
  [event.source.boot_id,start,start,[...cohort]]);
  // No substitution for an unavailable or already-committed current actor.
  if (!rows.some(r=>Number(r.soul_id)===event.soul_id && Number(r.character_guid)===characterGuid)) return null;
  const candidates = rows.flatMap(row => {
    if (Number(row.soul_id)===event.soul_id) return [{event,characterGuid}];
    if (!row.event_id) return [];
    let payload: Record<string,unknown>;
    try { payload = typeof row.payload_json === "string" ? JSON.parse(row.payload_json) : row.payload_json; }
    catch { return []; }
    if (!payload || typeof payload !== "object") return [];
    return [{ characterGuid:Number(row.character_guid), event:{ ...event, event_id:String(row.event_id),
      soul_id:Number(row.soul_id), actor_soul_id:Number(row.soul_id), actor_generation:Number(row.actor_generation),
      occurred_at_ms:Number(row.occurred_at_ms), observed_at_ms:Number(row.observed_at_ms), payload,
      source:{kind:"native" as const,identity:"worldserver.quest",boot_id:String(row.source_boot_id)} } }];
  });
  return buildDungeonPreparationOffer(event,candidates,cohort,nowMs);
}
