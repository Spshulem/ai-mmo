import { z } from "zod";
import { DungeonInstanceObservationSchema } from "./dungeon-observation.ts";
import { lifeDigest, SoulLifeEventSchema, validateDecisionForEvent,
  type SoulLifeDecision, type SoulLifeEvent } from "./continuous-life.ts";
import type { DungeonConsent } from "./dungeon-consent.ts";
import { fixedCohortSize } from "../jev.ts";
import { DEADMINES_LFG_DUNGEON_ID, DEADMINES_MAP_ID } from "./dungeon-ids.ts";

const id = z.number().int().safe().positive().max(0xffffffff);
const time = z.number().int().safe().nonnegative();
// Native ObjectGuid is uint64, not a JS/Lua numeric identifier. Preserve all
// bits in canonical hex; an entry ID alone cannot identify a spawned target.
export const DungeonEncounterObservationSchema = z.object({
  instance: DungeonInstanceObservationSchema,
  target: z.object({ guid: z.string().regex(/^[0-9a-f]{16}$/).refine(v => v !== "0000000000000000"),
    entry: id, phase_mask: id, distance_yards: z.number().finite().min(0).max(60),
    alive: z.literal(true), hostile: z.literal(true), attackable: z.literal(true),
    evidence_source: z.literal("native_dungeon_hostile_creature") }).strict(),
}).strict().refine(o => o.instance.alive && !o.instance.in_combat && o.instance.native_role !== "unknown" &&
  (o.instance.actor_phase_mask & o.target.phase_mask) !== 0);
export type DungeonEncounterObservation = z.infer<typeof DungeonEncounterObservationSchema>;

/** Own native actor binding, never peer consent or a reusable permit. */
export function bindDungeonEncounterObservation(raw:unknown,characterGuid:number,generation:number,nativeGeneration:number,instanceId:number) {
  const parsed=DungeonEncounterObservationSchema.safeParse(raw);
  const o=parsed.success ? parsed.data.instance : null;
  return parsed.success && o?.character_guid===characterGuid && o.actor_generation===generation &&
    o.native_generation===nativeGeneration && o.instance_id===instanceId ? parsed.data : null;
}

function sharedIdentity(o: DungeonEncounterObservation) {
  return { dungeon_id: o.instance.dungeon_id, map_id: o.instance.map_id, instance_id: o.instance.instance_id,
    group_guid: o.instance.group_guid, phase_mask: o.instance.actor_phase_mask,
    roster: o.instance.member_character_guids, target_guid: o.target.guid,
    target_entry: o.target.entry, target_phase_mask: o.target.phase_mask };
}
export function dungeonEncounterIdentity(o: DungeonEncounterObservation) {
  return { ...sharedIdentity(o), body: o.instance.character_guid, native_generation: o.instance.native_generation,
    actor_generation: o.instance.actor_generation, role: o.instance.native_role };
}
export const DungeonEncounterOfferSchema = z.object({
  encounter_id: z.string().uuid(), boot_id: z.string().uuid(), window_start_ms: time, expires_at_ms: time,
  members: z.array(z.object({ soul_id: id, observation: DungeonEncounterObservationSchema }).strict()).length(5),
  execution_available: z.literal(false), evidence_source: z.literal("persisted_native_encounter_roster"),
}).strict().refine(o => o.expires_at_ms === o.window_start_ms + 120_000 &&
  o.members.every((m, i, a) => i === 0 || m.soul_id > a[i - 1]!.soul_id) &&
  new Set(o.members.map(m => m.observation.instance.character_guid)).size === 5 &&
  o.members.every(m => lifeDigest(sharedIdentity(m.observation)) === lifeDigest(sharedIdentity(o.members[0]!.observation))) &&
  lifeDigest(o.members.map(m => m.observation.instance.character_guid).sort((a,b) => a-b)) ===
    lifeDigest(o.members[0]!.observation.instance.member_character_guids) &&
  o.members.filter(m => m.observation.instance.native_role === "tank").length === 1 &&
  o.members.filter(m => m.observation.instance.native_role === "healer").length === 1 &&
  o.members.filter(m => m.observation.instance.native_role === "damage").length === 3);
export type DungeonEncounterOffer = z.infer<typeof DungeonEncounterOfferSchema>;

function nativeSelf(event: SoulLifeEvent, boot: string) {
  return event.source.kind === "native" && event.source.identity === "worldserver.quest" &&
    event.source.boot_id === boot && event.kind === "quest.snapshot" && event.authority === "observed" &&
    event.audience === "self" && event.actor_soul_id === event.soul_id;
}
function cohortValid(cohort: ReadonlySet<number>) {
  return cohort.size === fixedCohortSize() && [...cohort].every(n => Number.isSafeInteger(n) && n > 0);
}

/** Build only from bounded persisted/current native self reads, never peer
 * claims. Offers are not consent, dispatch or native execution authority. */
export function buildDungeonEncounterOffer(event: SoulLifeEvent,
  candidates: readonly { event: SoulLifeEvent; characterGuid: number }[], cohort: ReadonlySet<number>, nowMs: number) {
  if (!cohortValid(cohort) || !cohort.has(event.soul_id) || !nativeSelf(event,event.source.boot_id) ||
      !z.string().uuid().safeParse(event.source.boot_id).success || !Number.isSafeInteger(nowMs) || nowMs < 0 ||
      event.occurred_at_ms>event.observed_at_ms || event.observed_at_ms>nowMs || nowMs-event.occurred_at_ms>5000 ||
      candidates.length !== 5) return null;
  const start = Math.floor(event.occurred_at_ms / 120_000) * 120_000;
  if (nowMs >= start + 110_000) return null;
  const members: DungeonEncounterOffer["members"] = [];
  for (const candidate of candidates) {
    const e = candidate.event, o = DungeonEncounterObservationSchema.safeParse(e.payload.dungeon_encounter_observation);
    if (!cohort.has(e.soul_id) || !nativeSelf(e,event.source.boot_id) || !o.success ||
        o.data.instance.character_guid !== candidate.characterGuid || o.data.instance.actor_generation !== e.actor_generation ||
        e.occurred_at_ms < start || e.occurred_at_ms > e.observed_at_ms || e.observed_at_ms > nowMs ||
        nowMs - e.occurred_at_ms > 5000) return null;
    members.push({soul_id:e.soul_id,observation:o.data});
  }
  members.sort((a,b) => a.soul_id-b.soul_id);
  const own = members.find(m => m.soul_id === event.soul_id);
  const observed = DungeonEncounterObservationSchema.safeParse(event.payload.dungeon_encounter_observation);
  if (!own || !observed.success || observed.data.instance.actor_generation !== event.actor_generation ||
      lifeDigest(own.observation) !== lifeDigest(observed.data)) return null;
  // Exclude distance/combat observations from stable identity. Five model
  // latencies cannot mint different consent runs for the same finite encounter.
  const digest = lifeDigest({boot:event.source.boot_id,start,members:members.map(m =>
    ({soul_id:m.soul_id,identity:dungeonEncounterIdentity(m.observation)}))});
  const encounter = `${digest.slice(0,8)}-${digest.slice(8,12)}-5${digest.slice(13,16)}-8${digest.slice(17,20)}-${digest.slice(20,32)}`;
  const parsed = DungeonEncounterOfferSchema.safeParse({ encounter_id:encounter, boot_id:event.source.boot_id,
    window_start_ms:start,expires_at_ms:start+120_000,members,execution_available:false,
    evidence_source:"persisted_native_encounter_roster" });
  return parsed.success ? parsed.data : null;
}
export function dungeonEncounterConstraints(offer: DungeonEncounterOffer) {
  const o = offer.members[0]!.observation;
  return [`dungeon_encounter:${offer.encounter_id}`,`native_target:${o.target.guid}`,
    `native_instance:${DEADMINES_MAP_ID}:${o.instance.instance_id}:${o.instance.group_guid}:${o.instance.actor_phase_mask}`];
}
export function validateDungeonEncounterScope(decision: SoulLifeDecision, event: SoulLifeEvent, nowMs = Date.now()) {
  const offer = DungeonEncounterOfferSchema.parse(event.payload.dungeon_encounter_offer);
  const own = offer.members.find(m => m.soul_id === event.soul_id), activity = decision.activity;
  const observation = DungeonEncounterObservationSchema.parse(event.payload.dungeon_encounter_observation);
  const peers = activity?.scope.participant_soul_ids.slice().sort((a,b)=>a-b);
  const expected = offer.members.filter(m=>m.soul_id!==event.soul_id).map(m=>m.soul_id);
  if (!own || !activity || activity.adapter !== "dungeon_encounter" || !nativeSelf(event,offer.boot_id) ||
      event.actor_generation !== observation.instance.actor_generation || !Number.isSafeInteger(nowMs) ||
      event.occurred_at_ms > event.observed_at_ms || event.observed_at_ms > nowMs ||
      event.occurred_at_ms < offer.window_start_ms || event.occurred_at_ms >= offer.expires_at_ms ||
      nowMs >= offer.expires_at_ms || lifeDigest(observation) !== lifeDigest(own.observation) ||
      activity.expires_after_ms > Math.min(120_000,offer.expires_at_ms-nowMs) ||
      activity.scope.target_ids.length !== 1 || activity.scope.target_ids[0] !== observation.target.entry ||
      peers?.length !== 4 || peers.some((id,i)=>id!==expected[i]) ||
      activity.scope.item_id !== null || activity.scope.quantity !== null || activity.scope.max_price_copper !== null ||
      lifeDigest(activity.scope.constraints) !== lifeDigest(dungeonEncounterConstraints(offer)))
    throw new Error("dungeon_encounter_requires_exact_native_offer");
  return offer;
}

/** Invoke inside the eventual all-life-row transaction, with persisted Luna
 * records and freshly verified native reads. This is NOT a reusable permit. */
export function validateDungeonEncounterConsentSet(input: {
  approvals: readonly DungeonConsent[]; fresh: readonly unknown[];
  cohort: ReadonlySet<number>; bootId: string; nowMs: number;
}) {
  const {approvals,cohort,bootId,nowMs} = input;
  const deny = (): never => { throw new Error("dungeon_encounter_consent_unavailable"); };
  if (!cohortValid(cohort) || !z.string().uuid().safeParse(bootId).success ||
      !Number.isSafeInteger(nowMs) || nowMs < 0 || approvals.length !== 5 || input.fresh.length !== 5) deny();
  for (const ids of [approvals.map(a=>a.soulId),approvals.map(a=>a.activityId),
    approvals.map(a=>a.decision.decision_id),approvals.map(a=>a.event.event_id)]) if(new Set<string|number>(ids).size!==5) deny();
  const fresh = input.fresh.map(raw=>SoulLifeEventSchema.parse(raw));
  const roster = approvals.map(a=>a.soulId).sort((a,b)=>a-b);
  const offers: DungeonEncounterOffer[] = [];
  let shared: string | undefined, encounter: string | undefined;
  for(let i=0;i<5;i++) {
    const a=approvals[i]!, e=a.event, current=fresh[i]!;
    if(!cohort.has(a.soulId) || a.model!=="gpt-5.6-luna" || a.state!=="approved" ||
        a.decision.disposition!=="commit" || a.soulId!==e.soul_id || a.soulId!==current.soul_id ||
        a.activityId!==a.decision.activity?.activity_id || !z.string().uuid().safeParse(a.activityId).success ||
        !Number.isSafeInteger(a.activityVersion) || a.activityVersion<1 || !nativeSelf(e,bootId) || !nativeSelf(current,bootId)) deny();
    const decision=validateDecisionForEvent(a.decision,e);
    const offer=validateDungeonEncounterScope(decision,e,a.committedAtMs);
    offers.push(offer);
    const origin=DungeonEncounterObservationSchema.parse(e.payload.dungeon_encounter_observation);
    const o=DungeonEncounterObservationSchema.parse(current.payload.dungeon_encounter_observation);
    if(!Number.isSafeInteger(a.committedAtMs) || !Number.isSafeInteger(a.expiresAtMs) ||
        a.committedAtMs>nowMs || a.expiresAtMs<=nowMs || a.expiresAtMs>offer.expires_at_ms ||
        a.expiresAtMs>a.committedAtMs+decision.activity!.expires_after_ms ||
        current.actor_generation!==o.instance.actor_generation || current.observed_at_ms>nowMs ||
        nowMs-current.occurred_at_ms>5000 || current.occurred_at_ms<e.occurred_at_ms ||
        lifeDigest(dungeonEncounterIdentity(origin))!==lifeDigest(dungeonEncounterIdentity(o)) ||
        lifeDigest(offer.members.map(m=>m.soul_id))!==lifeDigest(roster)) deny();
    const identity=lifeDigest(sharedIdentity(o));
    if((shared!==undefined && shared!==identity) || (encounter!==undefined && encounter!==offer.encounter_id)) deny();
    shared=identity; encounter=offer.encounter_id;
  }
  const bodies=fresh.map(e=>DungeonEncounterObservationSchema.parse(e.payload.dungeon_encounter_observation).instance.character_guid);
  if(new Set(bodies).size!==5) deny();
  // Every offer's peer identities must agree with the peers' independently
  // approved CURRENT own reads, not simply a matching run UUID/body roster.
  for(const offer of offers) for(const member of offer.members) {
    const current=fresh.find(e=>e.soul_id===member.soul_id);
    if(!current || lifeDigest(dungeonEncounterIdentity(member.observation))!==lifeDigest(dungeonEncounterIdentity(
      DungeonEncounterObservationSchema.parse(current.payload.dungeon_encounter_observation)))) deny();
  }
  return {lockOrder:roster,encounterId:encounter!,expiresAtMs:Math.min(...approvals.map(a=>a.expiresAtMs)),
    executionAvailable:false as const};
}
