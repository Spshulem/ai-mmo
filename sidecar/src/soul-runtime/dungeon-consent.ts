import { DungeonObservationSchema } from "./dungeon-observation.ts";
import { validateDungeonPreparationScope } from "./dungeon-offer.ts";
import { SoulLifeEventSchema, validateDecisionForEvent, type SoulLifeDecision, type SoulLifeEvent } from "./continuous-life.ts";
import { fixedCohortSize } from "../jev.ts";
import { DEADMINES_LFG_DUNGEON_ID, DEADMINES_MAP_ID } from "./dungeon-ids.ts";

/** Preparation contract only. This does not offer an adapter, issue a lease,
 * enqueue packets or establish gear/route suitability. The eventual atomic
 * five-life-row claim must revalidate this together with native execution
 * permission, mapping, cancellations and outstanding commitments. */
export interface DungeonConsent {
  soulId: number;
  activityId: string;
  activityVersion: number;
  decision: SoulLifeDecision;
  event: SoulLifeEvent;
  model: string;
  state: "approved";
  committedAtMs: number;
  expiresAtMs: number;
}

export function validateDungeonConsentSet(input: {
  approvals: readonly DungeonConsent[];
  fresh: readonly unknown[];
  cohort: ReadonlySet<number>;
  bootId: string;
  nowMs: number;
}) {
  const { approvals, fresh, cohort, bootId, nowMs } = input;
  const deny = (reason: string): never => { throw new Error(`dungeon_${reason}`); };
  if (cohort.size !== fixedCohortSize() || [...cohort].some(id => !Number.isSafeInteger(id) || id <= 0) ||
      !bootId || !Number.isSafeInteger(nowMs) || nowMs < 0) deny("rollout_invalid");
  if (approvals.length !== 5 || fresh.length !== 5) deny("exact_five_required");
  for (const values of [approvals.map(a => a.soulId), approvals.map(a => a.activityId),
    approvals.map(a => a.decision.decision_id), approvals.map(a => a.event.event_id)]) {
    if (new Set<string | number>(values).size !== 5) deny("independent_consent_required");
  }
  const freshEvents = fresh.map(raw => SoulLifeEventSchema.parse(raw));
  const current = freshEvents.map(event => DungeonObservationSchema.parse(event.payload.dungeon_observation));
  if (new Set(current.map(row => row.character_guid)).size !== 5) deny("distinct_bodies_required");
  const roster = approvals.map(a => a.soulId).sort((a, b) => a - b);
  let team: number | undefined, run: string | undefined;
  const roles = { tank: 0, healer: 0, damage: 0, unknown: 0 };
  for (let i = 0; i < 5; i++) {
    const approval = approvals[i]!, row = current[i]!, event = approval.event, latest = freshEvents[i]!;
    if (!cohort.has(approval.soulId) || approval.model !== "gpt-5.6-luna" || approval.state !== "approved" ||
        approval.decision.disposition !== "commit" || approval.soulId !== event.soul_id ||
        approval.activityId !== approval.decision.activity?.activity_id ||
        !Number.isSafeInteger(approval.activityVersion) || approval.activityVersion < 1 ||
        event.source.kind !== "native" || event.source.identity !== "worldserver.quest" ||
        event.source.boot_id !== bootId || event.kind !== "quest.snapshot" || event.authority !== "observed" ||
        event.audience !== "self" || event.actor_soul_id !== approval.soulId ||
        event.actor_generation !== row.actor_generation) deny("independent_consent_required");
    const decision = validateDecisionForEvent(approval.decision, event), activity = decision.activity!;
    validateDungeonPreparationScope(decision,event,approval.committedAtMs);
    const scope = activity.scope;
    const peers = scope.participant_soul_ids.slice().sort((a, b) => a - b);
    const expected = roster.filter(id => id !== approval.soulId);
    const runConstraint = scope.constraints.filter(c => /^dungeon_run:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(c));
    if (activity.adapter !== "dungeon" || scope.target_ids.length !== 1 || scope.target_ids[0] !== 6 ||
        peers.length !== 4 || peers.some((id, index) => id !== expected[index]) ||
        scope.item_id !== null || scope.quantity !== null || scope.max_price_copper !== null ||
        runConstraint.length !== 1 || scope.constraints.length !== 1 ||
        activity.expires_after_ms > 300_000) deny("exact_content_roster_scope_required");
    if (run !== undefined && run !== runConstraint[0]) deny("same_run_required");
    run = runConstraint[0];
    const origin = DungeonObservationSchema.parse(event.payload.dungeon_observation);
    if (!Number.isSafeInteger(approval.committedAtMs) || !Number.isSafeInteger(approval.expiresAtMs) ||
        event.occurred_at_ms > event.observed_at_ms || event.observed_at_ms > approval.committedAtMs ||
        approval.committedAtMs > nowMs ||
        latest.source.kind !== "native" || latest.source.identity !== "worldserver.quest" ||
        latest.source.boot_id !== bootId || latest.authority !== "observed" || latest.audience !== "self" ||
        !["quest.snapshot","dungeon.preparation.snapshot"].includes(latest.kind) || latest.soul_id !== approval.soulId || latest.actor_soul_id !== approval.soulId ||
        latest.actor_generation !== row.actor_generation || latest.observed_at_ms > nowMs ||
        nowMs - latest.occurred_at_ms > 5_000 || latest.occurred_at_ms < event.occurred_at_ms ||
        approval.expiresAtMs <= nowMs || approval.expiresAtMs > approval.committedAtMs + activity.expires_after_ms ||
        (Object.keys(origin) as (keyof typeof origin)[]).some(key => origin[key] !== row[key])) deny("approval_stale");
    // Only the timestamped native event supplies provenance for the fresh
    // self read. No peer, proposal, model or sidecar-authored timestamp can do so.
    if (!row.level_in_catalog_range || row.native_lock_present || !row.idle_for_lfg ||
        row.talent_points === 0 || row.native_role === "unknown" || row.native_generation === 0)
      deny("native_readiness_missing");
    if (team !== undefined && team !== row.team_id) deny("same_faction_required");
    team = row.team_id;
    roles[row.native_role]++;
  }
  if (roles.tank !== 1 || roles.healer !== 1 || roles.damage !== 3) deny("native_roles_required");
  return { lockOrder: roster, expiresAtMs: Math.min(...approvals.map(a => a.expiresAtMs)),
    runConstraint: run!, dungeonId: DEADMINES_LFG_DUNGEON_ID, executionAvailable: false as const };
}
