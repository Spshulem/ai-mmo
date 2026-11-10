import type { Pool, RowDataPacket } from "mysql2/promise";
import { SoulLifeEventSchema, type SoulLifeEvent } from "./continuous-life.ts";
import { buildDungeonEncounterOffer, DungeonEncounterObservationSchema } from "./dungeon-encounter-consent.ts";
import { fixedCohortSize } from "../jev.ts";
import { coreSchemas } from "../core-dialect.ts";

/** Query only the actual native five-body roster. An offer is a suggestion for
 * five independent Luna decisions, never a lease or encounter permission. */
export async function hydrateDungeonEncounterOffer(db: Pick<Pool,"query">, event: SoulLifeEvent,
  characterGuid: number, cohort: ReadonlySet<number>, enabled: boolean, nowMs = Date.now(),
  coordinated?: readonly SoulLifeEvent[]) {
  const own = DungeonEncounterObservationSchema.safeParse(event.payload.dungeon_encounter_observation);
  if (!enabled || cohort.size !== fixedCohortSize() || [...cohort].some(id=>!Number.isSafeInteger(id)||id<=0) ||
      !cohort.has(event.soul_id) || !own.success || own.data.instance.character_guid !== characterGuid ||
      own.data.instance.actor_generation !== event.actor_generation || event.kind !== "quest.snapshot" ||
      event.source.kind !== "native" || event.source.identity !== "worldserver.quest" ||
      event.authority !== "observed" || event.audience !== "self" || event.actor_soul_id !== event.soul_id ||
      !Number.isSafeInteger(nowMs) || event.occurred_at_ms>event.observed_at_ms ||
      event.observed_at_ms>nowMs || nowMs-event.occurred_at_ms>5000) return null;
  const [rows] = await db.query<RowDataPacket[]>(`SELECT p.soul_id,p.character_guid,e.event_id,e.source_boot_id,
    e.actor_generation,e.occurred_at_ms,e.observed_at_ms,e.payload_json
    FROM soul_playerbot p JOIN ${coreSchemas().characters}.characters c ON c.guid=p.character_guid AND c.online=1
    JOIN soul_native_runtime r ON r.singleton=1 AND r.boot_id=?
    LEFT JOIN soul_life_state s ON s.soul_id=p.soul_id
    LEFT JOIN soul_activity_plan a ON a.activity_id=s.active_activity_id
    LEFT JOIN soul_life_event e ON e.event_id=(SELECT latest.event_id FROM soul_life_event latest
      WHERE latest.actor_soul_id=p.soul_id AND latest.source_kind='native' AND latest.source_identity='worldserver.quest'
        AND latest.source_boot_id=? AND latest.event_kind='quest.snapshot'
        AND latest.audience='self' AND latest.authority='observed'
      ORDER BY latest.occurred_at_ms DESC,latest.observed_at_ms DESC,latest.event_id DESC LIMIT 1)
    WHERE p.character_guid IN (?) AND p.soul_id IN (?) AND
      (a.activity_id IS NULL OR a.state NOT IN ('approved','active') OR a.expires_at<=NOW(3)
        OR a.adapter='dungeon_encounter') ORDER BY p.soul_id LIMIT 6`,
  [event.source.boot_id,event.source.boot_id,own.data.instance.member_character_guids,[...cohort]]);
  if (rows.length !== 5 || !rows.some(r=>Number(r.soul_id)===event.soul_id &&
      Number(r.character_guid)===characterGuid)) return null;
  const candidates=[];
  for (const row of rows) {
    const soulId=Number(row.soul_id), body=Number(row.character_guid);
    if (coordinated) {
      const incoming=coordinated.find(e=>e.soul_id===soulId);
      if (coordinated.length!==5 || !incoming || row.event_id &&
          (Number(row.occurred_at_ms)>incoming.occurred_at_ms ||
          Number(row.occurred_at_ms)===incoming.occurred_at_ms && Number(row.observed_at_ms)>incoming.observed_at_ms)) return null;
      candidates.push({event:incoming,characterGuid:body});continue;
    }
    if (soulId===event.soul_id) {
      // Never replace a later persisted own read with an older incoming read.
      if (row.event_id && (Number(row.occurred_at_ms)>event.occurred_at_ms ||
          (Number(row.occurred_at_ms)===event.occurred_at_ms && Number(row.observed_at_ms)>event.observed_at_ms))) return null;
      candidates.push({event,characterGuid:body}); continue;
    }
    if (!row.event_id) return null;
    let payload:unknown;
    try { payload=typeof row.payload_json==="string" ? JSON.parse(row.payload_json) : row.payload_json; }
    catch { return null; }
    const parsed=SoulLifeEventSchema.safeParse({...event,event_id:String(row.event_id),soul_id:soulId,
      actor_soul_id:soulId,actor_generation:Number(row.actor_generation),
      occurred_at_ms:Number(row.occurred_at_ms),observed_at_ms:Number(row.observed_at_ms),payload,
      source:{kind:"native",identity:"worldserver.quest",boot_id:String(row.source_boot_id)}});
    if (!parsed.success) return null;
    candidates.push({event:parsed.data,characterGuid:body});
  }
  return buildDungeonEncounterOffer(event,candidates,cohort,nowMs);
}
