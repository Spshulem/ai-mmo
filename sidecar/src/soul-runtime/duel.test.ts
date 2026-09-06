import {expect,test} from 'bun:test';
import {createDuelRoute,duelTransition,duelReply} from './duel.ts';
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
 const rows=new Map<string,any>();const memories:unknown[][]=[];
 const conn={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},
  execute:async(sql:string,args:any[])=>{
   if(sql.includes('FROM soul_playerbot'))return [[{soul_id:7}],[]];
   if(sql.includes('WHERE intent_id=?')&&sql.startsWith('SELECT'))return [rows.has(args[0])?[rows.get(args[0])]:[],[]];
   if(sql.includes('WHERE soul_id=?'))return [[...rows.values()].filter(r=>r.soul_id===args[0]),[]];
   if(sql.startsWith('INSERT INTO soul_duel')){rows.set(args[0],{intent_id:args[0],soul_id:args[1],character_guid:args[2],player_guid:args[3],state:'claimed',expired:0});return [[],[]];}
   if(sql.startsWith('UPDATE soul_duel')){rows.get(args[1]).state=args[0];return [[],[]];}
   if(sql.startsWith('INSERT INTO memory')){memories.push(args);return [[],[]];}
   throw Error('unexpected query');
  }};
 const route=createDuelRoute((()=>({getConnection:async()=>conn})) as never,()=>true);
 const id={intent_id:'00000000-0000-4000-8000-000000000001',character_guid:70,player_guid:80};
 const post=async(path:string,body:unknown)=>route.request(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 expect(await (await post('/claim',id)).json()).toMatchObject({dispatch:true});
 expect(await (await post('/claim',id)).json()).toMatchObject({dispatch:false});
 expect((await post('/claim',{...id,player_guid:81})).status).toBe(409);
 expect(await (await post('/claim',{...id,intent_id:'00000000-0000-4000-8000-000000000002'})).json()).toMatchObject({dispatch:false});
 expect((await post('/receipt',{...id,character_guid:71,state:'requested'})).status).toBe(404);
 for(const state of ['completed','requested','started','completed','completed'])await post('/receipt',{...id,state});
 expect(memories.length).toBe(1);expect(memories[0]?.slice(0,2)).toEqual([80,7]);
 expect(rows.get(id.intent_id).state).toBe('completed');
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
