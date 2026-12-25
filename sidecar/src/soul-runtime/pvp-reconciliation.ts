import { z } from 'zod';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { resolveCoreDialect } from "../core-dialect.ts";

const MAX_LEVEL = resolveCoreDialect().maxLevel;

export type PvpCompletionVerifier=(db:Pick<PoolConnection,'execute'>,instanceId:number,characterGuid:number,enteredAt:string)=>Promise<boolean>;
export type PvpIdleOutcome={phase:'completed'|'ended_unverified';source:'native_pvpstats'|'native_warsong_idle';instanceId:number|null};

// Recovery observes the current body even after level/instance/activity changes.
// Queue admission still uses WARSONG_PILOT_SNAPSHOT, never this evidence schema.
const recoverySnapshot = z.string().max(160).regex(/^\d+:\d+:[01]:\d+:\d+:\d+:\d+:\d+:\d+$/)
  .refine(value => {
    const parts=value.split(':').map(Number);
    return parts.every((n,i)=>Number.isSafeInteger(n) && n>=0 && (i===0 || n<=0xffffffff)) &&
      parts[0]!>0 && parts[1]!>0 && parts[3]!>=1 && parts[3]!<=MAX_LEVEL &&
      ![30,489,529,566,607,628,559,562,572,617,618].includes(parts[4]!);
  });
// Accepted only from the authenticated native producer. The independent idle
// reader checks absence of a queue/match AND an empty native session packet queue.
export const PvpIdleSchema = z.object({
  character_guid: z.number().int().positive().max(0xffffffff),
  boot_id: z.string().uuid(),
  observed_ms: z.number().int().positive().safe(),
  snapshot: recoverySnapshot,
  source: z.literal('native_warsong_idle'),
}).strict().refine(q => Number(q.snapshot.split(':')[1]) === q.character_guid);

export async function reconcilePvpIdle(conn: PoolConnection, q: z.infer<typeof PvpIdleSchema>,
  onRetired: (soulId: number, decisionId: string, outcome:PvpIdleOutcome) => Promise<void>,
  completedPvp:PvpCompletionVerifier=async()=>false) {
  const [runtime] = await conn.execute<RowDataPacket[]>(
    'SELECT boot_id,started_ms,UNIX_TIMESTAMP(NOW(3))*1000 now_ms FROM soul_native_runtime WHERE singleton=1 FOR SHARE');
  const r = runtime[0];
  if (!r || r.boot_id !== q.boot_id || q.observed_ms < Number(r.started_ms) ||
      q.observed_ms > Number(r.now_ms) || Number(r.now_ms) - q.observed_ms > 15000)
    return { error: 'pvp_idle_evidence_stale' } as const;
  const [mapping] = await conn.execute<RowDataPacket[]>(
    'SELECT soul_id FROM soul_playerbot WHERE character_guid=? FOR UPDATE', [q.character_guid]);
  if (!mapping[0]) return { error: 'unmapped_soul' } as const;
  const [rows] = await conn.execute<RowDataPacket[]>(`SELECT decision_id,result_json,
    UNIX_TIMESTAMP(created_at)*1000 created_ms,UNIX_TIMESTAMP(deadline)*1000 deadline_ms,
    UNIX_TIMESTAMP(JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.pvp_observed_at')))*1000 entered_ms
    FROM soul_authority_decision WHERE soul_id=? AND character_guid=? AND player_guid=?
    AND JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.action'))='queue_warsong'
    AND (state='claimed' OR JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.dispatch_outcome')) IN ('issued','unknown'))
    AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.pvp_phase')),'') NOT IN ('completed','ended_unverified')
    FOR UPDATE`, [mapping[0].soul_id, q.character_guid, q.character_guid]);
  // Age alone never retires an attempt. Fresh idle evidence must follow both
  // creation and the last dispatch deadline by a full minute. A delayed proof
  // cannot retire a newly claimed attempt, including after a process restart.
  if (rows.some(row => Math.max(Number(row.created_ms), Number(row.deadline_ms)) > q.observed_ms - 60000))
    return { error: 'pvp_attempt_in_flight' } as const;
  let recovered=0;
  for (const row of rows) {
    const result=typeof row.result_json==='string'?JSON.parse(row.result_json):row.result_json;
    const instance=result?.pvp_instance,entered=result?.pvp_observed_at;
    // A restart can lose Lua's active table after entry or before WAIT_LEAVE is
    // seen. Only one unresolved attempt may consume this actor's bounded native
    // participant receipt. Multiple attempts are ambiguous, not multiple wins.
    const completed=rows.length===1 && result?.pvp_phase==='entered' &&
      ['issued','unknown'].includes(result.dispatch_outcome) &&
      Number.isSafeInteger(instance) && instance>0 && instance<=0xffffffff &&
      typeof entered==='string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?$/.test(entered) &&
      Number.isSafeInteger(Number(row.entered_ms)) && Number(row.entered_ms)>=Number(row.created_ms) &&
      Number(row.entered_ms)<=q.observed_ms &&
      await completedPvp(conn,instance,q.character_guid,entered);
    if(completed){
      await conn.execute(`UPDATE soul_authority_decision SET state='observed',result_json=JSON_SET(result_json,
        '$.pvp_phase','completed','$.pvp_completion_source','native_pvpstats',
        '$.pvp_idle_boot',?,'$.pvp_idle_observed_ms',?,'$.pvp_idle_snapshot',?) WHERE decision_id=?`,
        [q.boot_id,q.observed_ms,q.snapshot,row.decision_id]);
      await onRetired(Number(mapping[0].soul_id),String(row.decision_id),
        {phase:'completed',source:'native_pvpstats',instanceId:instance});
      recovered++;continue;
    }
    await conn.execute(`UPDATE soul_authority_decision SET state='observed',result_json=JSON_SET(result_json,
      '$.pvp_phase','ended_unverified','$.pvp_end_reason','native_idle_without_completion',
      '$.pvp_idle_boot',?,'$.pvp_idle_observed_ms',?,'$.pvp_idle_snapshot',?) WHERE decision_id=?`,
      [q.boot_id, q.observed_ms, q.snapshot, row.decision_id]);
    await onRetired(Number(mapping[0].soul_id), String(row.decision_id),
      {phase:'ended_unverified',source:'native_warsong_idle',instanceId:null});
  }
  return { reconciled: rows.length, match_receipts_recovered:recovered,
    completion_certified: false, fresh_choice_required: true } as const;
}
