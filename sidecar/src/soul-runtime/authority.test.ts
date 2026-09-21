import '../test-env.ts';
import { test, expect } from 'bun:test';
import { AuthorityRequestSchema, validateChoice, digest, claimable } from './authority.ts';

const options=[{action:'duel' as const,description:'Challenge this player here'}];
test('tactical consent is group-scoped and cannot accept an unoffered action',()=>{
  const q={decision_id:'00000000-0000-4000-8000-000000000001',character_guid:10,player_guid:20,
    channel:'party',message:'go to the node?',snapshot:'native-group-and-target',context:'',
    options:[{action:'coordinate',description:'One exact observed native tactical proposal'}]};
  for(const channel of ['party','raid','battleground'])expect(AuthorityRequestSchema.safeParse({...q,channel}).success).toBe(true);
  for(const channel of ['whisper','say','activity'])expect(AuthorityRequestSchema.safeParse({...q,channel}).success).toBe(false);
  expect(()=>validateChoice({choice:'accept',action:'coordinate',say:'I can try',reason:'my choice'},[])).toThrow();
});
test('Warsong is an owner-scoped activity choice, never an executable chat command',()=>{
  const q={decision_id:'00000000-0000-4000-8000-000000000001',character_guid:10,player_guid:10,
    channel:'activity',message:'One Warsong opportunity',snapshot:'session:1|level:55',context:'',
    options:[{action:'queue_warsong',description:'Attempt one solo queue'}]};
  expect(AuthorityRequestSchema.safeParse(q).success).toBe(true);
  expect(AuthorityRequestSchema.safeParse({...q,channel:'party'}).success).toBe(false);
  expect(AuthorityRequestSchema.safeParse({...q,player_guid:20}).success).toBe(false);
  expect(()=>validateChoice({choice:'decline',action:'queue_warsong',say:'no',reason:'busy'},q.options as never)).toThrow();
});
test('auction decisions require an owner-scoped native activity',()=>{
  const q={decision_id:'00000000-0000-4000-8000-000000000001',character_guid:10,player_guid:10,
    channel:'activity',message:'Earned-loot opportunity',snapshot:'stack:7|count:3',context:'',
    options:[{action:'list_auction',description:'List this exact stack at the bound quote'}]};
  expect(AuthorityRequestSchema.safeParse(q).success).toBe(true);
  expect(AuthorityRequestSchema.safeParse({...q,player_guid:11}).success).toBe(false);
  expect(AuthorityRequestSchema.safeParse({...q,channel:'whisper'}).success).toBe(false);
  expect(AuthorityRequestSchema.safeParse({...q,options}).success).toBe(false);
});
test('refusals, clarifications and continuations cannot carry actions',()=>{
  for(const choice of ['decline','clarify','continue']){
    expect(()=>validateChoice({choice,action:'duel',say:'no',reason:'busy'},options)).toThrow();
    expect(validateChoice({choice,action:null,say:'no',reason:'busy'},options).action).toBeNull();
  }
});
test('model cannot introduce a capability, command, or empty acceptance',()=>{
  for(const action of ['invite','do attack','buy',null])
    expect(()=>validateChoice({choice:'accept',action,say:'sure',reason:'available'},options)).toThrow();
  expect(validateChoice({choice:'accept',action:'duel',say:'sure',reason:'available'},options).action).toBe('duel');
});
test('snapshot and request hashes are insensitive to object property ordering, not content',()=>{
  expect(digest({a:1,b:{c:2,d:3}})).toBe(digest({b:{d:3,c:2},a:1}));
  expect(digest({a:1})).not.toBe(digest({a:2}));
});
test('single-use claims bind actor, peer, exact snapshot and expiry',()=>{
  const req={snapshot:'boot:1|alive|group:3',character_guid:10,player_guid:20};
  const row={...req,state:'ready',expired:0,snapshot_hash:digest(req.snapshot)};
  expect(claimable(row,req)).toBe(true);
  for(let i=0;i<100;i++){
    expect(claimable({...row,state:'claimed'},req)).toBe(false);
    expect(claimable({...row,expired:1},req)).toBe(false);
    expect(claimable(row,{...req,snapshot:req.snapshot+i})).toBe(false);
    expect(claimable(row,{...req,character_guid:11+i})).toBe(false);
    expect(claimable(row,{...req,player_guid:21+i})).toBe(false);
  }
});
test('request envelope rejects duplicate or unbounded options',()=>{
  const q={decision_id:'00000000-0000-4000-8000-000000000001',character_guid:10,player_guid:20,
    channel:'whisper',message:'duel?',snapshot:'alive',context:'',options};
  expect(AuthorityRequestSchema.safeParse(q).success).toBe(true);
  expect(AuthorityRequestSchema.safeParse({...q,options:[...options,...options]}).success).toBe(false);
  expect(AuthorityRequestSchema.safeParse({...q,message:'x'.repeat(501)}).success).toBe(false);
});
