import {expect,test} from 'bun:test';
import {createDuelRoute,duelTransition,duelReply} from './duel.ts';
function fixture(failInbox=false){
 const rows=new Map<string,any>(),memories:unknown[][]=[],events:any[]=[],inboxes:unknown[][]=[];
 let saved:any,commits=0,rollbacks=0,connections=0;
 const conn={beginTransaction:async()=>{saved={rows:[...rows].map(([id,row])=>[id,{...row}]),memories:memories.length,events:events.length,inboxes:inboxes.length};},
  commit:async()=>{commits++;},rollback:async()=>{rollbacks++;rows.clear();for(const [id,row] of saved.rows)rows.set(id,row);
   memories.length=saved.memories;events.length=saved.events;inboxes.length=saved.inboxes;},release:()=>{},
  execute:async(sql:string,args:any[])=>{
   if(sql.includes('FROM soul_playerbot'))return [[{soul_id:7}],[]];
   if(sql.includes('WHERE intent_id=?')&&sql.startsWith('SELECT'))return [rows.has(args[0])?[rows.get(args[0])]:[],[]];
   if(sql.startsWith('SELECT * FROM soul_duel')&&sql.includes('WHERE soul_id=?'))return [[...rows.values()].filter(r=>r.soul_id===args[0]),[]];
   if(sql.startsWith('INSERT INTO soul_duel')){rows.set(args[0],{intent_id:args[0],soul_id:args[1],character_guid:args[2],player_guid:args[3],state:'claimed',expired:0});return [[],[]];}
   if(sql.startsWith('UPDATE soul_duel')){rows.get(args[1]).state=args[0];return [[],[]];}
   if(sql.startsWith('INSERT INTO memory')){memories.push(args);return [[],[]];}
   if(sql.startsWith('SELECT id FROM soul'))return [[{id:7}],[]];
   if(sql.startsWith('INSERT IGNORE INTO soul_life_state'))return [[],[]];
   if(sql.startsWith('SELECT * FROM soul_life_state'))return [[{state_version:0,motivation_version:0,attention_version:0,active_activity_id:null}],[]];
   if(sql.startsWith('SELECT * FROM soul_life_event'))return [[],[]];
   if(sql.startsWith('INSERT INTO soul_life_event')){events.push({id:args[0],kind:args[5],payload:JSON.parse(args[14])});return [[],[]];}
   if(sql.startsWith('SELECT COALESCE(MAX(sequence_no)'))return [[{next_sequence:1}],[]];
   if(sql.startsWith('INSERT INTO soul_event_inbox')){if(failInbox)throw Error('inbox unavailable');inboxes.push(args);return [[],[]];}
   throw Error('unexpected query: '+sql);
  }};
 const route=createDuelRoute((()=>({getConnection:async()=>{connections++;return conn;}})) as never,()=>true);
 const post=async(path:string,body:unknown)=>route.request(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 return {rows,memories,events,inboxes,post,counts:()=>({commits,rollbacks,connections})};
}
const id={intent_id:'00000000-0000-4000-8000-000000000001',character_guid:70,player_guid:80};
test('only native evidence advances the commitment',()=>{
 expect(duelTransition('claimed','requested')).toBe('requested');
 expect(duelTransition('requested','started')).toBe('started');
 expect(duelTransition('started','completed')).toBe('completed');
 expect(duelTransition('claimed','completed')).toBe('claimed');
 expect(duelTransition('completed','requested')).toBe('completed');
 expect(duelTransition('claimed','indeterminate')).toBe('indeterminate');
 expect(duelTransition('indeterminate','started')).toBe('indeterminate');
});
test('HTTP claim is single-dispatch and terminal receipt projects one private episode',async()=>{
 const {rows,memories,events,inboxes,post,counts}=fixture();
 expect(await (await post('/claim',id)).json()).toMatchObject({dispatch:true});
 expect(await (await post('/claim',id)).json()).toMatchObject({dispatch:false});
 expect((await post('/claim',{...id,player_guid:81})).status).toBe(409);
 expect(await (await post('/claim',{...id,intent_id:'00000000-0000-4000-8000-000000000002'})).json()).toMatchObject({dispatch:false});
 expect((await post('/receipt',{...id,character_guid:71,state:'requested'})).status).toBe(404);
 for(const state of ['completed','requested','started','completed','completed'])await post('/receipt',{...id,state});
 expect(memories.length).toBe(1);expect(memories[0]?.slice(0,2)).toEqual([80,7]);
 expect(rows.get(id.intent_id).state).toBe('completed');
 expect(events.length).toBe(1);expect(events[0].kind).toBe('duel.completed');
 expect(inboxes.length).toBe(1);expect(inboxes[0]?.slice(0,2)).toEqual([7,events[0].id]);
 expect(counts().connections).toBe(10); // No nested connection for receipt projection.
});
test('terminal persistence and appraisal inbox roll back together when projection fails',async()=>{
 const {rows,memories,events,inboxes,post,counts}=fixture(true);
 await post('/claim',id);await post('/receipt',{...id,state:'requested'});await post('/receipt',{...id,state:'started'});
 expect((await post('/receipt',{...id,state:'completed'})).status).toBe(500);
 expect(rows.get(id.intent_id).state).toBe('started');
 expect(memories).toHaveLength(0);expect(events).toHaveLength(0);expect(inboxes).toHaveLength(0);
 expect(counts().rollbacks).toBe(1);
});
test('expired or interrupted duels reach appraisal without inventing completion',async()=>{
 for(const state of ['interrupted','indeterminate'] as const){
  const f=fixture();await f.post('/claim',id);
  if(state==='indeterminate')f.rows.get(id.intent_id).expired=1;
  await f.post('/receipt',{...id,state:state==='indeterminate'?'completed':state});
  await f.post('/receipt',{...id,state:'completed'});
  expect(f.events).toHaveLength(1);expect(f.inboxes).toHaveLength(1);
  expect(f.events[0].payload.native_duel_completed).toBe(false);
  expect(f.events[0].payload.native_duel_end_observed).toBe(state==='interrupted');
 }
});
test('disabled runtime and malformed intent cannot touch persistence',async()=>{
 const db=(()=>{throw Error('must not access DB');}) as never;
 expect((await createDuelRoute(db,()=>false).request('/claim',{method:'POST'})).status).toBe(503);
 expect((await createDuelRoute(db,()=>true).request('/claim',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status).toBe(400);
});
test('replies never invent travel, agreements or completion',()=>{
 expect(duelReply('claimed')).not.toMatch(/heading|gate|agreed|duel.s on/i);
 expect(duelReply('requested')).toContain('request');
 expect(duelReply('indeterminate')).toContain("couldn't confirm");
});
