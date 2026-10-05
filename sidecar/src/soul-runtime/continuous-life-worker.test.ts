import "../test-env.ts";
import {expect,test} from "bun:test";
import {type Pool} from "mysql2/promise";
import {startContinuousLifeWorker} from "./continuous-life-route.ts";
import {ModelBudgetExceededError} from "../model-budget.ts";

async function harness(cohort: number[], run: (state: {
  timers: Array<{fn:()=>void;delay:number;cancelled:boolean}>;
  db:Pool;statements:Array<{sql:string;args:unknown[]}>;
})=>Promise<void>, connectionGate?:()=>Promise<unknown>) {
  const keys=['SOUL_JEV_MODE','SOUL_JEV_COHORT','CONTINUOUS_LIFE_WORKER_ENABLED'];
  const prior=keys.map(key=>process.env[key]);
  const oldSet=globalThis.setTimeout,oldClear=globalThis.clearTimeout;
  const timers:Array<{fn:()=>void;delay:number;cancelled:boolean}>=[],statements:Array<{sql:string;args:unknown[]}>=[];
  process.env.SOUL_JEV_MODE='hybrid';process.env.SOUL_JEV_COHORT=cohort.join(',');
  process.env.CONTINUOUS_LIFE_WORKER_ENABLED='1';
  globalThis.setTimeout=((fn:()=>void,delay:number)=>{
    const timer={fn,delay,cancelled:false};timers.push(timer);return timer;
  }) as never;
  globalThis.clearTimeout=((timer:{cancelled:boolean})=>{timer.cancelled=true}) as never;
  const connection={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},
    execute:async(sql:string,args:unknown[]=[])=>{
      statements.push({sql,args});
      return [sql.includes('SELECT boot_id FROM soul_native_runtime')
        ? [{boot_id:'00000000-0000-4000-8000-000000000001'}] : [],[]];
    }};
  const db={getConnection:async()=>{if(connectionGate)await connectionGate();return connection}} as unknown as Pool;
  try{await run({timers,db,statements});}
  finally{
    globalThis.setTimeout=oldSet;globalThis.clearTimeout=oldClear;
    keys.forEach((key,i)=>{if(prior[i]===undefined)delete process.env[key];else process.env[key]=prior[i]});
  }
}
const cohort=Array.from({length:100},(_,i)=>i+1);

test('four bounded cohort-only lanes progress while the single wider lane is waiting; stop fences all timers',async()=>{
  let connections=0,release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve});
  await harness(cohort,async({timers,db,statements})=>{
    const worker=startContinuousLifeWorker(()=>db,async()=>{throw new Error('no model call without a claim')});
    try{
      expect(timers).toHaveLength(5);
      for(const timer of [...timers])timer.fn();
      await Bun.sleep(1);
      expect(connections).toBe(5);
      const hints=statements.filter(row=>row.sql.includes('SELECT i.inbox_id,i.soul_id'));
      expect(hints).toHaveLength(4);
      for(const hint of hints){
        expect(hint.args).toEqual([...cohort,'00000000-0000-4000-8000-000000000001']);
        expect(hint.sql).toContain("e.source_identity='worldserver.quest'");
        expect(hint.sql).toContain("e.source_boot_id=?");
        expect(hint.sql).toContain('urgent.priority>i.priority');
      }
      worker!.stop();
      const count=timers.length;release();await Bun.sleep(1);
      expect(timers).toHaveLength(count);
      expect(timers.slice(5).every(timer=>timer.cancelled)).toBe(true);
    }finally{worker?.stop();release();}
  },async()=>{if(++connections===1)await gate});
});

test('partial or duplicate cohort configuration does not add lanes; requested lane count is capped',async()=>{
  for(const ids of [[1],Array(100).fill(1),cohort])await harness(ids,async({timers,db})=>{
    const worker=startContinuousLifeWorker(()=>db,undefined,{cohortLanes:100});
    expect(timers).toHaveLength(ids===cohort?5:1);worker!.stop();
    expect(timers.every(timer=>timer.cancelled)).toBe(true);
  });
});

test('each lane respects the shared budget UTC-day wait without repeated inference attempts',async()=>{
  await harness(cohort,async({timers,db})=>{
    const worker=startContinuousLifeWorker(()=>db);
    try{
      for(const timer of [...timers])timer.fn();await Bun.sleep(1);
      expect(timers).toHaveLength(10);
      const untilTomorrow=86400000-(Date.now()%86400000);
      expect(timers.slice(5).every(timer=>timer.delay>=untilTomorrow && timer.delay<=untilTomorrow+1100)).toBe(true);
    }finally{worker!.stop()}
  },async()=>{throw new ModelBudgetExceededError(10)});
});
