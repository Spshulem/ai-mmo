import '../test-env.ts';
import {expect,test} from 'bun:test';
import {chatSnapshot,validateChatDelivery,chatDeliveryEvent,summarizeChatDeliveries,inspectChatDeliveries,CHAT_DELIVERY_SQL} from './chat-delivery.ts';
import {AuthorityRequestSchema,digest} from './authority.ts';

function fixture(channel:'say'|'whisper'='whisper'){
  const o={format:'native-directed-chat-context-v1' as const,boot_id:crypto.randomUUID(),channel,
    snapshot:'',character_guid:101,native_generation:7,recipient_guid:202,recipient_native_generation:8,
    actor_generation:3,map_id:0,instance_id:0,phase_mask:1,recipient_map_id:0,recipient_instance_id:0,
    recipient_phase_mask:1,observed_at_ms:10000};
  o.snapshot=chatSnapshot(o);
  const q={decision_id:crypto.randomUUID(),character_guid:101,player_guid:202,channel,snapshot:'scope|'+o.snapshot,
    chat_observation:o,message:'private fixture request',context:'private fixture context',options:[]};
  const w={...o,format:'native-directed-chat-delivery-v1' as const,decision_id:q.decision_id,observed_at_ms:12000,
    evidence_source:(channel==='say'?'native_public_say_dispatch':'native_target_whisper_packet') as 'native_public_say_dispatch'|'native_target_whisper_packet',client_read_verified:false as const};
  const row={decision_id:q.decision_id,soul_id:1,character_guid:101,player_guid:202,state:'ready',request_json:q,
    snapshot_hash:digest(q.snapshot),result_json:{choice:'decline',action:null,say:'private fixture reply',
      delivery_outcome:'native_accepted',chat_native_delivery:w},created_ms:11000,projected:1,reassessed:0};
  const window={fromMs:9000,toMs:20000,bootId:o.boot_id,cohort:Array.from({length:100},(_,i)=>i+1)};
  return {o,q,w,row,window};
}
test('exact native whisper and public say are speech evidence, never client reads or action completion',()=>{
  for(const channel of ['whisper','say'] as const){
    const f=fixture(channel);
    expect(AuthorityRequestSchema.safeParse(f.q).success).toBe(true);
    expect(validateChatDelivery(f.w,f.q,11000,20000)).toEqual(f.w);
    const event=chatDeliveryEvent(1,f.w);
    expect(event.payload).toMatchObject({speech_dispatch_observed:true,client_read_verified:false,agreed_action_observed:false});
    expect(JSON.stringify(event)).not.toContain('private fixture');
    const result=summarizeChatDeliveries([f.row],f.window);
    expect(result.targeted_whisper_native_dispatches+result.public_say_native_dispatches).toBe(1);
    expect(result.own_committed_reassessments).toBe(0);
    expect(result.grounded_action_links).toBe(0);expect(result.lifecycle_certified).toBe(false);
    expect(JSON.stringify(result)).not.toContain('private fixture');
    f.row.reassessed=1;expect(summarizeChatDeliveries([f.row],f.window).own_committed_reassessments).toBe(1);
  }
});
test('reject stale, cross-body, cross-boot, changed recipient, phase, channel and expired speech',()=>{
  const changes=[{boot_id:crypto.randomUUID()},{character_guid:102},{native_generation:9},{recipient_guid:203},
    {recipient_native_generation:9},{actor_generation:4},{channel:'say'},{snapshot:'other'},
    {observed_at_ms:10999},{observed_at_ms:20001},{observed_at_ms:70000},{phase_mask:2},
    {decision_id:crypto.randomUUID()},{client_read_verified:true},{evidence_source:'native_public_say_dispatch'}];
  for(const change of changes){const f=fixture();expect(()=>validateChatDelivery({...f.w,...change},f.q,11000,20000)).toThrow();}
  const f=fixture('say');f.o.recipient_map_id=1;f.o.snapshot=chatSnapshot(f.o);
  Object.assign(f.w,{recipient_map_id:1,snapshot:f.o.snapshot});f.q.snapshot='scope|'+f.o.snapshot;
  expect(()=>validateChatDelivery(f.w,f.q,11000,20000)).toThrow();
  expect(()=>validateChatDelivery(f.w,{...f.q,chat_observation:undefined},11000,20000)).toThrow();
});
test('legacy transport acceptance, missing projection and corrupt history cannot become certified speech',()=>{
  const f=fixture();
  const legacy={...f.row,result_json:{delivery_outcome:'native_accepted'}};
  const result=summarizeChatDeliveries([legacy],f.window);
  expect(result.legacy_transport_reports).toBe(1);expect(result.targeted_whisper_native_dispatches).toBe(0);
  for(const change of [{projected:0},{state:'failed'},{snapshot_hash:'wrong'},{soul_id:101},
    {character_guid:102},{player_guid:203},{created_ms:8000},{request_json:'{bad'}]){
    expect(summarizeChatDeliveries([{...f.row,...change}],f.window).targeted_whisper_native_dispatches).toBe(0);
  }
  expect(summarizeChatDeliveries([f.row],{...f.window,bootId:crypto.randomUUID()}).targeted_whisper_native_dispatches).toBe(0);
  expect(summarizeChatDeliveries([f.row,f.row],f.window).targeted_whisper_native_dispatches).toBe(0);
  expect(summarizeChatDeliveries(Array(1001).fill(legacy),f.window).truncated).toBe(true);
  expect(CHAT_DELIVERY_SQL).toContain("r.state='committed'");expect(CHAT_DELIVERY_SQL).toContain("r.model='gpt-5.6-luna'");
  expect(CHAT_DELIVERY_SQL).toContain("JSON_QUOTE(e.event_id)");
});
test('inspectChatDeliveries excludes prior-boot deliveries from current-boot rejected_witnesses and preserves SQL truncation',async()=>{
  const current=fixture('whisper'),prior=fixture('say');
  current.row.reassessed=1;
  const db={query:async(sql:string)=>sql.includes("native_follow")?[[]]:[[current.row,prior.row]]} as any;
  const report=await inspectChatDeliveries(db,current.window);
  expect(report.targeted_whisper_native_dispatches).toBe(1);
  expect(report.public_say_native_dispatches).toBe(0);
  expect(report.rejected_witnesses).toBe(0);
  expect(report.truncated).toBe(false);
  const truncatedDb={query:async(sql:string)=>sql.includes("native_follow")?[[]]:[[current.row,...Array(1000).fill(prior.row)]]} as any;
  const truncatedReport=await inspectChatDeliveries(truncatedDb,current.window);
  expect(truncatedReport.truncated).toBe(true);
  expect(truncatedReport.lifecycle_certified).toBe(false);
});
