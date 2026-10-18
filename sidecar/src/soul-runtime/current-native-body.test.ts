import { expect, test } from 'bun:test';
import { CURRENT_NATIVE_BODY_SQL, currentNativeBody, readCurrentNativeBody } from './current-native-body.ts';

function row() {
  return { character_guid: 101, online: 1, boot_id: 'boot', started_ms: 1000, now_ms: 10000,
    actor_soul_id: 1, actor_generation: 3, source_boot_id: 'boot', occurred_at_ms: 9000, observed_at_ms: 9500,
    payload_json: { recovery: { map_id: 0, instance_id: 0, generation: 3, native_generation: 7,
      home_map_id: 0, in_dungeon: false, grouped: false, can_return_home: true, at_home: true },
      dungeon_observation: { character_guid: 101, actor_generation: 3, native_generation: 7 } } };
}

test('fresh continuous native body does not require or manufacture a legacy registry row', async () => {
  const calls: any[] = [];
  const db = { execute: async (...args: any[]) => { calls.push(args); return [[row()]]; } };
  expect(await readCurrentNativeBody(db as any, 1, 101)).toEqual({ boot_id: 'boot', started_ms: 1000,
    generation: 3, native_generation: 7, online: 1, observed_ms: 9000, now_ms: 10000 });
  expect(calls).toEqual([[CURRENT_NATIVE_BODY_SQL, [1, 101]]]);
  expect(CURRENT_NATIVE_BODY_SQL).not.toContain('soul_native_actor_session');
  expect(CURRENT_NATIVE_BODY_SQL).toContain('acore_characters.characters');
  expect(CURRENT_NATIVE_BODY_SQL).toContain("n.authority='observed'");
  expect(CURRENT_NATIVE_BODY_SQL).toContain('ORDER BY n.occurred_at_ms DESC,n.observed_at_ms DESC,n.event_id DESC LIMIT 1');
});

test('missing body, stale/future evidence, offline actor, wrong boot or mapping fail closed', () => {
  expect(currentNativeBody(undefined, 1, 101)).toBeNull();
  for (const change of [{ online: 0 }, { character_guid: 102 }, { actor_soul_id: 2 },
    { source_boot_id: 'prior' }, { observed_at_ms: 10001 }, { occurred_at_ms: 9600 },
    { started_ms: 9100 }, { now_ms: 130001 }, { actor_generation: 4 },
    { payload_json: null }, { payload_json: '{broken' }, { occurred_at_ms: null }])
    expect(currentNativeBody({ ...row(), ...change }, 1, 101)).toBeNull();
});

test('latest contradictory body or native epoch cannot inherit older authority', () => {
  for (const field of ['character_guid', 'actor_generation', 'native_generation']) {
    const r = row(); (r.payload_json.dungeon_observation as any)[field]++;
    expect(currentNativeBody(r, 1, 101)).toBeNull();
  }
  const r = row(); r.payload_json.recovery.native_generation++;
  expect(currentNativeBody(r, 1, 101)).toBeNull();
});

test('JSON persistence preserves exact generations and the original freshness bound', () => {
  const r = { ...row(), payload_json: JSON.stringify(row().payload_json), now_ms: 129000 };
  expect(currentNativeBody(r, 1, 101)?.generation).toBe(3);
  expect(currentNativeBody({ ...r, now_ms: 129001 }, 1, 101)).toBeNull();
});
