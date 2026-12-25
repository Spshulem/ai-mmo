import {expect,test} from 'bun:test';
import {pvpLifeEvent} from './pvp-life.ts';
import {offeredLifeAdapters} from './continuous-life.ts';

const base={soulId:7,decisionId:'00000000-0000-4000-8000-000000000007',instanceId:17};
test('PvP entry is attributable self evidence, never completion or another activity permit',()=>{
  const event=pvpLifeEvent({...base,phase:'entered',source:'native_bg_snapshot'},1000);
  expect(event.source).toEqual({kind:'system',identity:'authority.pvp',boot_id:base.decisionId});
  expect(event.actor_generation).toBeNull();expect(event.actor_soul_id).toBe(7);
  expect(event.audience).toBe('self');expect(event.kind).toBe('pvp.entered');
  expect(event.payload.native_match_end_observed).toBe(false);
  expect(event.payload.persisted_match_receipt_verified).toBe(false);
  expect(offeredLifeAdapters(event)).toEqual([]);
});
test('live match-end observation and persisted participant receipt remain distinct',()=>{
  const observed=pvpLifeEvent({...base,phase:'completed',source:'native_bg_snapshot'},1000);
  const persisted=pvpLifeEvent({...base,phase:'completed',source:'native_pvpstats'},1000);
  expect(observed.payload.native_match_end_observed).toBe(true);
  expect(observed.payload.persisted_match_receipt_verified).toBe(false);
  expect(persisted.payload.persisted_match_receipt_verified).toBe(true);
  expect(persisted.payload.fresh_choice_required).toBe(true);
  expect(offeredLifeAdapters(persisted)).toEqual([]);
});
test('native idle without a completion receipt is a failed attempt, not a match result',()=>{
  const event=pvpLifeEvent({...base,instanceId:null,phase:'ended_unverified',source:'native_warsong_idle'},1000);
  expect(event.kind).toBe('pvp.attempt.failed');
  expect(event.payload.native_match_end_observed).toBe(false);
  expect(event.payload.persisted_match_receipt_verified).toBe(false);
  expect(event.payload.reason).toBe('native_idle_without_completion');
  expect(event.payload).not.toHaveProperty('winner');
});
