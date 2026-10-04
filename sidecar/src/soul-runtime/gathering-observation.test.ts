import {expect,test} from 'bun:test';
import {gatheringObservationCohort} from './continuous-life-route.ts';

test('native gathering probes require exactly the distinct 100-soul hybrid cohort',()=>{
 const cohort=Array.from({length:100},(_,i)=>i+1);
 const enabled=gatheringObservationCohort({mode:'hybrid',cohort});
 expect(enabled.size).toBe(100);expect(enabled.has(1)).toBe(true);expect(enabled.has(100)).toBe(true);
 expect(enabled.has(101)).toBe(false);
 for(const mode of ['off','shadow'])expect(gatheringObservationCohort({mode,cohort}).size).toBe(0);
 expect(gatheringObservationCohort({mode:'hybrid',cohort:cohort.slice(1)}).size).toBe(0);
 expect(gatheringObservationCohort({mode:'hybrid',cohort:[...cohort,101]}).size).toBe(0);
 expect(gatheringObservationCohort({mode:'hybrid',cohort:[...cohort.slice(1),100]}).size).toBe(0);
});
