import { createHash } from "node:crypto";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { evaluateJev, JEV_MODEL, jevConfig } from "../jev.ts";
import { recordSoulActivity } from "../activity.ts";
import { modelUsageDetail } from "../model-usage.ts";
import { SoulLifeDecisionSchema, offeredLifeAdapters, type SoulLifeDecision } from "./continuous-life.ts";
import type { LifeClaim } from "./continuous-life-store.ts";
import type { AuthorityRequest, Choice } from "./authority.ts";
import { recoveryOpportunity } from "./recovery.ts";

export interface JudgmentInput<T> {
  soulId: number; decisionId: string; path: "life" | "authority";
  state: unknown; candidates: Record<string, { description: string; value: T | null }>;
  comparable(value: T): string | null;
}
export interface JudgmentObservation {
  mode: string; status: string; model: string; latency_ms: number;
  confidence: number | null; choice: string | null; revise_probability: number | null;
  reflect_probability: number | null; tokens_in: number; tokens_out: number;
  eligible: boolean; agreement: boolean | null; selected: boolean;
  error_code: string | null;
}

export async function judge<T>(input: JudgmentInput<T>, infer = evaluateJev, config = jevConfig()) {
  const enrolled = config.mode === "hybrid" && config.cohort.includes(input.soulId);
  const bucket = createHash("sha256").update(input.decisionId).digest().readUInt32BE(0) % 100;
  if (config.mode === "off" || (!enrolled && bucket >= config.samplePercent)) return null;
  const observation: JudgmentObservation = { mode: enrolled ? "hybrid" : "shadow", status: "error",
    model: JEV_MODEL, latency_ms: 0, confidence: null, choice: null, revise_probability: null,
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
    Object.assign(observation, { status: eligible ? "eligible" : "escalated", confidence: a.confidence,
      choice: a.choice, revise_probability: result.answers.revise.noul,
      reflect_probability: result.answers.reflect.noul, tokens_in: result.usage.input_tokens,
      tokens_out: result.usage.output_tokens, eligible, selected: enrolled && eligible });
    return { observation, value: enrolled && eligible ? value! : null };
  } catch (error) {
    // Never log upstream bodies, credentials, memories or raw model errors.
    const message = error instanceof Error ? error.message : "";
    observation.error_code = error && typeof error === "object" && "code" in error && error.code === "daily_model_budget_exhausted"
      ? "budget_exhausted" : /^jev_(key_unavailable|state_too_large|transport_failed|http_[0-9]{3}|invalid_distribution)$/.test(message)
        ? message : "invalid_or_failed_judgment";
    return { observation, value: null };
  } finally { observation.latency_ms = Math.round(performance.now() - started); }
}

export async function recordJudgment<T>(db: Pick<Pool, "execute">, input: JudgmentInput<T>,
  observation: JudgmentObservation, final: T | null, committed: boolean, reasoningLatencyMs: number) {
  observation.agreement = observation.choice === null || final === null ? null : input.comparable(final) === observation.choice;
  await recordSoulActivity(db, { eventType: "judgment.evaluated", source: "judgment", soulId: input.soulId,
    correlationId: input.decisionId, summary: "Typed judgment evaluated; gameplay requires native outcome evidence.",
    detail: { ...observation, ...modelUsageDetail(JEV_MODEL, observation.tokens_in, observation.tokens_out),
      path: input.path, committed, reasoning_latency_ms: reasoningLatencyMs } });
}

export function lifeJudgment(claim: LifeClaim, decisionId: string, activityId: string): JudgmentInput<SoulLifeDecision> | null {
  const { event, awareness } = claim;
  if (claim.expected_motivation_version === 0 || !awareness.motivation || awareness.self_assessment_required === true ||
      event.source.kind !== "native" || event.source.identity !== "worldserver.quest" || event.authority !== "observed" ||
      event.actor_soul_id !== event.soul_id || event.audience !== "self" ||
      !["quest.snapshot", "quest.accepted", "quest.completed", "quest.execution.failed", "recovery.completed", "recovery.failed"].includes(event.kind)) return null;
  const base = (disposition: SoulLifeDecision["disposition"]): SoulLifeDecision => ({ decision_id: decisionId, disposition,
    motivation: { change: "retain", evidence: [event.event_id] }, relationships: [], activity: null, speech: null,
    attention: { routine_event_kinds: [], review_after_ms: 60_000 },
    rationale: "Typed model selected a bounded candidate from current native evidence; motivation retained.", evidence: [event.event_id] });
  const candidates: JudgmentInput<SoulLifeDecision>["candidates"] = {
    reflect: { description: "Reflect on a new ambition, uncertain facts, relationships, speech, or any option absent from this list.", value: null },
  };
  if (awareness.current_activity) {
    candidates.continue = { description: "Continue the existing approved activity within its original scope and expiry.", value: base("continue") };
    candidates.cancel = { description: "Stop the current activity now and reconsider when new evidence arrives.", value: base("cancel") };
  } else candidates.wait = { description: "Decline the offered activities for now; retain motivations and wait for new evidence.", value: base("wait") };
  const targets = Array.isArray(event.payload.eligible_target_ids) ? event.payload.eligible_target_ids : [];
  const recovery = recoveryOpportunity(event);
  if (recovery && offeredLifeAdapters(event).includes("return_home")) {
    const value = base("commit");
    value.activity = { activity_id: activityId, adapter: "return_home",
      purpose: "Return to my home bind using my hearthstone, then reconsider my plans.",
      scope: { objective: "Leave this ungrouped instance using my own hearthstone once.",
        target_ids: [recovery.instance_id], participant_soul_ids: [], item_id: 6948, quantity: 1,
        max_price_copper: null, constraints: ["Recheck native safety, item readiness and exact instance before use."] },
      review_after_ms: 30_000, expires_after_ms: 60_000 };
    candidates.return_home = { description: "Use your ready hearthstone to return to your home bind. You are alone without a group in this dungeon instance. This leaves the instance, not completes it; decide what to do next after arrival. You may instead wait or reflect.",
      value: SoulLifeDecisionSchema.parse(value) };
  }
  const quests = Array.isArray(event.payload.eligible_quests) ? event.payload.eligible_quests : [];
  const exit = recoveryOpportunity(event, "leave_instance");
  if (exit?.exit && offeredLifeAdapters(event).includes("leave_instance")) {
    const value = base("commit");
    value.activity = { activity_id: activityId, adapter: "leave_instance",
      purpose: "Walk out of this ungrouped dungeon instance, then reconsider what to do.",
      scope: { objective: "Use the observed dungeon exit via normal pathfinding and doorway entry.",
        target_ids: [exit.instance_id, exit.exit.trigger_id], participant_soul_ids: [],
        item_id: null, quantity: null, max_price_copper: null, constraints: ["Only the observed exit; stop on danger, changed control, no progress or expiry."] },
      review_after_ms: 60_000, expires_after_ms: 300_000 };
    candidates.leave_instance = { description: `Walk to the observed exit, approximately ${Math.round(exit.exit.distance_yards)} yards away in a straight line. Native pathfinding will follow terrain; the route may fail. Leave the instance, not complete a dungeon. No hearthstone is required. Reconsider plans after arrival.`,
      value: SoulLifeDecisionSchema.parse(value) };
  }
  if (offeredLifeAdapters(event).includes("quest")) for (const quest of quests.slice(0, 20)) {
    if (!quest || typeof quest !== "object" || !Number.isInteger(quest.id) || !targets.includes(quest.id) ||
        typeof quest.title !== "string" || !quest.title.trim()) continue;
    const value = base("commit");
    const acquiring = quest.stage === "available_to_accept";
    const purpose = `${acquiring ? "Accept and attempt" : quest.stage === "ready_for_turn_in" ? "Turn in" : "Attempt"} ${quest.title}`.slice(0, 500);
    value.activity = { activity_id: activityId, adapter: "quest", purpose,
      scope: { objective: purpose, target_ids: [quest.id], participant_soul_ids: [],
        item_id: null, quantity: null, max_price_copper: null, constraints: [acquiring
          ? "Accept only this exact observed quest once; native eligibility and safety apply."
          : "Only this currently held quest; native eligibility and safety apply."] },
      review_after_ms: 60_000, expires_after_ms: 300_000 };
    candidates[`quest_${quest.id}`] = { description: `${purpose}. ${quest.stage === "ready_for_turn_in"
      ? "Objectives are complete in the persisted quest log; travel to the giver and collect the reward. The reward has not been observed."
      : quest.objectives ?? ""}`.slice(0, 320),
      value: SoulLifeDecisionSchema.parse(value) };
  }
  // Quest titles and objective text are already in offered actions. Repeating
  // all 20 full native quest records can exceed Jev's bounded request size.
  // Keep observed stage, difficulty and progress available to every question.
  const compactQuests = quests.slice(0, 20).filter(quest => quest && typeof quest === "object").map(quest => ({
    id: quest.id, stage: quest.stage, quest_level: quest.quest_level,
    minimum_reward_poi_distance_yards: quest.minimum_reward_poi_distance_yards,
    progress: Array.isArray(quest.progress) ? quest.progress.slice(0, 10).map((counter: {
      kind: unknown; slot: unknown; current: unknown; required: unknown;
    }) => ({
      kind: counter.kind, slot: counter.slot, current: counter.current, required: counter.required,
    })) : [],
  }));
  return { soulId: event.soul_id, decisionId, path: "life", state: {
    event: { ...event, payload: { ...event.payload, eligible_quests: compactQuests } }, awareness,
    character_state_semantics: "event.payload.character_state supplies persisted level and native class/race IDs, independent of personal identity and quest inventory. character_location is persisted position. Use level to compare quest difficulty; these facts do not prove gear, role, live readiness or route reachability. Null is unknown.",
    execution_history_semantics: "Past execution attempts, not permissions or a retry rule. Compare native outcomes and observed progress before choosing to retry. Null progress is unknown; expiry is not completion. reward_travel compares persisted same-map reward-POI distance lower bounds for reward-ready quests. A decrease may indicate travel, not a verified path, arrival or reward. Unchanged quest credit during reward travel does not prove the actor is stuck. Repeated attempts may be sensible when progress or conditions change." }, candidates,
    comparable: value => value.motivation.change !== "retain" || value.relationships.length || value.speech ? "reflect"
      : value.disposition === "commit" && value.activity?.adapter === "quest" && value.activity.scope.target_ids.length === 1
        ? `quest_${value.activity.scope.target_ids[0]}` : value.disposition === "commit" && value.activity?.adapter === "return_home"
          ? "return_home" : value.disposition === "commit" && value.activity?.adapter === "leave_instance"
            ? "leave_instance" : value.activity ? null : value.disposition };
}

export function authorityJudgment(q: AuthorityRequest, soulId: number, state: unknown): JudgmentInput<Choice> | null {
  // Human/group dialogue always retains the generative path. Activity decisions
  // emit no canned chat. Consent stays independent for every participant.
  if (q.channel !== "activity") return null;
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
  return { model: JEV_MODEL, mode: config.mode, sample_percent: config.samplePercent,
    cohort_size: config.cohort.length, window_hours: 24, groups: rows,
    comparison_is_ground_truth: false, gameplay_certified: false };
}
