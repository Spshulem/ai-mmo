import {expect,test} from 'bun:test';
import {duelLifeEvent} from './duel-life.ts';
import {offeredLifeAdapters,lifeEventAdmission} from './continuous-life.ts';

const base={soulId:7,intentId:'00000000-0000-4000-8000-000000000007',playerGuid:80};
test('terminal duel receipt is self-only experience, not a native lease or a fresh duel permit',()=>{
 const event=duelLifeEvent({...base,state:'completed'},1000);
 expect(event.kind).toBe('duel.completed');
 expect(event.source).toEqual({kind:'system',identity:'authority.duel',boot_id:base.intentId});
 expect(event.actor_generation).toBeNull();expect(event.actor_soul_id).toBe(7);
 expect(event.audience).toBe('self');expect(event.payload.duel_intent_id).toBe(base.intentId);
 expect(event.payload.native_duel_completed).toBe(true);
 expect(event.payload.native_duel_end_observed).toBe(true);
 expect(event.payload.fresh_choice_required).toBe(true);
 expect(event.payload).not.toHaveProperty('winner');
 expect(event.payload).not.toHaveProperty('consent');
 expect(offeredLifeAdapters(event)).toEqual([]);
 expect(lifeEventAdmission(event).reviewWithinMs).toBe(30000);
});
test('interruption and uncertainty are not duel completion',()=>{
 const interrupted=duelLifeEvent({...base,state:'interrupted'},1000);
 const uncertain=duelLifeEvent({...base,state:'indeterminate'},1000);
 expect(interrupted.kind).toBe('duel.interrupted');
 expect(interrupted.payload.native_duel_completed).toBe(false);
 expect(interrupted.payload.native_duel_end_observed).toBe(true);
 expect(uncertain.kind).toBe('duel.attempt.failed');
 expect(uncertain.payload.native_duel_end_observed).toBe(false);
 expect(uncertain.payload.evidence_source).toBe('duel_adapter_indeterminate');
 expect(offeredLifeAdapters(uncertain)).toEqual([]);
});
