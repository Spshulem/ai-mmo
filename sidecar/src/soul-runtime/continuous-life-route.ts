import { Hono } from "hono";
import {NativeTimeSchema,NativeTimeConflict,ingestNativeTime} from './native-time.ts';
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { Pool } from "mysql2/promise";
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "../db.ts";
import { completeStructured } from "../llm.ts";
import { env } from "../env.ts";
import {
  CONTINUOUS_LIFE_PROMPT,
  SoulLifeDecisionSchema,
  SoulLifeEventSchema,
  offeredLifeAdapters,
} from "./continuous-life.ts";
import { ContinuousLifeStore, LifeClaimError, LifeEventConflictError } from "./continuous-life-store.ts";
import { judge, lifeJudgment, recordJudgment } from "./judgment.ts";
import { jevConfig, fixedCohortSize } from "../jev.ts";
import { ModelBudgetExceededError } from "../model-budget.ts";
import { nearbyQuestHints, nearbyKillRouteHints, killRouteHint, pendingKillEntries } from "./quest-opportunities.ts";
import { deferUnavailableQuestRoutes } from "./quest-route-retry.ts";
import { RecoveryObservationSchema, recoveryOpportunity } from "./recovery.ts";
import { GatheringObservationSchema, gatheringExecutionBodies } from "./gathering.ts";
import { PartyDepartureObservationSchema, partyDepartureOpportunity } from "./party-departure.ts";
import { claimPartyDeparture, authorizePartyDepartureDispatch, PartyDepartureClaimError } from "./party-departure-store.ts";
import { DuelPeerObservationSchema, duelOpportunity } from "./continuous-duel.ts";
import { bindDungeonObservation,bindDungeonInstanceObservation } from "./dungeon-observation.ts";
import { bindDungeonEncounterObservation, DungeonEncounterOfferSchema, dungeonEncounterConstraints } from "./dungeon-encounter-consent.ts";
import { hydrateDungeonEncounterOffer } from "./dungeon-encounter-offer.ts";
import { hydrateDungeonPreparationOffer, dungeonPreparationOfferingEnabled, DungeonPreparationOfferSchema } from "./dungeon-offer.ts";
import { hydrateDungeonLootOffer } from "./dungeon-loot-offer.ts";
import { DungeonLootOfferSchema, dungeonLootConstraints } from "./dungeon-loot-consent.ts";
import {DungeonLootClaimSchema,DungeonLootCurrentSchema,DungeonLootNativeCurrentSchema,consumeDungeonLootOwner,currentDungeonLootNative,
  claimDungeonLoot,authorizeDungeonLootDispatch,listDungeonLootCandidates,DungeonLootClaimError} from "./dungeon-loot-store.ts";
import {encodeDungeonLoot} from "./dungeon-loot-transport.ts";
import { claimDuelPair, authorizeDuelPairDispatch, listDuelPairs, DuelClaimError } from "./continuous-duel-store.ts";
import { claimDungeonRun, claimDungeonRunFromNative, listDungeonPreparations, commitDungeonDispatch, currentDungeonPreparation, DungeonClaimError } from "./dungeon-consent-store.ts";
import { encodeDungeonPreparation } from "./dungeon-native-transport.ts";
import { DungeonEncounterClaimSchema, DungeonEncounterClaimError, claimDungeonEncounter, commitDungeonEncounterDispatch,
  DungeonEncounterNativeDispatchSchema,dispatchDungeonEncounterFromNative,listDungeonEncounterCandidates } from "./dungeon-encounter-store.ts";
import { DungeonEncounterConsumeSchema, DungeonEncounterCurrentSchema, consumeDungeonEncounterOwner, currentDungeonEncounter, listPendingDungeonEncounterDispatches,
  DungeonEncounterMeleeActionSchema,authorizeDungeonEncounterMeleeAction,
  DungeonEncounterApproachActionSchema,authorizeDungeonEncounterApproachAction,
  DungeonEncounterCastActionSchema,authorizeDungeonEncounterCastAction } from "./dungeon-encounter-current.ts";
import { encodeDungeonEncounter } from "./dungeon-encounter-transport.ts";
import { DungeonEncounterObservationBatchSchema, ingestDungeonEncounterObservationBatch } from "./dungeon-encounter-observation-batch.ts";

export function gatheringObservationCohort(config: { mode: string; cohort: number[] }): Set<number> {
  return config.mode === "hybrid" && config.cohort.length === fixedCohortSize() && new Set(config.cohort).size === fixedCohortSize()
    ? new Set(config.cohort) : new Set<number>();
}

export function lifeRetryDelayMs(error: unknown, normalDelayMs: number, nowMs = Date.now()): number {
  if (!(error instanceof ModelBudgetExceededError)) return normalDelayMs;
  const dayMs = 24 * 60 * 60 * 1000;
  return dayMs - (nowMs % dayMs) + 1000;
}

const appraiseSchema = z.object({
  worker_id: z.string().min(1).max(96).regex(/^[a-zA-Z0-9_.:-]+$/),
  soul_id: z.number().int().positive().optional(),
}).strict();

const questExecutionClaimSchema = z.object({
  soul_id: z.number().int().positive(),
  boot_id: z.string().uuid(),
  character_guid: z.number().int().positive(),
  actor_generation: z.number().int().nonnegative(),
  recovery: RecoveryObservationSchema.optional(),
  recovery_adapter: z.enum(["return_home", "leave_instance"]).optional(),
  gathering: GatheringObservationSchema.optional(),
}).strict();
const questExecutionCandidatesSchema = z.object({ boot_id: z.string().uuid() }).strict();
const partyClaimSchema = z.object({ soul_id:z.number().int().positive(),boot_id:z.string().uuid(),
  character_guid:z.number().int().positive(),actor_generation:z.number().int().nonnegative(),
  party_departure:PartyDepartureObservationSchema }).strict();
const duelClaimSchema=z.object({boot_id:z.string().uuid(),observations:z.tuple([DuelPeerObservationSchema,DuelPeerObservationSchema])}).strict();
const dungeonClaimSchema=z.object({boot_id:z.string().uuid(),fresh_event_ids:z.array(z.string().uuid()).length(5)
  .refine(ids=>new Set(ids).size===5)}).strict();
const dungeonDispatchSchema=dungeonClaimSchema.extend({run_constraint:z.string().regex(
  /^dungeon_run:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)}).strict();
const dungeonNativeClaimSchema=z.object({boot_id:z.string().uuid(),run_constraint:dungeonDispatchSchema.shape.run_constraint,
  events:z.array(SoulLifeEventSchema).length(5).refine(events=>new Set(events.map(e=>e.event_id)).size===5)}).strict();
const dungeonCurrentSchema=z.object({boot_id:z.string().uuid(),run_id:z.string().uuid(),dispatch_id:z.string().uuid(),
  lease_ids:z.array(z.string().uuid()).length(5).refine(ids=>new Set(ids).size===5)}).strict();
const encounterDispatchSchema=DungeonEncounterClaimSchema.extend({encounter_id:z.string().uuid()}).strict();

type Infer = typeof completeStructured;

export interface ContinuousLifeWorker {
  stop(): void;
}

/**
 * Bind quest capability to the current native boot and durable soul-to-body
 * mapping at ingestion time. Population admission intentionally does not keep
 * a session-registry row for every questing body, so actor generation is
 * revalidated later when an execution lease is acquired. The Lua event is not
 * allowed to mint executor targets or capabilities itself.
 */
export async function hydrateNativeQuestTargets(db: Pick<Pool,"execute"|"query">, event: z.infer<typeof SoulLifeEventSchema>,
  coordinated?: readonly z.infer<typeof SoulLifeEventSchema>[]) {
  if (event.source.kind !== "native" || event.source.identity !== "worldserver.quest" ||
      !["quest.accepted", "quest.completed", "quest.snapshot", "quest.execution.failed", "recovery.completed", "recovery.failed", "gathering.completed", "gathering.failed"].includes(event.kind) ||
      event.actor_soul_id !== event.soul_id || event.actor_generation === null) {
    return event;
  }
  // Character facts must not disappear when the quest log is empty. These are
  // persisted observations, not a live readiness check or execution authority.
  const [bodies] = await db.execute<RowDataPacket[]>(`SELECT p.soul_id,p.character_guid,
      c.level character_level,c.class character_class,c.race character_race,
      c.map character_map,c.zone character_zone,c.position_x,c.position_y,c.position_z
    FROM soul_playerbot p
    JOIN soul_native_runtime r ON r.singleton=1 AND r.boot_id=?
    JOIN acore_characters.characters c ON c.guid=p.character_guid AND c.online=1
    WHERE p.soul_id=? LIMIT 1`, [event.source.boot_id, event.soul_id]);
  const body = bodies[0];
  const character = z.object({ character_level: z.coerce.number().int().min(1).max(80),
    character_class: z.coerce.number().int().min(1).max(255),
    character_race: z.coerce.number().int().min(1).max(255) }).safeParse(body);
  const location = z.object({ character_map: z.number().int().nonnegative(),
    character_zone: z.number().int().nonnegative() }).safeParse(body);
  const [held] = await db.execute<RowDataPacket[]>(`SELECT q.*,t.LogTitle title,t.LogDescription objectives,
      t.QuestLevel quest_level,
      (SELECT MIN(SQRT(POW(pnt.X-c.position_x,2)+POW(pnt.Y-c.position_y,2)))
       FROM acore_world.quest_poi poi JOIN acore_world.quest_poi_points pnt
         ON pnt.QuestID=poi.QuestID AND pnt.Idx1=poi.id
       WHERE poi.QuestID=q.quest AND poi.ObjectiveIndex=-1 AND poi.MapID=c.map) reward_distance,
      (SELECT COUNT(1) FROM acore_world.quest_poi poi
       JOIN acore_world.quest_poi_points pnt ON pnt.QuestID=poi.QuestID AND pnt.Idx1=poi.id
       WHERE poi.QuestID=q.quest AND poi.ObjectiveIndex>=0 AND poi.MapID=c.map
         AND SQRT(POW(pnt.X-c.position_x,2)+POW(pnt.Y-c.position_y,2))<=1500) objective_poi_count,
      t.RequiredNpcOrGoCount1,t.RequiredNpcOrGoCount2,t.RequiredNpcOrGoCount3,t.RequiredNpcOrGoCount4,
      t.RequiredNpcOrGo1,t.RequiredNpcOrGo2,t.RequiredNpcOrGo3,t.RequiredNpcOrGo4,
      t.RequiredItemCount1,t.RequiredItemCount2,t.RequiredItemCount3,t.RequiredItemCount4,t.RequiredItemCount5,t.RequiredItemCount6
    FROM soul_playerbot p
    JOIN soul_native_runtime r ON r.singleton=1 AND r.boot_id=?
    JOIN acore_characters.character_queststatus q ON q.guid=p.character_guid AND q.status IN (1,3)
    JOIN acore_characters.characters c ON c.guid=q.guid AND c.online=1
    JOIN acore_world.quest_template t ON t.ID=q.quest
    WHERE p.soul_id=?
    ORDER BY q.quest LIMIT 20`, [event.source.boot_id, event.soul_id]);
  const nativeOffers = event.kind === "quest.snapshot" && Array.isArray(event.payload.acquire_quest_ids)
    ? [...new Set(event.payload.acquire_quest_ids.filter((id): id is number => Number.isSafeInteger(id) && Number(id) > 0))].slice(0, 20) : [];
  let offered: RowDataPacket[] = [];
  if (nativeOffers.length) {
    // Only the authenticated native producer can report this observation.
    // Revalidate the current mapping and persisted starter proximity too.
    if (bodies[0]) {
      const [hint] = await nearbyQuestHints(db, [{ soul_id: event.soul_id, character_guid: Number(bodies[0].character_guid) }]);
      const ids = nativeOffers.filter(id => hint.quest_hints.includes(id));
      if (ids.length) [offered] = await db.execute<RowDataPacket[]>(`SELECT ID quest,0 status,
        LogTitle title,LogDescription objectives,QuestLevel quest_level FROM acore_world.quest_template
        WHERE ID IN (${ids.map(() => "?").join(",")}) ORDER BY ID LIMIT 20`, ids);
    }
  }
  const recovery = recoveryOpportunity(event);
  const exit = recoveryOpportunity(event, "leave_instance");
  const observedBody = RecoveryObservationSchema.safeParse(event.payload.recovery);
  // Quest execution currently requires a solo outdoor actor. Do not advertise
  // unexecutable quests as alternatives to a real instance recovery capability.
  const rows = observedBody.success && (observedBody.data.in_dungeon || observedBody.data.grouped)
    ? [] : [...offered, ...held].slice(0, 20);
  const killHints = body && rows.length ? await nearbyKillRouteHints(db, Number(body.character_guid), rows) : new Map<number, number>();
  const eligible = [...new Set(rows.filter((row) => {
    const status = Number(row.status);
    if (status === 0) return true;
    if (status === 1) return row.reward_distance === undefined || (row.reward_distance != null && Number(row.reward_distance) <= 1500);
    if (status === 3) {
      if (pendingKillEntries(row).length > 0) return killRouteHint(row, killHints)?.nearest_known_spawn_yards != null;
      return row.objective_poi_count === undefined || Number(row.objective_poi_count) > 0;
    }
    return true;
  }).map((row) => Number(row.quest))
    .filter((quest) => Number.isInteger(quest) && quest > 0))];
  const gatheringObserved = gatheringObservationCohort(jevConfig()).has(event.soul_id) && event.kind === "quest.snapshot" && !!body;
  const gatheringEnabled = process.env.AI_MMO_SOUL_GATHERING_ENABLED === "1" && !!body &&
    gatheringExecutionBodies().has(Number(body.character_guid));
  const gathering = gatheringObserved && Array.isArray(event.payload.gathering_observations)
    ? event.payload.gathering_observations.slice(0, 4).flatMap(raw => {
      const parsed = GatheringObservationSchema.safeParse(raw);
      return parsed.success ? [{ ...parsed.data, execution_available: gatheringEnabled && parsed.data.execution_available }] : [];
    }) : [];
  const party = process.env.AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED === "1" && gatheringObservationCohort(jevConfig()).has(event.soul_id)
    ? partyDepartureOpportunity(event) : null;
  const departure = party && body && party.character_guid === Number(body.character_guid) ? party : null;
  const dungeonConfig=jevConfig(),duelCohort=gatheringObservationCohort(dungeonConfig);
  const boundDungeonObs = duelCohort.has(event.soul_id) && event.kind === "quest.snapshot" && body
    ? bindDungeonObservation(event.payload.dungeon_observation, Number(body.character_guid), event.actor_generation ?? -1) : null;
  const dungeonOffering = dungeonPreparationOfferingEnabled(dungeonConfig);
  const lfgReady = dungeonOffering && !!boundDungeonObs && boundDungeonObs.level_in_catalog_range &&
    !boundDungeonObs.native_lock_present && boundDungeonObs.idle_for_lfg &&
    boundDungeonObs.talent_points > 0 && boundDungeonObs.native_role !== "unknown";
  const dungeonOffer = body ? await hydrateDungeonPreparationOffer(db,event,Number(body.character_guid),duelCohort,
    dungeonOffering) : null;
  const encounterObservation = duelCohort.has(event.soul_id) && event.kind==="quest.snapshot" && body &&
    observedBody.success && observedBody.data.in_dungeon && observedBody.data.grouped && observedBody.data.map_id===36
    ? bindDungeonEncounterObservation(event.payload.dungeon_encounter_observation,Number(body.character_guid),
      event.actor_generation??-1,observedBody.data.native_generation,observedBody.data.instance_id) : null;
  const encounterOffer = body && encounterObservation ? await hydrateDungeonEncounterOffer(db,
    {...event,payload:{...event.payload,dungeon_encounter_observation:encounterObservation}},
    Number(body.character_guid),duelCohort,process.env.AI_MMO_SOUL_DUNGEON_ENABLED === "1",Date.now(),coordinated) : null;
  const loot=body?await hydrateDungeonLootOffer(db,event,Number(body.character_guid),duelCohort,
    process.env.AI_MMO_SOUL_DUNGEON_ENABLED === "1"):null;
  const duels=[];
  if (process.env.AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED==='1' && duelCohort.has(event.soul_id) && body &&
      Array.isArray(event.payload.duel_observations)) {
    for (const raw of event.payload.duel_observations.slice(0,4)) {
      const parsed=DuelPeerObservationSchema.safeParse(raw);
      const peer=parsed.success ? duelOpportunity(event,parsed.data.peer_character_guid) : null;
      if (!peer || !duelCohort.has(peer.peer_soul_id) || peer.character_guid!==Number(body.character_guid)) continue;
      const [mapped]=await db.execute<RowDataPacket[]>(`SELECT p.character_guid FROM soul_playerbot p
        JOIN acore_characters.characters c ON c.guid=p.character_guid AND c.online=1
        WHERE p.soul_id=? AND p.character_guid=? LIMIT 1`,[peer.peer_soul_id,peer.peer_character_guid]);
      if (mapped[0]) duels.push(peer);
    }
  }
  const position = z.object({ position_x: z.number().finite(), position_y: z.number().finite(),
    position_z: z.number().finite() }).safeParse(body);
  const dungeonInstanceObs = duelCohort.has(event.soul_id) &&
    event.kind==="quest.snapshot" && body && observedBody.success && observedBody.data.in_dungeon &&
    observedBody.data.map_id===36 && observedBody.data.instance_id>0 && observedBody.data.grouped
    ? bindDungeonInstanceObservation(event.payload.dungeon_instance_observation,Number(body.character_guid),
        event.actor_generation??-1,observedBody.data.native_generation,observedBody.data.instance_id) : null;
  const activeDungeonRun = Boolean(dungeonInstanceObs?.run_progress &&
    dungeonInstanceObs.run_progress.completed_mask !== dungeonInstanceObs.run_progress.required_mask);
  const hydrated = SoulLifeEventSchema.parse({
    ...event,
    payload: {
      ...event.payload,
      eligible_target_ids: eligible,
      character_state: character.success ? { level: character.data.character_level,
        class_id: character.data.character_class, race_id: character.data.character_race,
        source: "persisted_character_record" } : null,
      character_location: location.success
        ? { map: location.data.character_map, zone: location.data.character_zone,
          ...(position.success ? { x: position.data.position_x, y: position.data.position_y, z: position.data.position_z } : {}),
          source: "persisted_character_position" } : null,
      quest_execution_constraints: { lease_window_ms: 300_000, reward_route_same_map_only: true,
        native_path_required: true, recovery_teleport_allowed: false,
        distance_is_lower_bound_not_path_length: true },
      gathering_observations: gathering,
      dungeon_observation: boundDungeonObs,
      dungeon_instance_observation: dungeonInstanceObs,
      party_departure: departure,
      dungeon_preparation_offer: dungeonOffer,
      dungeon_encounter_offer: encounterOffer,
      dungeon_encounter_observation: encounterObservation,
      dungeon_loot_origin: loot?.origin??null,
      dungeon_loot_offer: loot?.offer??null,
      duel_observations:duels,
      eligible_quests: rows.map(row => ({ id: Number(row.quest), title: String(row.title ?? "").slice(0, 200),
        objectives: String(row.objectives ?? "").slice(0, 800),
        quest_level: Number(row.quest_level ?? 0),
        minimum_reward_poi_distance_yards: row.reward_distance == null ? null : Math.round(Number(row.reward_distance)),
        objective_route_hint: killRouteHint(row, killHints),
        stage: Number(row.status) === 0 ? "available_to_accept" : Number(row.status) === 1 ? "ready_for_turn_in" : "objectives_incomplete",
        progress_source: Number(row.status) === 0 ? "native_eligibility_observation" : "persisted_quest_log",
        progress: [
          ...Array.from({ length: 4 }, (_, i) => ({ kind: "creature_or_object", slot: i + 1,
            current: Number(row[`mobcount${i + 1}`] ?? 0), required: Number(row[`RequiredNpcOrGoCount${i + 1}`] ?? 0) })),
          ...Array.from({ length: 6 }, (_, i) => ({ kind: "item", slot: i + 1,
            current: Number(row[`itemcount${i + 1}`] ?? 0), required: Number(row[`RequiredItemCount${i + 1}`] ?? 0) })),
        ].filter(counter => counter.required > 0),
      })),
      available_adapters: [...(recovery ? ["return_home"] : []), ...(exit ? ["leave_instance"] : []),
        ...(eligible.length > 0 && !lfgReady && !dungeonOffer && !encounterOffer && !loot ? ["quest"] : []),
        ...(gathering.some(node => node.execution_available) && !dungeonOffer ? ["gather"] : []),
        ...(departure && !activeDungeonRun && !encounterOffer && !loot ? ["leave_party"] : []),...(duels.length && !dungeonOffer ? ["duel"] : []),
        ...(dungeonOffer ? ["dungeon"] : []),
        ...(encounterOffer ? ["dungeon_encounter"] : []),...(loot?["dungeon_loot"]:[])],
    },
  });
  return body ? deferUnavailableQuestRoutes(db, hydrated, Number(body.character_guid)) : hydrated;
}

export async function appraiseNextLifeEvent(store: ContinuousLifeStore, infer: Infer, workerId: string, soulId?: number,
  judgment = judge, record = recordJudgment, reviewSoulIds?: readonly number[]) {
  const claim = await store.claim(workerId, soulId, reviewSoulIds);
  if (!claim) return null;
  const generatedDecisionId = crypto.randomUUID();
  const generatedActivityId = crypto.randomUUID();
  const candidate = lifeJudgment(claim, generatedDecisionId, generatedActivityId);
  let evaluated: Awaited<ReturnType<typeof judge<z.infer<typeof SoulLifeDecisionSchema>>>> = null;
  let failureStage: import("./recovery-evidence.ts").AppraisalFailureStage = "typed_judgment";
  try {
    evaluated = candidate ? await judgment(candidate) : null;
    const reasoningStart = performance.now();
    failureStage = "luna_inference";
    const result = evaluated?.value ? { parsed: evaluated.value,
      tokensIn: evaluated.observation.tokens_in, tokensOut: evaluated.observation.tokens_out } : await infer({
      model: env.MODEL_CHATTER,
      system: CONTINUOUS_LIFE_PROMPT,
      user: JSON.stringify({
        decision_id_to_echo: generatedDecisionId,
        new_activity_id_to_echo: generatedActivityId,
        event: claim.event,
        awareness: claim.awareness,
        offered_adapters: offeredLifeAdapters(claim.event),
        instruction: [
          "Return one decision. Echo the supplied decision ID.",
          "For a new activity echo the supplied activity ID; for continue use the current activity ID or null activity.",
          claim.awareness.self_assessment_required === true
            ? "No motivation revision exists yet. motivation.change MUST be revise, with a complete evidence-cited self-assessment."
            : "Retain or revise motivation according to the cited evidence.",
        ].join(" "),
      }),
      schema: SoulLifeDecisionSchema,
      schemaName: "continuous_soul_life_decision",
      maxTokens: 1_600,
      signal: AbortSignal.timeout(35_000),
    });
    const reasoningLatency = evaluated?.value ? 0 : Math.round(performance.now() - reasoningStart);
    failureStage = "validation";
    const parsed = SoulLifeDecisionSchema.parse(result.parsed);
    const offerExpiryMs = parsed.disposition === "commit" && parsed.activity
      ? Number((parsed.activity.adapter === "dungeon" ? claim.event.payload.dungeon_preparation_offer
        : parsed.activity.adapter === "dungeon_encounter" ? claim.event.payload.dungeon_encounter_offer
        : parsed.activity.adapter === "dungeon_loot" ? claim.event.payload.dungeon_loot_offer : null as any)?.expires_at_ms)
      : NaN;
    const offerStillFresh = !Number.isSafeInteger(offerExpiryMs) || offerExpiryMs > Date.now() + 2_500;
    const clampedExpiresAfterMs = parsed.activity && Number.isSafeInteger(offerExpiryMs)
      ? Math.min(parsed.activity.expires_after_ms, Math.max(1_000, offerExpiryMs - Date.now() - 1_500))
      : parsed.activity?.expires_after_ms;
    const fastDungeonReview = Boolean(claim.event.payload.dungeon_observation || claim.event.payload.dungeon_instance_observation ||
      claim.event.payload.dungeon_preparation_offer || claim.event.payload.dungeon_encounter_offer || claim.event.payload.dungeon_loot_offer);
    const continuingAcceptedQuest = parsed.disposition === "continue" && parsed.activity?.adapter === "quest" &&
      claim.event.kind === "quest.accepted" && claim.event.source.kind === "native" && claim.event.authority === "observed" &&
      Number.isInteger(claim.event.payload.quest_id) && Number(claim.event.payload.quest_id) > 0 &&
      claim.event.payload.activity_id === String((claim.awareness.current_activity as { activity_id?: unknown } | null)?.activity_id ?? parsed.activity.activity_id);
    const offeredAdapters = offeredLifeAdapters(claim.event);
    const adapterOffered = Boolean(parsed.activity && (continuingAcceptedQuest || offeredAdapters.includes(parsed.activity.adapter)));
    const keepActivity = Boolean(parsed.activity && adapterOffered && offerStillFresh && (parsed.disposition === "commit" || continuingAcceptedQuest));
    const normalizedDisposition = parsed.disposition === "commit" && !keepActivity ? "wait" : parsed.disposition;
    const prepOffer = keepActivity && parsed.activity?.adapter === "dungeon"
      ? DungeonPreparationOfferSchema.safeParse(claim.event.payload.dungeon_preparation_offer) : null;
    const encounterOffer = keepActivity && parsed.activity?.adapter === "dungeon_encounter"
      ? DungeonEncounterOfferSchema.safeParse(claim.event.payload.dungeon_encounter_offer) : null;
    const lootOffer = keepActivity && parsed.activity?.adapter === "dungeon_loot"
      ? DungeonLootOfferSchema.safeParse(claim.event.payload.dungeon_loot_offer) : null;
    const normalizedScope = keepActivity && parsed.activity ? (
      prepOffer?.success ? {
        ...parsed.activity.scope,
        target_ids: [prepOffer.data.dungeon_id],
        participant_soul_ids: prepOffer.data.members.filter(m => m.soul_id !== claim.event.soul_id).map(m => m.soul_id),
        item_id: null,
        quantity: null,
        max_price_copper: null,
        constraints: [`dungeon_run:${prepOffer.data.run_id}`],
      } : encounterOffer?.success ? {
        ...parsed.activity.scope,
        target_ids: [encounterOffer.data.members[0]!.observation.target.entry],
        participant_soul_ids: encounterOffer.data.members.filter(m => m.soul_id !== claim.event.soul_id).map(m => m.soul_id),
        item_id: null,
        quantity: null,
        max_price_copper: null,
        constraints: dungeonEncounterConstraints(encounterOffer.data),
      } : lootOffer?.success ? {
        ...parsed.activity.scope,
        target_ids: [lootOffer.data.target_entry],
        participant_soul_ids: [],
        item_id: lootOffer.data.item_id,
        quantity: lootOffer.data.quantity,
        max_price_copper: null,
        constraints: dungeonLootConstraints(lootOffer.data),
      } : parsed.activity.scope
    ) : null;
    const decision = {
      ...parsed,
      disposition: normalizedDisposition,
      decision_id: generatedDecisionId,
      attention: fastDungeonReview
        ? { ...parsed.attention, review_after_ms: Math.min(parsed.attention.review_after_ms, 60_000) }
        : parsed.attention,
      activity: keepActivity && parsed.activity && normalizedScope ? {
        ...parsed.activity,
        scope: normalizedScope,
        expires_after_ms: clampedExpiresAfterMs!,
        review_after_ms: Math.min(parsed.activity.review_after_ms, clampedExpiresAfterMs!, fastDungeonReview ? 60_000 : parsed.activity.review_after_ms),
        activity_id: parsed.disposition === "continue"
          ? String((claim.awareness.current_activity as { activity_id?: unknown } | null)?.activity_id ?? generatedActivityId)
          : generatedActivityId,
      } : null,
    };
    failureStage = "commit";
    const committed = await store.commit(claim, decision, {
      model: evaluated?.value ? evaluated.observation.model : env.MODEL_CHATTER,
      tokens_in: result.tokensIn,
      tokens_out: result.tokensOut,
    });
    failureStage = "telemetry";
    if (candidate && evaluated) await record(pool(), candidate, evaluated.observation, decision, committed.committed, reasoningLatency);
    return committed;
  } catch (error) {
    if (candidate && evaluated) await record(pool(), candidate, evaluated.observation, null, false, 0);
    if (error instanceof ModelBudgetExceededError) {
      await store.deferForBudget(claim.inbox_id, claim.claim_token);
    } else {
      await store.degrade(claim.inbox_id, claim.claim_token,
        error instanceof Error ? error.message : "appraisal_failed", 60_000, failureStage);
    }
    throw error;
  }
}

/**
 * Drain the durable inbox without making the worldserver wait for model
 * latency. The claim lease prevents another sidecar process from appraising
 * the same delivery; failures are put back behind the store's bounded retry.
 */
export function startContinuousLifeWorker(
  getDb: () => Pool = pool,
  infer: Infer = completeStructured,
  options: { idleMs?: number; workerId?: string; cohortLanes?: number } = {},
): ContinuousLifeWorker | null {
  if (process.env.CONTINUOUS_LIFE_WORKER_ENABLED === "0") return null;
  const idleMs = Math.max(250, options.idleMs ?? 1_000);
  const workerId = options.workerId ?? `life:${process.pid}`;
  let stopped = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const cohort = [...gatheringObservationCohort(jevConfig())];
  const cohortLanes = Number.isSafeInteger(options.cohortLanes ?? 4)
    ? Math.max(0, Math.min(4, options.cohortLanes ?? 4)) : 0;
  const store = new ContinuousLifeStore(getDb());
  const startLane = (id: string, reviewSoulIds?: readonly number[]) => {
    let consecutiveFailures = 0;
    const schedule = (delayMs: number) => {
      if (stopped) return;
      const timer = setTimeout(() => { timers.delete(timer); void tick(); }, delayMs);
      timers.add(timer);
    };
    const tick = async () => {
      try {
        const result = await appraiseNextLifeEvent(store, infer, id, undefined, judge, recordJudgment, reviewSoulIds);
        consecutiveFailures = 0;
        schedule(result ? 25 : idleMs);
      } catch (error) {
        consecutiveFailures = Math.min(consecutiveFailures + 1, 6);
        const code = error instanceof Error ? error.name : "appraisal_failed";
        console.warn(`[continuous-life] appraisal failed code=${code}`);
        schedule(lifeRetryDelayMs(error, Math.min(idleMs * (2 ** consecutiveFailures), 60_000)));
      }
    };
    schedule(250);
  };
  startLane(workerId); // The wider population retains its one existing lane.
  if (cohort.length === fixedCohortSize()) for (let lane = 0; lane < cohortLanes; lane++) startLane(`${workerId}:cohort:${lane}`, cohort);
  return {
    stop() {
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}

export function createContinuousLifeRoute(getDb: () => Pool = pool, infer: Infer = completeStructured) {
  const route = new Hono();
  route.post('/native-time',zValidator('json',NativeTimeSchema),async c=>{
    try{return c.json(await ingestNativeTime(getDb(),c.req.valid('json')),202);}
    catch(error){if(error instanceof NativeTimeConflict)return c.json({error:error.message},409);throw error;}
  });
  route.post("/dungeon-encounters/cast-action",zValidator("json",DungeonEncounterCastActionSchema),async c=>{
    if(process.env.AI_MMO_SOUL_DUNGEON_ENABLED!=="1")return c.json({error:"dungeon_encounter_unavailable"},409);
    try{return c.json(await authorizeDungeonEncounterCastAction(getDb(),c.req.valid("json"),gatheringObservationCohort(jevConfig())))}
    catch(error){if(error instanceof DungeonEncounterClaimError)return c.json({error:"dungeon_encounter_unavailable"},409);throw error}
  });
  route.post("/dungeon-encounters/approach-action",zValidator("json",DungeonEncounterApproachActionSchema),async c=>{
    if(process.env.AI_MMO_SOUL_DUNGEON_ENABLED!=="1")return c.json({error:"dungeon_encounter_unavailable"},409);
    try{return c.json(await authorizeDungeonEncounterApproachAction(getDb(),c.req.valid("json"),gatheringObservationCohort(jevConfig())))}
    catch(error){if(error instanceof DungeonEncounterClaimError)return c.json({error:"dungeon_encounter_unavailable"},409);throw error}
  });
  route.post("/dungeon-encounters/melee-action",zValidator("json",DungeonEncounterMeleeActionSchema),async c=>{
    if(process.env.AI_MMO_SOUL_DUNGEON_ENABLED!=="1")return c.json({error:"dungeon_encounter_unavailable"},409);
    try{return c.json(await authorizeDungeonEncounterMeleeAction(getDb(),c.req.valid("json"),gatheringObservationCohort(jevConfig())))}
    catch(error){if(error instanceof DungeonEncounterClaimError)return c.json({error:"dungeon_encounter_unavailable"},409);throw error}
  });
  route.post("/dungeon-encounters/observations",zValidator("json",DungeonEncounterObservationBatchSchema),async c=>{
    try {
      const result=await ingestDungeonEncounterObservationBatch(getDb(),c.req.valid("json"),
        gatheringObservationCohort(jevConfig()),process.env.AI_MMO_SOUL_DUNGEON_ENABLED==="1",hydrateNativeQuestTargets);
      return c.json(result,202);
    } catch(error) {
      if(error instanceof LifeEventConflictError)return c.json({error:error.code},409);
      if(error instanceof LifeClaimError)return c.json({error:error.code},409);
      throw error;
    }
  });
  route.post("/events", zValidator("json", SoulLifeEventSchema), async (c) => {
    try {
      const db = getDb();
      const store = new ContinuousLifeStore(db);
      const event = await hydrateNativeQuestTargets(db, c.req.valid("json"));
      const result = await store.ingest(event);
      return c.json(result, result.duplicate ? 200 : 202);
    } catch (error) {
      if (error instanceof LifeEventConflictError) return c.json({ error: error.code }, 409);
      if (error instanceof LifeClaimError && error.code === "inbox_unavailable") return c.json({ error: "unknown_soul" }, 404);
      throw error;
    }
  });
  route.post("/appraise", zValidator("json", appraiseSchema), async (c) => {
    const input = c.req.valid("json");
    const result = await appraiseNextLifeEvent(new ContinuousLifeStore(getDb()), infer, input.worker_id, input.soul_id);
    return result ? c.json(result) : c.json({ claimed: false });
  });
  route.post("/quest-executions/claim", zValidator("json", questExecutionClaimSchema), async (c) => {
    try {
      const input = c.req.valid("json");
      if (input.gathering && (input.recovery || process.env.AI_MMO_SOUL_GATHERING_ENABLED !== "1" ||
          !gatheringObservationCohort(jevConfig()).has(input.soul_id) ||
          !gatheringExecutionBodies().has(input.character_guid))) return c.json({ error: "execution_unavailable" }, 404);
      return c.json(await new ContinuousLifeStore(getDb()).claimQuestExecution(input));
    } catch (error) {
      if (error instanceof LifeClaimError) {
        const status = error.code === "execution_unavailable" ? 404 : 409;
        return c.json({ error: error.code }, status);
      }
      throw error;
    }
  });
  for (const dispatch of [false,true]) {
    route.post(dispatch?'/duel-pairs/dispatch':'/duel-pairs/claim',
      zValidator('json',dispatch?duelClaimSchema.extend({pair_id:z.string().uuid()}):duelClaimSchema),async c=>{
        const input=c.req.valid('json'),cohort=gatheringObservationCohort(jevConfig());
        if(process.env.AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED!=='1' || cohort.size!==fixedCohortSize()) return c.json({error:'duel_pair_unavailable'},404);
        try {return c.json(dispatch?await authorizeDuelPairDispatch(getDb(),input as typeof input & {pair_id:string},cohort)
          :await claimDuelPair(getDb(),input,cohort));}
        catch(error){if(error instanceof DuelClaimError || error instanceof z.ZodError ||
          error instanceof Error && error.message.startsWith('duel_')) return c.json({error:'duel_pair_unavailable'},409);throw error;}
      });
    route.post(dispatch ? "/party-departures/dispatch" : "/party-departures/claim",
      zValidator("json", dispatch ? partyClaimSchema.extend({lease_id:z.string().uuid()}) : partyClaimSchema), async c => {
        const input = c.req.valid("json"), cohort = gatheringObservationCohort(jevConfig());
        if (process.env.AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED !== "1" || !cohort.has(input.soul_id))
          return c.json({error:"party_departure_unavailable"},404);
        try {
          return c.json(dispatch ? await authorizePartyDepartureDispatch(getDb(),input as typeof input & {lease_id:string},cohort)
            : await claimPartyDeparture(getDb(),input,cohort));
        } catch (error) {
          if (error instanceof PartyDepartureClaimError || error instanceof z.ZodError ||
              error instanceof Error && error.message.startsWith("party_departure_"))
            return c.json({error:"party_departure_unavailable"},409);
          throw error;
        }
      });
  }
  route.get('/duel-pairs/candidates',zValidator('query',questExecutionCandidatesSchema),async c=>{
    const bootId=c.req.valid('query').boot_id,cohort=gatheringObservationCohort(jevConfig());
    return c.json({boot_id:bootId,...(process.env.AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED==='1'
      ? await listDuelPairs(getDb(),bootId,cohort) : {candidates:[],revocations:[]})});
  });
  // Internal native producer only (process-level authentication in index.ts).
  // Legacy callers supply persisted event IDs. Native-claim submits only five
  // fresh read-only body observations, never approvals or executable roles.
  // Both paths require exact persisted Luna consent; neither invokes a model.
  route.get("/dungeon-preparations/candidates",zValidator("query",questExecutionCandidatesSchema),async c=>{
    const bootId=c.req.valid("query").boot_id,cohort=gatheringObservationCohort(jevConfig());
    return c.json({boot_id:bootId,candidates:process.env.AI_MMO_SOUL_DUNGEON_ENABLED==="1" && cohort.size===fixedCohortSize()
      ? await listDungeonPreparations(getDb(),bootId,cohort) : []});
  });
  route.post("/dungeon-preparations/native-claim",zValidator("json",dungeonNativeClaimSchema),async c=>{
    const cohort=gatheringObservationCohort(jevConfig());
    if(process.env.AI_MMO_SOUL_DUNGEON_ENABLED!=="1" || cohort.size!==fixedCohortSize())
      return c.json({error:"dungeon_preparation_unavailable"},404);
    try{return c.json(await claimDungeonRunFromNative(getDb(),c.req.valid("json"),cohort));}
    catch(error){if(error instanceof DungeonClaimError || error instanceof z.ZodError ||
      error instanceof Error && error.message.startsWith("dungeon_"))
      return c.json({error:"dungeon_preparation_unavailable"},409);throw error;}
  });
  route.post("/dungeon-preparations/claim",zValidator("json",dungeonClaimSchema),async c=>{
    const cohort=gatheringObservationCohort(jevConfig());
    if(process.env.AI_MMO_SOUL_DUNGEON_ENABLED!=="1" || cohort.size!==fixedCohortSize())
      return c.json({error:"dungeon_preparation_unavailable"},404);
    try {return c.json(await claimDungeonRun(getDb(),c.req.valid("json"),cohort));}
    catch(error){if(error instanceof DungeonClaimError || error instanceof z.ZodError ||
      error instanceof Error && error.message.startsWith("dungeon_"))
      return c.json({error:"dungeon_preparation_unavailable"},409);throw error;}
  });
  route.post("/dungeon-preparations/dispatch",zValidator("json",dungeonDispatchSchema),async c=>{
    const cohort=gatheringObservationCohort(jevConfig());
    if(process.env.AI_MMO_SOUL_DUNGEON_ENABLED!=="1" || cohort.size!==fixedCohortSize())
      return c.json({error:"dungeon_preparation_unavailable"},404);
    try {
      const committed=await commitDungeonDispatch(getDb(),c.req.valid("json"),cohort);
      return c.json(encodeDungeonPreparation(committed));
    } catch(error){if(error instanceof DungeonClaimError || error instanceof z.ZodError ||
      error instanceof Error && error.message.startsWith("dungeon_"))
      return c.json({error:"dungeon_preparation_unavailable"},409);throw error;}
  });
  route.post("/dungeon-preparations/current",zValidator("json",dungeonCurrentSchema),async c=>{
    const input=c.req.valid("json"),cohort=gatheringObservationCohort(jevConfig());
    return c.json({boot_id:input.boot_id,run_id:input.run_id,dispatch_id:input.dispatch_id,
      current:process.env.AI_MMO_SOUL_DUNGEON_ENABLED==="1" && cohort.size===fixedCohortSize()
        ? await currentDungeonPreparation(getDb(),input,cohort) : false});
  });
  // Authenticated internal transport only (index.ts). These endpoints expose
  // durable consent, never a native motor permit. The rollout remains off;
  // each native owner must reserve replay, consume once and synchronously
  // validate its exact scope and all-five freshness before every action.
  route.get("/dungeon-encounters/dispatches",zValidator("query",questExecutionCandidatesSchema),async c=>{
    const bootId=c.req.valid("query").boot_id,cohort=gatheringObservationCohort(jevConfig());
    return c.json({boot_id:bootId,dispatches:process.env.AI_MMO_SOUL_DUNGEON_ENABLED==="1"&&cohort.size===fixedCohortSize()
      ?await listPendingDungeonEncounterDispatches(getDb(),bootId,cohort):[]});
  });
  route.get("/dungeon-encounters/candidates",zValidator("query",questExecutionCandidatesSchema),async c=>{
    const bootId=c.req.valid("query").boot_id,cohort=gatheringObservationCohort(jevConfig());
    return c.json({boot_id:bootId,candidates:process.env.AI_MMO_SOUL_DUNGEON_ENABLED==="1"&&cohort.size===fixedCohortSize()
      ?await listDungeonEncounterCandidates(getDb(),bootId,cohort):[]});
  });
  route.post("/dungeon-encounters/native-dispatch",zValidator("json",DungeonEncounterNativeDispatchSchema),async c=>{
    const cohort=gatheringObservationCohort(jevConfig());
    if(process.env.AI_MMO_SOUL_DUNGEON_ENABLED!=="1"||cohort.size!==fixedCohortSize())
      return c.json({error:"dungeon_encounter_unavailable"},404);
    try{return c.json(encodeDungeonEncounter(await dispatchDungeonEncounterFromNative(getDb(),c.req.valid("json"),cohort)));}
    catch(error){if(error instanceof DungeonEncounterClaimError||error instanceof z.ZodError||
      error instanceof Error&&error.message.startsWith("dungeon_encounter_"))
      return c.json({error:"dungeon_encounter_unavailable"},409);throw error;}
  });
  route.post("/dungeon-encounters/claim",zValidator("json",DungeonEncounterClaimSchema),async c=>{
    const cohort=gatheringObservationCohort(jevConfig());
    if(process.env.AI_MMO_SOUL_DUNGEON_ENABLED!=="1"||cohort.size!==fixedCohortSize())
      return c.json({error:"dungeon_encounter_unavailable"},404);
    try{return c.json(await claimDungeonEncounter(getDb(),c.req.valid("json"),cohort));}
    catch(error){if(error instanceof DungeonEncounterClaimError||error instanceof z.ZodError)
      return c.json({error:"dungeon_encounter_unavailable"},409);throw error;}
  });
  route.post("/dungeon-encounters/dispatch",zValidator("json",encounterDispatchSchema),async c=>{
    const cohort=gatheringObservationCohort(jevConfig());
    if(process.env.AI_MMO_SOUL_DUNGEON_ENABLED!=="1"||cohort.size!==fixedCohortSize())
      return c.json({error:"dungeon_encounter_unavailable"},404);
    const {encounter_id,...input}=c.req.valid("json");
    try{return c.json(encodeDungeonEncounter(await commitDungeonEncounterDispatch(getDb(),input,cohort,encounter_id)));}
    catch(error){if(error instanceof DungeonEncounterClaimError||error instanceof z.ZodError||
      error instanceof Error&&error.message==="dungeon_encounter_transport_unavailable")
      return c.json({error:"dungeon_encounter_unavailable"},409);throw error;}
  });
  route.post("/dungeon-encounters/consume",zValidator("json",DungeonEncounterConsumeSchema),async c=>{
    const cohort=gatheringObservationCohort(jevConfig());
    if(process.env.AI_MMO_SOUL_DUNGEON_ENABLED!=="1"||cohort.size!==fixedCohortSize())
      return c.json({error:"dungeon_encounter_unavailable"},404);
    try{return c.json(await consumeDungeonEncounterOwner(getDb(),c.req.valid("json"),cohort));}
    catch(error){if(error instanceof DungeonEncounterClaimError||error instanceof z.ZodError||
      error instanceof Error&&error.message==="dungeon_encounter_transport_unavailable")
      return c.json({error:"dungeon_encounter_unavailable"},409);throw error;}
  });
  route.post("/dungeon-encounters/current",zValidator("json",DungeonEncounterCurrentSchema),async c=>{
    const input=c.req.valid("json"),cohort=gatheringObservationCohort(jevConfig());
    return c.json({boot_id:input.boot_id,encounter_id:input.encounter_id,dispatch_id:input.dispatch_id,
      // Explicitly not named execution_available: this is DB consent currency.
      current:process.env.AI_MMO_SOUL_DUNGEON_ENABLED==="1"&&cohort.size===fixedCohortSize()
        ?await currentDungeonEncounter(getDb(),input,cohort):false,native_execution_observed:false});
  });
  const lootEnabled=(cohort:ReadonlySet<number>)=>process.env.AI_MMO_SOUL_DUNGEON_ENABLED==="1"&&
    process.env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED==="1"&&cohort.size===fixedCohortSize();
  route.get("/dungeon-loot/candidates",zValidator("query",questExecutionCandidatesSchema),async c=>{
    const bootId=c.req.valid("query").boot_id,cohort=gatheringObservationCohort(jevConfig());
    return c.json({boot_id:bootId,candidates:lootEnabled(cohort)?await listDungeonLootCandidates(getDb(),bootId,cohort):[]});
  });
  for(const dispatch of [false,true])route.post(dispatch?"/dungeon-loot/dispatch":"/dungeon-loot/claim",
    zValidator("json",dispatch?DungeonLootClaimSchema.partial({fresh_event_id:true}).extend({lease_id:z.string().uuid()}).strict():DungeonLootClaimSchema),async c=>{
      const input=c.req.valid("json"),cohort=gatheringObservationCohort(jevConfig());
      if(!lootEnabled(cohort))return c.json({error:"dungeon_loot_unavailable"},404);
      try{return c.json(dispatch?encodeDungeonLoot(await authorizeDungeonLootDispatch(getDb(),
        input as typeof input&{lease_id:string},cohort)):await claimDungeonLoot(getDb(),DungeonLootClaimSchema.parse(input),cohort));}
      catch(error){if(error instanceof DungeonLootClaimError||error instanceof z.ZodError||
        error instanceof Error&&error.message==="dungeon_loot_transport_unavailable")
        return c.json({error:"dungeon_loot_unavailable"},409);throw error;}
    });
  route.post("/dungeon-loot/consume",zValidator("json",DungeonLootCurrentSchema),async c=>{
    const cohort=gatheringObservationCohort(jevConfig());
    if(process.env.AI_MMO_SOUL_DUNGEON_ENABLED!=="1"||process.env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED!=="1"||cohort.size!==fixedCohortSize())
      return c.json({error:"dungeon_loot_unavailable"},404);
    try{return c.json(await consumeDungeonLootOwner(getDb(),c.req.valid("json"),cohort));}
    catch(error){if(error instanceof DungeonLootClaimError||error instanceof z.ZodError)
      return c.json({error:"dungeon_loot_unavailable"},409);throw error;}
  });
  route.post("/dungeon-loot/native-current",zValidator("json",DungeonLootNativeCurrentSchema),async c=>{
    const cohort=gatheringObservationCohort(jevConfig());
    return c.json({current:process.env.AI_MMO_SOUL_DUNGEON_ENABLED==="1"&&
      process.env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED==="1"&&cohort.size===fixedCohortSize()
      ?await currentDungeonLootNative(getDb(),c.req.valid("json"),cohort):false,native_execution_observed:false});
  });
  route.get("/quest-executions/candidates", zValidator("query", questExecutionCandidatesSchema), async (c) => {
    const bootId = c.req.valid("query").boot_id;
    const store = new ContinuousLifeStore(getDb());
    const jev = jevConfig();
    const gatheringCohort = gatheringObservationCohort(jev);
    const [candidates, bootstrapCandidates, revocations] = await Promise.all([
      store.listQuestExecutionCandidates(bootId, [...gatheringCohort]),
      store.listQuestBootstrapCandidates(bootId, jev.mode === "hybrid" ? jev.cohort : []),
      store.listQuestExecutionRevocations(bootId),
    ]);
    return c.json({ boot_id: bootId,
      candidates: candidates.filter(candidate => candidate.adapter === "leave_party"
        ? process.env.AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED === "1" && gatheringCohort.has(candidate.soul_id)
        : candidate.adapter !== "gather" || process.env.AI_MMO_SOUL_GATHERING_ENABLED === "1" && gatheringCohort.has(candidate.soul_id)), revocations,
      bootstrap_candidates: (await nearbyQuestHints(getDb(), bootstrapCandidates)).map(candidate => ({
        ...candidate, observe_gathering: gatheringCohort.has(candidate.soul_id),
        observe_dungeon: gatheringCohort.has(candidate.soul_id),
        observe_party_departure: process.env.AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED === "1" && gatheringCohort.has(candidate.soul_id),
        observe_duel:process.env.AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED==='1' && gatheringCohort.has(candidate.soul_id),
      })) });
  });
  return route;
}
