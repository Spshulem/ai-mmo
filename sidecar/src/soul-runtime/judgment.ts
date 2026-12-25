import { createHash } from "node:crypto";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { jevConfig } from "../jev.ts";
import { evaluateJudgment, judgmentModel, judgmentProvider } from "../judgment-provider.ts";
import { recordSoulActivity } from "../activity.ts";
import { modelUsageDetail } from "../model-usage.ts";
import { type SoulLifeDecision } from "./continuous-life.ts";
import type { LifeClaim } from "./continuous-life-store.ts";
import type { AuthorityRequest, Choice } from "./authority.ts";
import { z } from "zod";
import { RecoveryObservationSchema } from "./recovery.ts";
import { GatheringObservationSchema } from "./gathering.ts";
import { lifeDigest, offeredLifeAdapters } from "./continuous-life.ts";

export interface JudgmentInput<T> {
  soulId: number; decisionId: string; path: "life" | "authority";
  state: unknown; candidates: Record<string, { description: string; value: T | null }>;
  comparable(value: T): string | null;
}
export interface JudgmentObservation {
  mode: string; status: string; model: string; latency_ms: number;
  candidate_count: number; selected_probability: number | null; fallback_reason: string | null;
  confidence: number | null; choice: string | null; revise_probability: number | null;
  reflect_probability: number | null; tokens_in: number; tokens_out: number;
  eligible: boolean; agreement: boolean | null; selected: boolean;
  error_code: string | null;
}

export async function judge<T>(input: JudgmentInput<T>, infer = evaluateJudgment, config = jevConfig()) {
  const enrolled = config.mode === "hybrid" && config.cohort.includes(input.soulId);
  const bucket = createHash("sha256").update(input.decisionId).digest().readUInt32BE(0) % 100;
  if (config.mode === "off" || (!enrolled && bucket >= config.samplePercent)) return null;
  const observation: JudgmentObservation = { mode: enrolled ? "hybrid" : "shadow", status: "error",
    model: judgmentModel(), latency_ms: 0, candidate_count: Object.keys(input.candidates).length,
    selected_probability: null, fallback_reason: null, confidence: null, choice: null, revise_probability: null,
    reflect_probability: null, tokens_in: 0, tokens_out: 0, eligible: false, agreement: null, selected: false, error_code: null };
  const started = performance.now();
  try {
    const result = await infer({ state: input.state,
      candidates: Object.fromEntries(Object.entries(input.candidates).map(([k, v]) => [k, v.description])) });
    const a = result.answers.action;
    const value = input.candidates[a.choice]?.value;
    const eligible = value != null && a.confidence >= config.minimumConfidence &&
      (a.probabilities[a.choice] ?? 0) >= config.minimumConfidence &&
      result.answers.revise.noul <= 0.1 && result.answers.reflect.noul <= 0.1;
    const fallbackReason = value == null ? "needs_luna" : a.confidence < config.minimumConfidence ||
      (a.probabilities[a.choice] ?? 0) < config.minimumConfidence ? "choice_uncertain" :
      result.answers.revise.noul > 0.1 ? "motivation_revision" :
      result.answers.reflect.noul > 0.1 ? "reflection_needed" : null;
    Object.assign(observation, { model: result.model, status: eligible ? "eligible" : "escalated", confidence: a.confidence,
      choice: a.choice, revise_probability: result.answers.revise.noul,
      reflect_probability: result.answers.reflect.noul, selected_probability: a.probabilities[a.choice] ?? null,
      fallback_reason: fallbackReason, tokens_in: result.usage.input_tokens,
      tokens_out: result.usage.output_tokens, eligible, selected: enrolled && eligible });
    return { observation, value: enrolled && eligible ? value! : null };
  } catch (error) {
    // Never log upstream bodies, credentials, memories or raw model errors.
    const message = error instanceof Error ? error.message : "";
    observation.error_code = error && typeof error === "object" && "code" in error && error.code === "daily_model_budget_exhausted"
      ? "budget_exhausted" : /^(jev|decisions)_(key_unavailable|state_too_large|transport_failed|http_[0-9]{3}(_backoff)?|invalid_distribution|invalid_response|refused)$/.test(message)
        ? message : "invalid_or_failed_judgment";
    observation.fallback_reason = observation.error_code;
    return { observation, value: null };
  } finally { observation.latency_ms = Math.round(performance.now() - started); }
}

export async function recordJudgment<T>(db: Pick<Pool, "execute">, input: JudgmentInput<T>,
  observation: JudgmentObservation, final: T | null, committed: boolean, reasoningLatencyMs: number) {
  observation.agreement = observation.choice === null || final === null ? null : input.comparable(final) === observation.choice;
  await recordSoulActivity(db, { eventType: "judgment.evaluated", source: "judgment", soulId: input.soulId,
    correlationId: input.decisionId, summary: "Typed judgment evaluated; gameplay requires native outcome evidence.",
    detail: { ...observation, ...modelUsageDetail(observation.model, observation.tokens_in, observation.tokens_out),
      path: input.path, committed, reasoning_latency_ms: reasoningLatencyMs } });
}

export function lifeJudgment(claim: LifeClaim, decisionId: string, activityId: string): JudgmentInput<SoulLifeDecision> | null {
  const { event, awareness } = claim;
  if (claim.expected_motivation_version === 0 || !awareness.motivation || awareness.self_assessment_required === true ||
      event.source.kind !== "native" || event.source.identity !== "worldserver.quest" || event.authority !== "observed" ||
      event.actor_soul_id !== event.soul_id || event.audience !== "self" ||
      !["quest.snapshot", "quest.accepted"].includes(event.kind)) return null;
  // An offered shared preparation requires independent Luna appraisal. JEV
  // may not replace that consent decision with a solo-task ranking or wait.
  if (offeredLifeAdapters(event).some(adapter => ["dungeon", "dungeon_encounter", "dungeon_loot"].includes(adapter)) ||
      (offeredLifeAdapters(event).includes("duel") && Array.isArray(event.payload.duel_observations) && event.payload.duel_observations.length > 0)) return null;
  const active = awareness.current_activity as { activity_id?: unknown; state?: unknown; expires_at?: unknown } | null;
  const continuing = active && typeof active.activity_id === "string" &&
    ["approved", "active"].includes(String(active.state)) &&
    active.expires_at && new Date(String(active.expires_at)).getTime() > Date.now();
  // An unreconciled/expired/malformed activity is not permission to replace it.
  if (active != null && !continuing) return null;
  const base = (disposition: SoulLifeDecision["disposition"]): SoulLifeDecision => ({ decision_id: decisionId, disposition,
    motivation: { change: "retain", evidence: [event.event_id] }, relationships: [], activity: null, speech: null,
    attention: { routine_event_kinds: [], review_after_ms: 60_000 },
    rationale: "Typed model selected a bounded candidate from current native evidence; motivation retained.", evidence: [event.event_id] });
  const candidates: JudgmentInput<SoulLifeDecision>["candidates"] = continuing ? {
    continue: { description: "Continue only the existing approved activity within its original scope and expiry.", value: base("continue") },
    cancel: { description: "Stop the existing activity and its exact native authority; reconsider when new evidence arrives.", value: base("cancel") },
    reflect: { description: "Ask Luna to reconsider goals, dialogue, or a new plan outside the existing activity.", value: null },
  } : {
    wait: { description: "Wait without starting an activity because the offered tasks do not fit existing motivations or obligations.", value: {
      ...base("wait"), attention: { routine_event_kinds: [], review_after_ms: 120_000 } } },
    reflect: { description: "Ask Luna for dialogue, reflection, a different activity or a plan outside these exact solo quest choices.", value: null },
  };
  if (!continuing) {
    const body = RecoveryObservationSchema.safeParse(event.payload.recovery);
    const constraints = event.payload.quest_execution_constraints as Record<string, unknown> | undefined;
    if (event.kind !== "quest.snapshot" || event.actor_generation === null || !body.success ||
        body.data.generation !== event.actor_generation || body.data.native_generation <= 0 ||
        body.data.grouped || body.data.in_dungeon || body.data.instance_id !== 0 ||
        event.observed_at_ms > Date.now() || Date.now() - event.observed_at_ms > 300_000 ||
        event.occurred_at_ms > event.observed_at_ms || Date.now() - event.occurred_at_ms > 300_000 ||
        constraints?.lease_window_ms !== 300_000 || constraints.reward_route_same_map_only !== true ||
        constraints.native_path_required !== true || constraints.recovery_teleport_allowed !== false) return null;
    if (offeredLifeAdapters(event).includes("quest")) {
      const targets = z.array(z.number().int().safe().positive().max(0xffffffff)).max(20)
        .safeParse(event.payload.eligible_target_ids);
      const options = z.array(z.object({ id: z.number().int().safe().positive().max(0xffffffff),
        title: z.string().trim().min(1).max(200),
        stage: z.enum(["available_to_accept", "objectives_incomplete", "ready_for_turn_in"]),
        progress_source: z.enum(["native_eligibility_observation", "persisted_quest_log"]),
      }).passthrough()).max(20).safeParse(event.payload.eligible_quests);
      if (!targets.success || !options.success || new Set(targets.data).size !== targets.data.length ||
          new Set(options.data.map(q => q.id)).size !== options.data.length) return null;
      for (const q of options.data) {
        if (!targets.data.includes(q.id) || q.progress_source !== (q.stage === "available_to_accept"
          ? "native_eligibility_observation" : "persisted_quest_log")) continue;
        const decision = base("commit");
        decision.activity = { activity_id: activityId, adapter: "quest",
          purpose: "Pursue one observed solo quest using the soul's retained motivations.",
          scope: { objective: `Work on observed quest ${q.id} with normal native mechanics.`, target_ids: [q.id],
            participant_soul_ids: [], item_id: null, quantity: null, max_price_copper: null,
            constraints: ["native_path_required", "same_map_reward_route", "no_recovery_teleport"] },
          review_after_ms: 120_000, expires_after_ms: 300_000 };
        decision.attention.review_after_ms = 120_000;
        candidates[`quest_${q.id}`] = { description: `Choose only this observed solo quest ${JSON.stringify({
          id: q.id, title: q.title, stage: q.stage })} if it fits existing motivations.`, value: decision };
      }
    }
    if (offeredLifeAdapters(event).includes("gather")) {
      const nodes=z.array(GatheringObservationSchema).max(4).safeParse(event.payload.gathering_observations ?? []);
      if (!nodes.success || new Set(nodes.data.map(n=>n.spawn_id)).size!==nodes.data.length) return null;
      for (const node of nodes.data) {
        if (!node.execution_available || node.native_generation!==body.data.native_generation ||
            node.map_id!==body.data.map_id) continue;
        const decision=base("commit");
        decision.activity={activity_id:activityId,adapter:"gather",
          purpose:"Gather one observed resource using the soul's retained motivations.",
          scope:{objective:`Gather from observed resource spawn ${node.spawn_id} with normal native mechanics.`,
            target_ids:[node.spawn_id],participant_soul_ids:[],item_id:null,quantity:null,max_price_copper:null,
            constraints:["native_path_required","exact_observed_resource","earned_inventory_only"]},
          review_after_ms:60_000,expires_after_ms:120_000};
        decision.attention.review_after_ms=60_000;
        candidates[`gather_${node.spawn_id}`]={description:`Choose only this observed resource ${JSON.stringify({
          spawn_id:node.spawn_id,entry:node.entry,skill_id:node.skill_id,required_skill:node.required_skill,
          skill_value:node.skill_value,distance_yards:node.distance_yards,inventory_capacity_verified:false
        })} if gathering fits existing motivations. Native checks still determine path, capacity and acquisition.`,value:decision};
      }
    }
  }
  const quests = Array.isArray(event.payload.eligible_quests) ? event.payload.eligible_quests : [];
  const compactQuests = quests.slice(0, 20).filter(quest => quest && typeof quest === "object").map(quest => ({
    id: quest.id, stage: quest.stage, quest_level: quest.quest_level,
    minimum_reward_poi_distance_yards: quest.minimum_reward_poi_distance_yards,
    objective_route_hint: quest.objective_route_hint,
    progress: Array.isArray(quest.progress) ? quest.progress.slice(0, 10).map((counter: {
      kind: unknown; slot: unknown; current: unknown; required: unknown;
    }) => ({
      kind: counter.kind, slot: counter.slot, current: counter.current, required: counter.required,
    })) : [],
  }));
  const experience = awareness.execution_experience as { attempts?: unknown } | null | undefined;
  const compactExperience = experience && typeof experience === "object" && Array.isArray(experience.attempts)
    ? { ...experience, attempts: experience.attempts.slice(0, 6).map((attempt: Record<string, unknown>) => ({
      adapter: attempt?.adapter, target_id: attempt?.target_id, lease_state: attempt?.lease_state,
      native_outcome: attempt?.native_outcome, quest_progress: attempt?.quest_progress,
      reward_travel: attempt?.reward_travel,
    })) } : experience;
  return { soulId: event.soul_id, decisionId, path: "life", state: {
    event: { kind: event.kind, observed_at_ms: event.observed_at_ms,
      payload: { eligible_quests: compactQuests, character_state: event.payload.character_state,
        gathering_observations: event.payload.gathering_observations,
        gathering_execution_receipt: event.payload.gathering_execution_receipt,
        character_location: event.payload.character_location,
        quest_route_deferrals: event.payload.quest_route_deferrals,
        ...(!continuing ? { available_adapters: event.payload.available_adapters,
          recovery: event.payload.recovery, duel_observations: event.payload.duel_observations,
          party_departure: event.payload.party_departure } : {}),
        quest_execution_constraints: event.payload.quest_execution_constraints } },
    awareness: { motivation: awareness.motivation, current_activity: active,
      execution_experience: compactExperience, player_profile: awareness.player_profile },
    character_state_semantics: "event.payload.character_state supplies persisted level and native class/race IDs, independent of personal identity and quest inventory. character_location is persisted position. Use level to compare quest difficulty; these facts do not prove gear, role, live readiness or route reachability. Null is unknown. objective_route_hint describes known unfinished creature spawns inside the native 1500-yard selection radius, not a live creature, phase match, verified path or permission. Null nearest_known_spawn_yards means no persisted nearby spawn is known; a null hint leaves item, object, scripted and acquisition routes unknown. Use actual progress and execution history, never infer completion from hints.",
    execution_history_semantics: "Past execution attempts, not permissions or a retry rule. Compare native outcomes and observed progress before choosing to retry. Null progress is unknown; expiry is not completion. reward_travel compares persisted same-map reward-POI distance lower bounds for reward-ready quests. A decrease may indicate travel, not a verified path, arrival or reward. Unchanged quest credit during reward travel does not prove the actor is stuck. Repeated attempts may be sensible when progress or conditions change.",
    ...(!continuing ? { quest_choice_semantics: "Each offered quest or gathering choice attempts exactly one observed solo target for at most five minutes with normal native mechanics and pathfinding. Gathering capacity and acquisition are unproven until native custody receipts. No teleport, peer consent, group authority or guaranteed readiness/path/completion is supplied. Select wait only deliberately under retained motivations; request Luna reflection for dialogue, other offered adapters, unavailable alternatives, changed motivations or missing decision-critical facts." } : {}) }, candidates,
    comparable: value => {
      if (value.motivation.change !== "retain" || value.relationships.length || value.speech) return "reflect";
      if (!continuing && value.disposition === "commit" && value.activity) {
        return Object.entries(candidates).find(([, candidate]) => candidate.value?.activity &&
          lifeDigest(candidate.value.activity) === lifeDigest(value.activity))?.[0] ?? "reflect";
      }
      return value.activity || !(continuing ? ["continue", "cancel"] : ["wait"]).includes(value.disposition)
        ? "reflect" : value.disposition;
    } };
}

export function authorityJudgment(q: AuthorityRequest, soulId: number, state: unknown): JudgmentInput<Choice> | null {
  // Human/group dialogue always retains the generative path. Activity decisions
  // emit no canned chat. Consent stays independent for every participant.
  if (q.channel !== "activity") return null;
  // Seller collection needs its own fresh generative choice, not inherited
  // listing consent or a typed economic shortcut.
  if (q.options.some(o => o.action === "collect_auction" || o.action === "buy_auction" || o.action === "take_auction_item" || o.action === "visit_auctioneer" || o.action === "visit_mailbox")) return null;
  const hasMotivation = Boolean(state && typeof state === "object" && "persistent_motivation" in state && state.persistent_motivation);
  const value = (choice: Choice["choice"], action: Choice["action"] = null): Choice => ({ choice, action, say: "",
    reason: "Typed model selected this bounded response to the native opportunity." });
  const candidates: JudgmentInput<Choice>["candidates"] = {
    reflect: { description: "Reconsider goals, consider an unsupported alternative, or request deeper reasoning.", value: null },
    decline: { description: "Decline this opportunity because it does not fit current preferences or obligations.", value: hasMotivation ? value("decline") : null },
    continue: { description: "Continue current work without accepting this opportunity.", value: hasMotivation ? value("continue") : null },
  };
  for (const option of q.options) candidates[option.action] = { description: option.description, value: hasMotivation ? value("accept", option.action) : null };
  return { soulId, decisionId: q.decision_id, path: "authority", state, candidates,
    comparable: final => final.choice === "accept" ? final.action : final.choice === "clarify" ? "reflect" : final.choice };
}

export async function inspectJudgments(db: Pick<Pool, "execute">) {
  const [rows] = await db.execute<RowDataPacket[]>(`SELECT
    JSON_UNQUOTE(JSON_EXTRACT(detail_json,'$.mode')) mode,
    JSON_UNQUOTE(JSON_EXTRACT(detail_json,'$.path')) path,
    JSON_UNQUOTE(JSON_EXTRACT(detail_json,'$.status')) status,
    JSON_UNQUOTE(JSON_EXTRACT(detail_json,'$.error_code')) error_code,
    COUNT(*) evaluations,
    SUM(JSON_EXTRACT(detail_json,'$.selected')=TRUE) selected,
    SUM(JSON_EXTRACT(detail_json,'$.committed')=TRUE) committed,
    SUM(JSON_EXTRACT(detail_json,'$.eligible')=TRUE) eligible,
    SUM(JSON_EXTRACT(detail_json,'$.agreement')=TRUE) agreements,
    SUM(JSON_TYPE(JSON_EXTRACT(detail_json,'$.agreement'))='BOOLEAN') comparisons,
    AVG(JSON_EXTRACT(detail_json,'$.latency_ms')) average_latency_ms,
    MAX(JSON_EXTRACT(detail_json,'$.latency_ms')+0) maximum_latency_ms,
    AVG(JSON_EXTRACT(detail_json,'$.reasoning_latency_ms')) average_reasoning_latency_ms,
    SUM(JSON_EXTRACT(detail_json,'$.estimated_cost_usd')) estimated_cost_usd
    FROM soul_activity_event WHERE event_type='judgment.evaluated'
      AND occurred_at>TIMESTAMPADD(HOUR,-24,NOW()) GROUP BY mode,path,status,error_code`);
  const config = jevConfig();
  return { provider: judgmentProvider(), model: judgmentModel(), mode: config.mode, sample_percent: config.samplePercent,
    cohort_size: config.cohort.length, window_hours: 24, groups: rows,
    comparison_is_ground_truth: false, gameplay_certified: false };
}

/** Observational, soul-level comparison. A lease only counts as completed with
 * a correlated native terminal receipt; decisions and group rows are not play. */
export async function inspectJudgmentOutcomes(db: Pick<Pool, "execute">, config = jevConfig()) {
  const cohort = config.cohort;
  const cohortCase = cohort.length ? `CASE WHEN d.soul_id IN (${cohort.map(() => "?").join(",")})
    THEN 'jev_cohort' ELSE 'luna_only' END` : "'luna_only'";
  const [rows] = await db.execute<RowDataPacket[]>(`SELECT ${cohortCase} cohort,
    e.event_kind, d.model, COUNT(DISTINCT d.soul_id) souls,
    COUNT(DISTINCT d.decision_id) committed_decisions,
    COUNT(DISTINCT l.lease_id) native_leases,
    COUNT(DISTINCT CASE WHEN l.state='completed' AND n.event_id IS NOT NULL THEN l.lease_id END) native_completions,
    COUNT(DISTINCT CASE WHEN l.state='failed' AND n.event_id IS NOT NULL THEN l.lease_id END) native_failures,
    COUNT(DISTINCT CASE WHEN l.state IN ('expired','indeterminate') THEN l.lease_id END) unresolved_leases,
    SUM(COALESCE(d.tokens_in,0)) tokens_in, SUM(COALESCE(d.tokens_out,0)) tokens_out
    FROM soul_life_decision d
    STRAIGHT_JOIN soul_life_event e ON e.event_id=d.trigger_event_id AND e.source_kind='native'
      AND e.source_identity='worldserver.quest' AND e.authority='observed' AND e.audience='self'
    LEFT JOIN soul_activity_execution_lease l ON l.decision_id=d.decision_id
    LEFT JOIN soul_life_event n ON n.event_id=l.terminal_event_id AND n.source_kind='native'
      AND n.source_identity='worldserver.quest' AND n.authority='observed'
      AND n.actor_soul_id=l.soul_id AND n.source_boot_id=l.boot_id
    WHERE d.state='committed' AND d.created_at>=TIMESTAMPADD(HOUR,-24,NOW())
    GROUP BY cohort,e.event_kind,d.model ORDER BY cohort,e.event_kind,d.model`, cohort);
  const groups = rows.map(row => {
    const decisions = Number(row.committed_decisions), completions = Number(row.native_completions);
    const estimatedCost = modelUsageDetail(String(row.model), Number(row.tokens_in), Number(row.tokens_out)).estimated_cost_usd;
    return { cohort: row.cohort, event_kind: row.event_kind, model: row.model,
      souls: Number(row.souls), committed_decisions: decisions, native_leases: Number(row.native_leases),
      native_completions: completions, native_failures: Number(row.native_failures),
      unresolved_leases: Number(row.unresolved_leases), estimated_decision_cost_usd: estimatedCost,
      estimated_cost_per_committed_decision_usd: decisions ? estimatedCost / decisions : null,
      estimated_cost_per_native_completion_usd: completions ? estimatedCost / completions : null };
  });
  return { window_hours: 24, assignment: "fixed_soul_cohort", cohort_size: cohort.length,
    groups, observational_only: true, gameplay_certified: false,
    note: "Cohorts can differ in level, location, goals and exposure. A native receipt is required for completion; decision costs exclude other dialogue and JEV fallback calls." };
}
