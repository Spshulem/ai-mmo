import { z } from 'zod';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

// Accepted only from the authenticated native producer. The opportunity reader
// checks absence of a queue/match AND an empty native session packet queue.
export const PvpIdleSchema = z.object({
  character_guid: z.number().int().positive().max(0xffffffff),
  boot_id: z.string().uuid(),
  observed_ms: z.number().int().positive().safe(),
  snapshot: z.string().regex(/^\d+:\d+:[01]:5\d:\d+:0:\d+:\d+:\d+$/),
  source: z.literal('native_warsong_idle'),
}).strict().refine(q => Number(q.snapshot.split(':')[1]) === q.character_guid);

export async function reconcilePvpIdle(conn: PoolConnection, q: z.infer<typeof PvpIdleSchema>,
  onRetired: (soulId: number, decisionId: string) => Promise<void>) {
  const [runtime] = await conn.execute<RowDataPacket[]>(
    'SELECT boot_id,started_ms,UNIX_TIMESTAMP(NOW(3))*1000 now_ms FROM soul_native_runtime WHERE singleton=1 FOR SHARE');
  const r = runtime[0];
  if (!r || r.boot_id !== q.boot_id || q.observed_ms < Number(r.started_ms) ||
      q.observed_ms > Number(r.now_ms) || Number(r.now_ms) - q.observed_ms > 15000)
    return { error: 'pvp_idle_evidence_stale' } as const;
  const [mapping] = await conn.execute<RowDataPacket[]>(
    'SELECT soul_id FROM soul_playerbot WHERE character_guid=? FOR UPDATE', [q.character_guid]);
  if (!mapping[0]) return { error: 'unmapped_soul' } as const;
  const [rows] = await conn.execute<RowDataPacket[]>(`SELECT decision_id,
    UNIX_TIMESTAMP(created_at)*1000 created_ms,UNIX_TIMESTAMP(deadline)*1000 deadline_ms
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
  for (const row of rows) {
    await conn.execute(`UPDATE soul_authority_decision SET state='observed',result_json=JSON_SET(result_json,
      '$.pvp_phase','ended_unverified','$.pvp_end_reason','native_idle_without_completion',
      '$.pvp_idle_boot',?,'$.pvp_idle_observed_ms',?,'$.pvp_idle_snapshot',?) WHERE decision_id=?`,
      [q.boot_id, q.observed_ms, q.snapshot, row.decision_id]);
    await onRetired(Number(mapping[0].soul_id), String(row.decision_id));
  }
  return { reconciled: rows.length, completion_certified: false, fresh_choice_required: true } as const;
}
