import { Hono, type Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { pool } from "../db.ts";
import {QuestEvidenceSchema} from "../living-world/quest-evidence.ts";
import {payloadHash} from "../living-world/actions.ts";
import {readNativeObjective,readNativeActivity} from "../native-objective-reader.ts";
import {ProfessionPreferenceSchema} from "../living-world/profession-preferences.ts";
import {readDemandInspection} from '../living-world/demand-inspection.ts';
import {readPurchaseHistory} from '../living-world/purchase-memory.ts';
import {economicInspection} from '../living-world/economic-inspection.ts';
import {craftObligationColumns,craftObligationJoins} from '../living-world/craft-obligation-inspection.ts';
import {ProposalSchema} from '../living-world/commitments.ts';
import {inspectMeetingChoices} from '../living-world/meeting-choice-inspection.ts';
import {inspectAuthority} from '../soul-runtime/authority-inspector.ts';
import {inspectContinuousLife} from '../soul-runtime/continuous-life-inspector.ts';
import {inspectJudgments,inspectJudgmentOutcomes} from '../soul-runtime/judgment.ts';
import { coreSchemas, resolveCoreDialect } from "../core-dialect.ts";

function commitmentPurpose(row: RowDataPacket) {
  const proposal = ProposalSchema.safeParse(jsonObject(row.proposal_exact_text??row.proposal_json));
  if (!proposal.success || proposal.data.commitment_id !== row.commitment_id ||
      payloadHash(proposal.data) !== row.proposal_hash) return null;
  const kind = proposal.data.terms.kind;
  return {kind, source: "integrity_checked_agreement", gameplay_certified: false,
    outcome_scope: kind === "rendezvous" ? "Meeting only; delivery and payment require separate receipts."
      : kind === "material_trade" ? "Trade agreement; recorded state alone does not verify delivery or payment."
      : kind === "dungeon" || kind === "raid" ? "Run agreement; boss kills, contribution and loot require native evidence."
      : "Agreement only; recorded state does not certify gameplay results."};
}

function commitmentProgress(row: RowDataPacket) {
  if (!row.progress_json) return null;
  const parsed = QuestEvidenceSchema.safeParse(jsonObject(row.progress_json));
  if (!parsed.success || parsed.data.kind !== "progress" || parsed.data.commitment_id !== row.commitment_id
    || payloadHash(parsed.data) !== row.progress_hash) return null;
  const evidence = parsed.data;
  return {evidence_id: evidence.event_id, observed_ms: evidence.occurred_at_ms, quest_id: evidence.quest_id,
    source: "native_quest_credit", contribution_certified: false,
    participants: evidence.members.map(member => ({soul_id: member.soul_id, quest_status: member.quest_status,
      objective_counts: member.objective_counts ?? []}))};
}

interface CountRow extends RowDataPacket { event_type: string; count: number }
interface HourRow extends RowDataPacket { hour: string; count: number }
interface UsageRow extends RowDataPacket {
  input_tokens: number | string | null;
  output_tokens: number | string | null;
  estimated_cost_usd: number | string | null;
}
interface PopulationAggregateRow extends RowDataPacket {
  total_souls: number | string; online_bodies: number | string;
  simulated_count: number | string; embodied_count: number | string; hot_count: number | string;
  player_like_count: number | string; mixed_count: number | string; character_rp_count: number | string;
}
interface EvidenceRow extends RowDataPacket { scenario: string; status: string; evidence_note: string | null; verified_at: Date | string | null }
interface SoulRow extends RowDataPacket {
  id: number; name: string; spawn_zone: string; primary_goal: string | null;
  persona_json: unknown; program_json: unknown; compiled_at: Date | string | null;
  model: string | null; character_name: string | null; level: number | null;
  online: number | null; last_activity: Date | string | null;
  profile_mode: string | null; fictional_region: string | null; age_band: string | null;
  fictional_occupation: string | null; life_context: string | null; chat_style: string | null;
  rp_intensity: number | null; disclosure_label: string | null;
  population_tier: string | null; admission_reason: string | null; priority_score: number | null;
}
interface EventRow extends RowDataPacket {
  event_id: string; occurred_at: Date | string; event_type: string; source: string;
  soul_id: number | null; soul_name: string | null; player_present: number;
  correlation_id: string | null; summary: string; detail_json: unknown;
}

const SnapshotQuery = z.object({
  hours: z.coerce.number().int().min(1).max(168).default(24),
  limit: z.coerce.number().int().min(10).max(500).default(200),
});
const EvidenceSchema = z.object({
  scenario: z.enum(["cross_session_memory", "observation_callback", "natural_language_group", "lfg_dungeon_run", "opposite_personas"]),
  status: z.enum(["pending", "passed", "failed"]),
  evidence_note: z.string().trim().min(1).max(500),
});

function jsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {}
  }
  return {};
}

const SAFE_DETAIL_KEYS = new Set([
  "model", "tokens_in", "tokens_out", "memory_used", "proactive", "event_kind",
  "observers_notified", "objective_kind", "trigger", "intent", "completion",
  "outcome", "fallback", "member_count", "command", "in_lfg", "in_dungeon",
  "channel", "zone_id", "tier", "admission_reason", "priority_score",
  "estimated_cost_usd", "pricing_version",
  "mode", "status", "path", "latency_ms", "reasoning_latency_ms", "confidence", "error_code",
  "eligible", "agreement", "selected", "committed", "revise_probability", "reflect_probability",
  "speaker_kind", "reader_count", "actor_count", "map_id", "instance_id", "objective",
  "moved", "in_combat",
]);

function safeDetail(value: unknown): Record<string, string | number | boolean | null> {
  const result: Record<string, string | number | boolean | null> = {};
  for (const [key, item] of Object.entries(jsonObject(value))) {
    if (!SAFE_DETAIL_KEYS.has(key)) continue;
    if (item === undefined) continue;
    if (item === null || typeof item === "string" || typeof item === "number" || typeof item === "boolean") {
      result[key] = typeof item === "string" ? item.slice(0, 200) : item;
    }
  }
  return result;
}

function personaSummary(value: unknown): Record<string, string | number | boolean> {
  const persona = jsonObject(value);
  const result: Record<string, string | number | boolean> = {};
  for (const key of ["vibe", "temperament", "personality", "background", "occupation", "values", "fear", "ambition"]) {
    const item = persona[key];
    if (typeof item === "string" || typeof item === "number" || typeof item === "boolean") {
      result[key] = typeof item === "string" ? item.slice(0, 300) : item;
    }
  }
  return result;
}

function programSummary(value: unknown): Record<string, unknown> {
  const program = jsonObject(value);
  const dispositions = jsonObject(program.dispositions);
  const objective = jsonObject(program.objective);
  const strategies = jsonObject(program.pb_strategies);
  const strategyList = (value: unknown) => Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string").slice(0, 8)
    : [];
  return {
    objective: {
      kind: typeof objective.kind === "string" ? objective.kind : null,
      target_text: typeof objective.target_text === "string" ? objective.target_text.slice(0, 240) : null,
    },
    dispositions: Object.fromEntries(Object.entries(dispositions)
      .filter(([, item]) => ["string", "number", "boolean"].includes(typeof item)).slice(0, 12)),
    pb_strategies: {
      enable: strategyList(strategies.enable),
      disable: strategyList(strategies.disable),
    },
    reactions: Array.isArray(program.reactions) ? program.reactions.slice(0, 12) : [],
  };
}

function asset(path: string, contentType: string) {
  return async (c: Context) => c.body(
    await Bun.file(new URL(`../inspector/${path}`, import.meta.url)).text(),
    200,
    { "Content-Type": contentType, "Cache-Control": "no-store" },
  );
}

export function createInspectorRoute(getDb: () => Pick<Pool, "execute"> = pool,readObjective=readNativeObjective,readActivity=readNativeActivity) {
  const route = new Hono();
  route.get('/api/judgments', async c => c.json(await inspectJudgments(getDb())));
  route.get('/api/judgments/outcomes', async c => c.json(await inspectJudgmentOutcomes(getDb())));
  route.get('/api/authority/:soulId',zValidator('param',z.object({soulId:z.coerce.number().int().positive().safe()})),async c=>{
    c.header('Cache-Control','no-store');
    return c.json(await inspectAuthority(getDb(),c.req.valid('param').soulId));
  });
  route.get('/api/life/:soulId',zValidator('param',z.object({soulId:z.coerce.number().int().positive().safe()})),async c=>{
    c.header('Cache-Control','no-store');
    try{return c.json(await inspectContinuousLife(getDb(),c.req.valid('param').soulId));}
    catch{return c.json({available:false,reason:'unavailable'},503);}
  });
  route.get('/api/meeting-choices/:soulId',zValidator('param',z.object({soulId:z.coerce.number().int().positive().safe()})),async c=>{
    c.header('Cache-Control','no-store');
    try{return c.json(await inspectMeetingChoices(getDb(),c.req.valid('param').soulId));}
    catch{return c.json({available:false,reason:'unavailable'},503);}
  });
  route.get('/api/purchases/:soulId',zValidator('param',z.object({soulId:z.coerce.number().int().positive().safe()})),async c=>{
    c.header('Cache-Control','no-store');
    const soulId=c.req.valid('param').soulId;
    const history=await readPurchaseHistory(getDb(),soulId);
    return c.json({soul_id:soulId,...history,sample_limit:3,source:'settled_native_purchase_history',
      current_inventory_verified:false,completion_certified:false},history.available?200:503);
  });
  route.get('/api/item-demand/:soulId',zValidator('param',z.object({soulId:z.coerce.number().int().positive().safe()})),async c=>{
    c.header('Cache-Control','no-store');
    try{return c.json(await readDemandInspection(getDb(),c.req.valid('param').soulId));}
    catch{return c.json({available:false,reason:'unavailable'},503);}
  });
  route.get("/api/profession-preferences/:soulId",zValidator("param",z.object({soulId:z.coerce.number().int().positive().safe()})),async c=>{
    c.header("Cache-Control","no-store");
    const {soulId}=c.req.valid("param");
    try{
      const [rows]=await getDb().execute<RowDataPacket[]>(
        "SELECT version,skills_json,updated_ms FROM soul_profession_preference WHERE soul_id=? LIMIT 1",[soulId]);
      const row=rows[0];
      if(!row)return c.json({available:false,reason:"not_initialized"});
      const selected=ProfessionPreferenceSchema.shape.preferred_skills.parse(
        typeof row.skills_json==='string'?JSON.parse(row.skills_json):row.skills_json);
      const version=z.coerce.number().int().positive().safe().parse(row.version);
      const updated=z.coerce.number().int().positive().safe().max(Date.now()).parse(row.updated_ms);
      return c.json({available:true,soul_id:soulId,version,preferred_skills:selected,updated_ms:updated,
        source:"durable_preference",current_job_verified:false,completion_certified:false});
    }catch{return c.json({available:false,reason:"unavailable"},503);}
  });
  route.get("/api/native-activity/:soulId",zValidator("param",z.object({soulId:z.coerce.number().int().positive().safe()})),async c=>{
    c.header("Cache-Control","no-store");
    const {soulId}=c.req.valid("param");
    try{
      const [rows]=await getDb().execute<RowDataPacket[]>(`SELECT m.character_guid FROM soul_playerbot m
        JOIN ${coreSchemas().characters}.characters ch ON ch.guid=m.character_guid
        WHERE m.soul_id=? AND ch.online=1 LIMIT 1`,[soulId]);
      if(!rows[0])return c.json({available:false,reason:"unmapped_or_offline"},404);
      return c.json({soul_id:soulId,...await readActivity(Number(rows[0].character_guid))});
    }catch{return c.json({available:false,reason:"unavailable"},503);}
  });
  route.get("/api/native-objective/:soulId",zValidator("param",z.object({soulId:z.coerce.number().int().positive().safe()})),async c=>{
    c.header("Cache-Control","no-store");
    const {soulId}=c.req.valid("param");
    try{
      const [rows]=await getDb().execute<RowDataPacket[]>(`SELECT m.character_guid FROM soul_playerbot m
        JOIN ${coreSchemas().characters}.characters ch ON ch.guid=m.character_guid
        WHERE m.soul_id=? AND ch.online=1 LIMIT 1`,[soulId]);
      if(!rows[0])return c.json({available:false,reason:"unmapped_or_offline"},404);
      return c.json({soul_id:soulId,...await readObjective(Number(rows[0].character_guid))});
    }catch{return c.json({available:false,reason:"unavailable"},503);}
  });
  route.get("/", asset("index.html", "text/html; charset=utf-8"));
  route.get("/app.js", asset("app.js", "text/javascript; charset=utf-8"));
  route.get("/styles.css", asset("styles.css", "text/css; charset=utf-8"));

  // Operator-only projection, protected by the same global authentication as
  // snapshot. Never feed this cross-participant view into a soul's memory.
  route.get("/api/commitments", zValidator("query", SnapshotQuery), async (c) => {
    const { hours, limit } = c.req.valid("query");
    c.header("Cache-Control", "no-store");
    try {
      const [rows] = await getDb().execute<RowDataPacket[]>(
        `SELECT c.commitment_id, c.state, c.version, c.deadline_ms, c.updated_at, c.proposal_json, c.proposal_exact_text, c.proposal_hash,
                (SELECT COUNT(*) FROM soul_commitment_participant p WHERE p.commitment_id=c.commitment_id) participants,
                (SELECT COUNT(*) FROM soul_commitment_participant p WHERE p.commitment_id=c.commitment_id AND p.accepted=TRUE) accepted,
                (SELECT COUNT(*) FROM soul_commitment_participant p WHERE p.commitment_id=c.commitment_id AND p.reserved_soul_id IS NOT NULL) reserved,
                w.payload_json progress_json,w.payload_hash progress_hash,
                le.payload_json economy_json,le.payload_hash economy_hash,
                le.resulting_state economy_state,le.resulting_version economy_version,
                de.payload_json dispatch_json,de.payload_hash dispatch_hash,
                de.resulting_state dispatch_state,de.resulting_version dispatch_version,
                ${craftObligationColumns}
         FROM soul_commitment c
         LEFT JOIN soul_commitment_event le ON le.commitment_id=c.commitment_id AND le.resulting_version=c.version
         LEFT JOIN soul_commitment_event de ON de.commitment_id=c.commitment_id
           AND de.operation_id=COALESCE(JSON_UNQUOTE(JSON_EXTRACT(le.payload_json,'$.receipt.operation_id')),
             JSON_UNQUOTE(JSON_EXTRACT(le.payload_json,'$.operation_id')))
         ${craftObligationJoins('de')}
         LEFT JOIN soul_commitment_event e ON e.commitment_id=c.commitment_id AND e.resulting_version=(
           SELECT MAX(pe.resulting_version) FROM soul_commitment_event pe WHERE pe.commitment_id=c.commitment_id
           AND JSON_UNQUOTE(JSON_EXTRACT(pe.payload_json,'$.action'))='progress')
         LEFT JOIN soul_world_event w ON w.event_id=JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.evidence_id'))
         WHERE c.updated_at >= TIMESTAMPADD(HOUR, ?, NOW())
         ORDER BY c.updated_at DESC, c.commitment_id DESC LIMIT ${limit + 1}`, [-hours]);
      return c.json({
        available: true, window_hours: hours, limit, truncated: rows.length > limit,
        scope: "commitments updated in this window; bounded sample, not realm-wide completion rate",
        certification: "Recorded state is not proof of contribution, earned loot, or successful gameplay certification.",
        commitments: rows.slice(0, limit).map(row => ({
          id: row.commitment_id, state: row.state, version: Number(row.version),
          deadline_ms: Number(row.deadline_ms), updated_at: row.updated_at,
          participants: Number(row.participants), accepted_participants: Number(row.accepted),
          reserved_participants: Number(row.reserved),
          agreement: commitmentPurpose(row),
          progress: commitmentProgress(row),
          economy: economicInspection(row),
        })),
      });
    } catch {
      return c.json({available: false, error: "commitment_evidence_unavailable"}, 503);
    }
  });

  route.get("/api/snapshot", zValidator("query", SnapshotQuery), async (c) => {
    const { hours, limit } = c.req.valid("query");
    const db = getDb();
    const { schemas } = resolveCoreDialect();
    const [counts] = await db.execute<CountRow[]>(
      `SELECT event_type, COUNT(*) count FROM soul_activity_event
       WHERE occurred_at >= TIMESTAMPADD(HOUR, ?, NOW()) GROUP BY event_type ORDER BY event_type`, [-hours]);
    const [populationRows] = await db.execute<PopulationAggregateRow[]>(
      `SELECT COUNT(*) total_souls,
              SUM(CASE WHEN ch.online = 1 THEN 1 ELSE 0 END) online_bodies,
              SUM(CASE WHEN COALESCE(pop.tier, IF(ch.online=1,'embodied','simulated'))='simulated' THEN 1 ELSE 0 END) simulated_count,
              SUM(CASE WHEN COALESCE(pop.tier, IF(ch.online=1,'embodied','simulated'))='embodied' THEN 1 ELSE 0 END) embodied_count,
              SUM(CASE WHEN COALESCE(pop.tier, IF(ch.online=1,'embodied','simulated'))='hot' THEN 1 ELSE 0 END) hot_count,
              SUM(CASE WHEN spp.profile_mode='player_like' THEN 1 ELSE 0 END) player_like_count,
              SUM(CASE WHEN spp.profile_mode='mixed' THEN 1 ELSE 0 END) mixed_count,
              SUM(CASE WHEN spp.profile_mode='character_rp' THEN 1 ELSE 0 END) character_rp_count
       FROM soul s
       LEFT JOIN soul_playerbot map ON map.soul_id=s.id
       LEFT JOIN ${schemas.characters}.characters ch ON ch.guid=map.character_guid
       LEFT JOIN soul_population_state pop ON pop.soul_id=s.id
       LEFT JOIN soul_player_profile spp ON spp.soul_id=s.id`);
    const [souls] = await db.execute<SoulRow[]>(
      `SELECT s.id, s.name, s.spawn_zone, s.primary_goal, s.persona_json,
              spg.program_json, spg.compiled_at, spg.model,
              ch.name character_name, ch.level, ch.online, a.last_activity,
              spp.profile_mode, spp.fictional_region, spp.age_band, spp.fictional_occupation,
              spp.life_context, spp.chat_style, spp.rp_intensity, spp.disclosure_label,
              pop.tier population_tier, pop.admission_reason, pop.priority_score
       FROM soul s
       LEFT JOIN soul_program spg ON spg.soul_id = s.id
       LEFT JOIN soul_playerbot map ON map.soul_id = s.id
       LEFT JOIN ${schemas.characters}.characters ch ON ch.guid = map.character_guid
       LEFT JOIN soul_player_profile spp ON spp.soul_id = s.id
       LEFT JOIN soul_population_state pop ON pop.soul_id = s.id
       LEFT JOIN (
         SELECT soul_id, MAX(occurred_at) last_activity
         FROM soul_activity_event WHERE occurred_at >= TIMESTAMPADD(HOUR, ?, NOW())
         GROUP BY soul_id
       ) a ON a.soul_id = s.id
       ORDER BY COALESCE(a.last_activity, s.created_at) DESC LIMIT 200`, [-hours]);
    const [events] = await db.execute<EventRow[]>(
      `SELECT a.event_id, a.occurred_at, a.event_type, a.source, a.soul_id,
              s.name soul_name, a.player_present, a.correlation_id, a.summary, a.detail_json
       FROM soul_activity_event a LEFT JOIN soul s ON s.id = a.soul_id
       WHERE a.occurred_at >= TIMESTAMPADD(HOUR, ?, NOW())
       ORDER BY a.occurred_at DESC, a.id DESC LIMIT ${limit}`, [-hours]);
    const [hourly] = await db.execute<HourRow[]>(
      `SELECT DATE_FORMAT(occurred_at, '%Y-%m-%dT%H:00:00Z') hour, COUNT(*) count
       FROM soul_activity_event WHERE occurred_at >= TIMESTAMPADD(HOUR, ?, NOW())
       GROUP BY hour ORDER BY hour`, [-hours]);
    const [evidence] = await db.execute<EvidenceRow[]>(
      `SELECT scenario, status, evidence_note, verified_at FROM demo_acceptance_evidence ORDER BY scenario`);
    const [usage] = await db.execute<UsageRow[]>(
      `SELECT
         COALESCE(SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(detail_json, '$.tokens_in')) AS UNSIGNED)), 0) input_tokens,
         COALESCE(SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(detail_json, '$.tokens_out')) AS UNSIGNED)), 0) output_tokens,
         COALESCE(SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(detail_json, '$.estimated_cost_usd')) AS DECIMAL(16,8))), 0) estimated_cost_usd
       FROM soul_activity_event
       WHERE occurred_at >= TIMESTAMPADD(HOUR, ?, NOW())
         AND JSON_EXTRACT(detail_json, '$.tokens_in') IS NOT NULL`, [-hours]);
    const usageRow = usage[0];
    const population = populationRows[0];

    return c.json({
      generated_at: new Date().toISOString(), window_hours: hours,
      counts: Object.fromEntries(counts.map((row) => [row.event_type, Number(row.count)])),
      population: {
        total_souls: Number(population?.total_souls ?? 0),
        online_bodies: Number(population?.online_bodies ?? 0),
        tiers: {
          simulated: Number(population?.simulated_count ?? 0), embodied: Number(population?.embodied_count ?? 0),
          hot: Number(population?.hot_count ?? 0),
        },
        profiles: {
          player_like: Number(population?.player_like_count ?? 0), mixed: Number(population?.mixed_count ?? 0),
          character_rp: Number(population?.character_rp_count ?? 0),
        },
      },
      hourly: hourly.map((row) => ({ hour: row.hour, count: Number(row.count) })),
      evidence: evidence.map((row) => ({ ...row, evidence_note: row.evidence_note?.slice(0, 500) ?? null })),
      model_usage: {
        input_tokens: Number(usageRow?.input_tokens ?? 0),
        output_tokens: Number(usageRow?.output_tokens ?? 0),
        estimated_cost_usd: Number(usageRow?.estimated_cost_usd ?? 0),
        estimate_only: true,
      },
      souls: souls.map((row) => ({
        id: row.id, name: row.name, zone: row.spawn_zone, goal: row.primary_goal,
        character_name: row.character_name, level: row.level, online: row.online === 1,
        last_activity: row.last_activity, compiled_at: row.compiled_at, model: row.model,
        persona: personaSummary(row.persona_json), program: programSummary(row.program_json),
        player_profile: row.profile_mode ? {
          mode: row.profile_mode, fictional_region: row.fictional_region, age_band: row.age_band,
          fictional_occupation: row.fictional_occupation, life_context: row.life_context,
          chat_style: row.chat_style, rp_intensity: row.rp_intensity,
          disclosure: row.disclosure_label,
        } : null,
        population: {
          tier: row.population_tier ?? (row.online === 1 ? "embodied" : "simulated"),
          reason: row.admission_reason ?? "legacy_unclassified",
          priority: Number(row.priority_score ?? 0),
        },
      })),
      events: events.map((row) => ({
        id: row.event_id, occurred_at: row.occurred_at, type: row.event_type, source: row.source,
        soul_id: row.soul_id, soul_name: row.soul_name, player_present: row.player_present === 1,
        correlation_id: row.correlation_id, summary: row.summary.slice(0, 500), detail: safeDetail(row.detail_json),
      })),
    });
  });
  route.post("/api/evidence", zValidator("json", EvidenceSchema), async (c) => {
    const input = c.req.valid("json");
    await getDb().execute(
      `INSERT INTO demo_acceptance_evidence (scenario, status, evidence_note, verified_at)
       VALUES (?, ?, ?, IF(? = 'passed', NOW(3), NULL))
       ON DUPLICATE KEY UPDATE status=VALUES(status), evidence_note=VALUES(evidence_note),
         verified_at=VALUES(verified_at)`,
      [input.scenario, input.status, input.evidence_note, input.status],
    );
    return c.json({ ok: true, scenario: input.scenario, status: input.status });
  });
  return route;
}

export const inspectorRoute = createInspectorRoute();
