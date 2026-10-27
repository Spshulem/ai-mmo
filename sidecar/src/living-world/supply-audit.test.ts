import {expect,test} from 'bun:test';
import {auditSupply} from './supply-audit.ts';
function fixture(fresh=2,demands=0,fail=false){
 const queries:string[]=[];let released=false,rolled=false;
 const c={query:async(s:string)=>{queries.push(s);},execute:async(s:string,args:unknown[])=>{
  queries.push(s);expect(args.slice(0,2)).toEqual([7,8]);if(fail)throw Error('private database error');
  if(s.includes('fresh_online'))return [[{fresh_online:fresh}],[]];
  if(s.includes('active_demands'))return [[{active_demands:demands,units:demands*3}],[]];
  return [[{reserved_actors:1}],[]];
 },rollback:async()=>{rolled=true;},release:()=>{released=true;}};
 return {db:{getConnection:async()=>c} as never,queries,closed:()=>released&&rolled};
}
test('audit reports current scoped coverage, not native success',async()=>{
 for(const [fresh,demands,reason] of [[0,0,'no_fresh_actor_sessions'],[2,0,'no_current_demand'],[2,1,'requires_supply_and_native_outcome_verification']] as const){
  const f=fixture(fresh,demands);
  expect(await auditSupply(f.db,[7,8],100000)).toMatchObject({fresh_online:fresh,active_demands:demands,
   bottleneck:reason,delivery_verified:false,command_authorized:false});
  expect(f.closed()).toBe(true);expect(f.queries[1]).toContain('READ ONLY');
  expect(f.queries.some(s=>/INSERT|UPDATE|DELETE/.test(s))).toBe(false);
  expect(f.queries.find(s=>s.includes('active_demands'))).toContain('a.generation=d.generation');
 }
});
test('invalid scopes do not query and failed audits release the transaction',async()=>{
 const f=fixture();for(const ids of [[],[7,7],[0],Array.from({length:51},(_,i)=>i+1)])
  await expect(auditSupply(f.db,ids,100000)).rejects.toThrow();
 expect(f.queries).toHaveLength(0);
 const bad=fixture(0,0,true);await expect(auditSupply(bad.db,[7,8],100000)).rejects.toThrow();expect(bad.closed()).toBe(true);
});
