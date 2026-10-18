import {describe,expect,test} from 'bun:test';
import {validateCoordinationFollow,summarizeCoordinationFollows,coordinationFollowEvent} from './coordination-follow.ts';
import {digest} from './authority.ts';

const id='11111111-1111-4111-8111-111111111111',boot='22222222-2222-4222-8222-222222222222';
const snapshot=`${boot}:101:7:202:8:0:0:1:1:18446744073709551614:202:do follow`;
const w={format:'native-consented-follow-arrival-v1',decision_id:id,boot_id:boot,snapshot,
  character_guid:101,player_guid:202,native_generation:7,peer_native_generation:8,actor_generation:3,
  target_guid:'202',observed_at_ms:1000,started_at_ms:1200,expires_at_ms:46000,arrived_at_ms:2500,
  initial_distance:20,final_distance:9,actor_displacement:11,spline_id:900};
const q={decision_id:id,character_guid:101,player_guid:202,channel:'party',snapshot:'original-callout|'+snapshot,
  options:[{action:'coordinate'}]};
const row={decision_id:id,soul_id:1,character_guid:101,player_guid:202,state:'observed',created_ms:1100,deadline_ms:46000,
  request_json:q,snapshot_hash:digest(q.snapshot),projected:1,reassessed:1,
  result_json:{choice:'accept',action:'coordinate',dispatch_outcome:'issued',native_follow:w}};
const window={fromMs:1000,toMs:6000,bootId:boot,cohort:[1]};
describe('native agreed follow arrival',()=>{
  test('joins exact original consent, claim, scope and own event without rounding raw group GUID',()=>{
    const receipt=validateCoordinationFollow(w,q,1100,46000,6000);
    expect(coordinationFollowEvent(1,receipt).payload).toMatchObject({group_guid:'18446744073709551614',agreed_action_observed:true});
    expect(summarizeCoordinationFollows([row],window)).toMatchObject({native_follow_arrivals:1,grounded_action_links:1,
      battle_match_join_certified:false,attack_damage_certified:false});
  });
  test.each([
    {decision_id:crypto.randomUUID()},{boot_id:crypto.randomUUID()},{native_generation:8},{peer_native_generation:9},
    {character_guid:102},{player_guid:203},{target_guid:'203'},{target_guid:202},{target_guid:'0202'},
    {observed_at_ms:1200},{started_at_ms:1000},{expires_at_ms:46001},{arrived_at_ms:46000},
    {arrived_at_ms:1200},{arrived_at_ms:6001},{initial_distance:10},{final_distance:11},{actor_displacement:0},
    {spline_id:0},{extra:'untrusted'},
  ])('rejects changed or nonphysical witness %j',change=>{
    expect(()=>validateCoordinationFollow({...w,...change},q,1100,46000,6000)).toThrow();
  });
  test('stale ingestion is refused but immutable historical coverage survives',()=>{
    expect(()=>validateCoordinationFollow(w,q,1100,46000,400000)).toThrow();
    expect(summarizeCoordinationFollows([row],{...window,toMs:400000}).grounded_action_links).toBe(1);
  });
  test.each([{projected:0},{reassessed:0},{state:'ready'},{snapshot_hash:'wrong'},{character_guid:102},
    {player_guid:203},{soul_id:2},{result_json:{...row.result_json,choice:'decline'}},
    {result_json:{...row.result_json,dispatch_outcome:'rejected'}}])('does not certify incomplete attribution %j',change=>{
    expect(summarizeCoordinationFollows([{...row,...change}],window).grounded_action_links).toBe(0);
  });
  test('duplicate rows, wrong boot and future arrivals cannot count',()=>{
    expect(summarizeCoordinationFollows([row,row],window).grounded_action_links).toBe(0);
    expect(summarizeCoordinationFollows([row],{...window,bootId:crypto.randomUUID()}).grounded_action_links).toBe(0);
    expect(summarizeCoordinationFollows([row],{...window,toMs:2000}).grounded_action_links).toBe(0);
  });
});
