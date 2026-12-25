import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { RecoveryObservationSchema } from './recovery.ts';
import { coreSchemas, type CoreDatabaseSchemas } from '../core-dialect.ts';

export function currentNativeBodySql(schemas: CoreDatabaseSchemas = coreSchemas()): string {
  return `SELECT p.character_guid,c.online,r.boot_id,r.started_ms,
  CAST(UNIX_TIMESTAMP(NOW(3))*1000 AS UNSIGNED) now_ms,
  e.actor_soul_id,e.actor_generation,e.source_boot_id,e.occurred_at_ms,e.observed_at_ms,e.payload_json
  FROM soul_playerbot p
  JOIN ${schemas.characters}.characters c ON c.guid=p.character_guid
  JOIN soul_native_runtime r ON r.singleton=1
  LEFT JOIN soul_life_event e ON e.event_id=(SELECT n.event_id FROM soul_life_event n
    WHERE n.source_kind='native' AND n.source_identity='worldserver.quest'
      AND n.source_boot_id=r.boot_id AND n.actor_soul_id=p.soul_id
      AND n.event_kind='quest.snapshot' AND n.audience='self' AND n.authority='observed'
    ORDER BY n.occurred_at_ms DESC,n.observed_at_ms DESC,n.event_id DESC LIMIT 1)
  WHERE p.soul_id=? AND p.character_guid=? LIMIT 1`;
}
export const CURRENT_NATIVE_BODY_SQL = currentNativeBodySql();

/** The legacy session publisher intentionally covers a different small cohort.
 * Use the continuous producer's latest native body epoch, never invent registry
 * rows or fall back to an older matching snapshot after a contradictory one.
 * This is evidence only: native callbacks still re-resolve exact live scope. */
export function currentNativeBody(row: Record<string, any> | undefined, soulId: number, body: number) {
  if (!row) return null;
  let payload: any;
  try { payload = typeof row.payload_json === 'string' ? JSON.parse(row.payload_json) : row.payload_json; }
  catch { return null; }
  const recovery = RecoveryObservationSchema.safeParse(payload?.recovery);
  const now = Number(row.now_ms), occurred = Number(row.occurred_at_ms), observed = Number(row.observed_at_ms);
  const generation = Number(row.actor_generation), started = Number(row.started_ms);
  if (![now, occurred, observed, generation, started].every(Number.isSafeInteger) ||
      !row.boot_id || row.boot_id !== row.source_boot_id || Number(row.character_guid) !== body ||
      Number(row.actor_soul_id) !== soulId || Number(row.online) !== 1 || generation < 0 ||
      started < 0 || occurred < started || occurred > observed || observed > now ||
      now - occurred > 120000 || now - observed > 120000 || !recovery.success ||
      recovery.data.generation !== generation || payload?.dungeon_observation?.character_guid !== body ||
      payload?.dungeon_observation?.actor_generation !== generation ||
      payload?.dungeon_observation?.native_generation !== recovery.data.native_generation) return null;
  return { boot_id: String(row.boot_id), started_ms: started, generation,
    native_generation: recovery.data.native_generation, online: 1, observed_ms: occurred, now_ms: now };
}

export async function readCurrentNativeBody(db: Pick<PoolConnection, 'execute'>, soulId: number, body: number) {
  const [rows] = await db.execute<RowDataPacket[]>(currentNativeBodySql(), [soulId, body]);
  return currentNativeBody(rows[0], soulId, body);
}
