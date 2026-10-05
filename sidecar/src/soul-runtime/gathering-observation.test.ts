import {expect,test} from 'bun:test';
import {createContinuousLifeRoute,gatheringObservationCohort} from './continuous-life-route.ts';
import {gatheringExecutionBodies} from './gathering.ts';

test('gathering execution selector admits a bounded pilot, never an implicit cohort',()=>{
 expect([...gatheringExecutionBodies('101')]).toEqual([101]);
 expect(gatheringExecutionBodies(Array.from({length:100},(_,i)=>String(i+1)).join(',')).size).toBe(100);
 for(const value of ['', '101,101','101,','0','-1','4294967296',' 101',
   Array.from({length:101},(_,i)=>String(i+1)).join(',')])expect(gatheringExecutionBodies(value).size).toBe(0);
});

test('gathering claim cannot reach storage outside the body selector or hybrid cohort',async()=>{
 const keys=['SOUL_JEV_MODE','SOUL_JEV_COHORT','AI_MMO_SOUL_GATHERING_ENABLED','AI_MMO_SOUL_GATHERING_GUIDS'];
 const prior=keys.map(key=>process.env[key]);
 const request={soul_id:1,boot_id:'00000000-0000-4000-8000-000000000001',character_guid:101,actor_generation:2,
  gathering:{node_guid:9,spawn_id:15,entry:1731,map_id:0,phase_mask:1,actor_phase_mask:1,native_generation:7,
   skill_id:186,required_skill:1,skill_value:75,spell_id:2575,distance_yards:20,execution_available:true,
   inventory_capacity_verified:false,evidence_source:'native_gathering_node'}};
 try{
  process.env.SOUL_JEV_MODE='hybrid';process.env.SOUL_JEV_COHORT=Array.from({length:100},(_,i)=>i+1).join(',');
  process.env.AI_MMO_SOUL_GATHERING_ENABLED='1';
  const route=createContinuousLifeRoute(()=>{throw new Error('unselected claim reached storage')});
  for(const [selector,soul] of [['',1],['101,101',1],['102',1],['101',101]] as const){
   process.env.AI_MMO_SOUL_GATHERING_GUIDS=selector;
   const response=await route.request('/quest-executions/claim',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({...request,soul_id:soul})});
   expect(response.status).toBe(404);
  }
 }finally{keys.forEach((key,i)=>{if(prior[i]===undefined)delete process.env[key];else process.env[key]=prior[i]})}
});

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
