import {describe,expect,test} from 'bun:test';
import {validateCoordinationAttack,summarizeCoordinationAttacks,coordinationAttackEvent} from './coordination-attack.ts';
import {digest} from './authority.ts';
import {summarizeGameplayCoverage} from './gameplay-coverage.ts';

const id='11111111-1111-4111-8111-111111111111',boot='22222222-2222-4222-8222-222222222222';
const snapshot=`${boot}:101:7:202:8:489:17:1:1:18446744073709551614:999:do attack my target`;
const w={format:'native-consented-target-damage-v1',decision_id:id,boot_id:boot,snapshot,
  character_guid:101,player_guid:202,native_generation:7,peer_native_generation:8,actor_generation:3,
  target_guid:'999',observed_at_ms:1000,started_at_ms:1200,expires_at_ms:46000,damage_at_ms:2500,
  health_before:100,health_after:90,damage:10,spell_id:0,cast_after_dispatch_ms:0,impact_elapsed_ms:1300,source:'native_weapon_health_loss'};
const q={decision_id:id,character_guid:101,player_guid:202,channel:'battleground',snapshot:'original-callout|'+snapshot,
  options:[{action:'coordinate'}]};
const row={decision_id:id,soul_id:1,character_guid:101,player_guid:202,state:'observed',created_ms:1100,deadline_ms:46000,
  request_json:q,request_hash:digest(q),snapshot_hash:digest(q.snapshot),projected:1,reassessed:1,
  result_json:{choice:'accept',action:'coordinate',dispatch_outcome:'issued',native_attack:w}};
const window={fromMs:100,toMs:6000,bootId:boot,cohort:Array.from({length:100},(_,i)=>i+1)};
const entry={format:'native-warsong-score-v1',boot_id:boot,actor_generation:3,native_generation:7,
  character_guid:101,instance_id:17,map_id:489,observed_at_ms:900,match_elapsed_ms:800,phase:'entered',
  match_in_progress:true,winner_pvp_team_id:null,damage_done:5,healing_done:0,killing_blows:0,evidence_source:'native_battleground_scoreboard'};
const bg={choice:'accept',action:'queue_warsong',dispatch:'issued',soul_id:1,character_guid:101,
  created_ms:500,request_snapshot:'7:101:0:15:0:0:1:0:0',instance_id:17,entered:1,completed:1,phase:'completed',
  native_entry_projected:1,native_terminal_reassessed:1,native_entry:entry,
  native_terminal:{...entry,phase:'completed',observed_at_ms:5500,match_elapsed_ms:5400,match_in_progress:false,
    winner_pvp_team_id:1,damage_done:100}};
const coverage=(r:any=row,b:any=bg)=>summarizeGameplayCoverage({window,duels:[],auctions:[],battlegrounds:[b],
  attackEvidence:summarizeCoordinationAttacks([r],window)}).battleground;
describe('native agreed attack witness',()=>{
  test('first actual health loss preserves exact target and raw group GUID',()=>{
    const receipt=validateCoordinationAttack(w,q,1100,46000,6000);
    expect(coordinationAttackEvent(1,receipt).payload).toMatchObject({group_guid:'18446744073709551614',agreed_action_observed:true});
    expect(summarizeCoordinationAttacks([row],window)).toMatchObject({native_target_impacts:1,grounded_action_links:1});
    expect(validateCoordinationAttack({...w,health_after:0,damage:100},q,1100,46000,6000).damage).toBe(100);
    expect(validateCoordinationAttack({...w,source:'native_new_spell_health_loss',spell_id:133,cast_after_dispatch_ms:500},q,1100,46000,6000).spell_id).toBe(133);
  });
  test.each([{decision_id:crypto.randomUUID()},{boot_id:crypto.randomUUID()},{native_generation:8},{peer_native_generation:9},
    {character_guid:102},{player_guid:203},{target_guid:'998'},{target_guid:999},{target_guid:'0999'},
    {observed_at_ms:1200},{started_at_ms:1000},{expires_at_ms:46001},{damage_at_ms:46000},{damage_at_ms:1200},
    {damage_at_ms:6001},{health_after:100},{damage:11},{damage:0},{spell_id:133},{cast_after_dispatch_ms:1},
    {source:'native_new_spell_health_loss'},{source:'native_new_spell_health_loss',spell_id:133,cast_after_dispatch_ms:1301},
    {impact_elapsed_ms:0},{impact_elapsed_ms:1200},{extra:'untrusted'}])('rejects noncausal or unbound witness %j',change=>{
    expect(()=>validateCoordinationAttack({...w,...change},q,1100,46000,6000)).toThrow();
  });
  test('bounded ingestion and immutable historical coverage are separate',()=>{
    expect(()=>validateCoordinationAttack(w,q,1100,46000,400000)).toThrow();
    expect(summarizeCoordinationAttacks([row],{...window,toMs:400000}).grounded_action_links).toBe(1);
  });
  test.each([{projected:0},{reassessed:0},{state:'ready'},{snapshot_hash:'wrong'},{request_hash:'wrong'},
    {character_guid:102},{player_guid:203},{soul_id:101},{result_json:{...row.result_json,choice:'decline'}},
    {result_json:{...row.result_json,dispatch_outcome:'rejected'}}])('requires original consent and own committed event %j',change=>{
    expect(summarizeCoordinationAttacks([{...row,...change}],window).grounded_action_links).toBe(0);
  });
  test('duplicate evidence cannot count',()=>expect(summarizeCoordinationAttacks([row,row],window).grounded_action_links).toBe(0));
  test('BG closes only the same participant match, impact and both own reassessments',()=>{
    expect(coverage()).toMatchObject({status:'native_lifecycle_observed',grounded_callout_matches:1,joined_reassessed_match_lifecycles:1,missing_witnesses:[]});
    expect(coverage({...row,reassessed:0}).status).toBe('coverage_gap');
    expect(coverage(row,{...bg,native_terminal_reassessed:0}).status).toBe('coverage_gap');
    expect(coverage(row,{...bg,native_entry_projected:0}).status).toBe('coverage_gap');
  });
  test.each([{boot_id:crypto.randomUUID()},{character_guid:102},{native_generation:8},{actor_generation:4},
    {instance_id:18},{observed_at_ms:1500,match_elapsed_ms:1400}])('rejects cross-match or late callout chain %j',change=>{
    const b={...bg,native_entry:{...entry,...change},native_terminal:{...bg.native_terminal,...change}};
    expect(coverage(row,b).status).toBe('coverage_gap');
  });
  test('pre-entry context and post-match damage cannot borrow the scoreboard',()=>{
    const b={...bg,native_entry:{...entry,observed_at_ms:1100}};
    expect(coverage(row,b).grounded_callout_matches).toBe(0);
    expect(coverage(row,{...bg,native_terminal:{...bg.native_terminal,observed_at_ms:2000}}).grounded_callout_matches).toBe(0);
    expect(coverage(row,{...bg,native_terminal:{...bg.native_terminal,damage_done:6}}).grounded_callout_matches).toBe(0);
  });
});
