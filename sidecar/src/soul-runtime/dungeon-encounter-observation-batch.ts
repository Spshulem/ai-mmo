import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { SoulLifeEventSchema, lifeDigest, type SoulLifeEvent } from "./continuous-life.ts";
import { ContinuousLifeStore, LifeClaimError } from "./continuous-life-store.ts";
import { RecoveryObservationSchema } from "./recovery.ts";
import { bindDungeonEncounterObservation, buildDungeonEncounterOffer, DungeonEncounterObservationSchema } from "./dungeon-encounter-consent.ts";
import { fixedCohortSize } from "../jev.ts";
import { DEADMINES_LFG_DUNGEON_ID, DEADMINES_MAP_ID } from "./dungeon-ids.ts";

export const DungeonEncounterObservationBatchSchema=z.object({boot_id:z.string().uuid(),
  events:z.array(SoulLifeEventSchema).length(5).refine(events=>new Set(events.map(e=>e.event_id)).size===5 &&
    new Set(events.map(e=>e.soul_id)).size===5)}).strict();

/** Actual self observations only. No supplied offer, capability, consent or lease. */
export function validateDungeonEncounterObservationBatch(raw:unknown,cohort:ReadonlySet<number>,enabled:boolean,nowMs=Date.now()) {
  const input=DungeonEncounterObservationBatchSchema.parse(raw);
  const deny=():never=>{throw new LifeClaimError("execution_unavailable")};
  if(!enabled || cohort.size!==fixedCohortSize() || [...cohort].some(id=>!Number.isSafeInteger(id)||id<=0))deny();
  const events=input.events.slice().sort((a,b)=>a.soul_id-b.soul_id);
  const candidates=events.map(event=>{
    const r=RecoveryObservationSchema.safeParse(event.payload.recovery);
    if(!cohort.has(event.soul_id)||event.source.boot_id!==input.boot_id||
      event.dedupe_key!==`encounter-observation:${event.event_id}`||
      Object.keys(event.payload).some(k=>k!=="recovery"&&k!=="dungeon_encounter_observation")||
      !r.success||r.data.generation!==event.actor_generation||!r.data.in_dungeon||!r.data.grouped||r.data.map_id!==DEADMINES_MAP_ID)deny();
    const own=event.payload.dungeon_encounter_observation as {instance?:{character_guid?:number}}|undefined;
    const body=own?.instance?.character_guid;
    const bound=r.success && typeof body==="number" ? bindDungeonEncounterObservation(own,body,
      event.actor_generation??-1,r.data.native_generation,r.data.instance_id) : null;
    if(!bound)deny();
    return {event,characterGuid:body!};
  });
  const offer=buildDungeonEncounterOffer(events[0]!,candidates,cohort,nowMs);
  if(!offer || events.some(e=>!buildDungeonEncounterOffer(e,candidates,cohort,nowMs)))deny();
  return {input,events,offer:offer!};
}

/** One transaction delivers all five own observations through the normal
 * inbox. All canonical owner locks precede hydration or ingest. */
export async function ingestDungeonEncounterObservationBatch(db:Pool,raw:unknown,cohort:ReadonlySet<number>,enabled:boolean,
  hydrate:(db:Pick<Pool,"execute"|"query">,event:SoulLifeEvent,events:readonly SoulLifeEvent[])=>Promise<SoulLifeEvent>,
  nowMs=Date.now()) {
  const started=Date.now();
  const {input,events,offer}=validateDungeonEncounterObservationBatch(raw,cohort,enabled,nowMs);
  const deny=():never=>{throw new LifeClaimError("execution_identity_stale")};
  const c:PoolConnection=await db.getConnection();
  try {
    await c.beginTransaction();
    const [runtime]=await c.execute<RowDataPacket[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE");
    if(runtime[0]?.boot_id!==input.boot_id)deny();
    for(const e of events) {
      await c.execute("INSERT IGNORE INTO soul_life_state(soul_id) VALUES(?)",[e.soul_id]);
      await c.execute("SELECT active_activity_id FROM soul_life_state WHERE soul_id=? FOR UPDATE",[e.soul_id]);
    }
    for(const e of events) {
      const [latest]=await c.execute<RowDataPacket[]>(`SELECT actor_generation,occurred_at_ms,observed_at_ms,payload_json
        FROM soul_life_event WHERE source_kind='native' AND source_identity='worldserver.quest' AND source_boot_id=?
        AND actor_soul_id=? AND event_kind='quest.snapshot' AND audience='self' AND authority='observed'
        ORDER BY occurred_at_ms DESC,observed_at_ms DESC,event_id DESC LIMIT 1 FOR UPDATE`,[input.boot_id,e.soul_id]);
      const prior=latest[0];
      if(prior) {
        const payload=typeof prior.payload_json==="string"?JSON.parse(prior.payload_json):prior.payload_json;
        const previous=RecoveryObservationSchema.safeParse(payload?.recovery);
        const previousEncounter=DungeonEncounterObservationSchema.safeParse(payload?.dungeon_encounter_observation);
        const current=RecoveryObservationSchema.parse(e.payload.recovery);
        if(Number(prior.actor_generation)>e.actor_generation! || Number(prior.occurred_at_ms)>e.occurred_at_ms ||
          Number(prior.occurred_at_ms)===e.occurred_at_ms && Number(prior.observed_at_ms)>e.observed_at_ms ||
          previous.success && previous.data.native_generation>current.native_generation ||
          previousEncounter.success && previousEncounter.data.instance.native_generation>current.native_generation)deny();
      }
    }
    const hydrated=[];
    for(const e of events) {
      const event=await hydrate(c,e,events);
      if(lifeDigest(event.payload.dungeon_encounter_offer)!==lifeDigest(offer))deny();
      hydrated.push(event);
    }
    const store=new ContinuousLifeStore(db),results=[];
    for(const event of hydrated)results.push(await store.ingest(event,c));
    // Hydration/lock contention cannot turn an aged read into a fresh offer.
    validateDungeonEncounterObservationBatch(raw,cohort,enabled,nowMs+Date.now()-started);
    await c.commit();
    return {boot_id:input.boot_id,encounter_id:offer.encounter_id,observations:results,
      execution_available:false as const,evidence_source:"persisted_native_encounter_observations"};
  } catch(error) {await c.rollback();throw error} finally {c.release()}
}
