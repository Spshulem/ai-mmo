local operation='11111111-1111-4111-8111-111111111111'
local event='22222222-2222-4222-8222-222222222222'
local dynamic=arg and arg[1]=='discovered'
local dynamicEnabled=true
local function publish(...)local f=AI_MMO.rendezvous_offers;return (dynamic and f.publishDiscovered or f.publish)(...)end
local originalOpen=io.open
io.open=function(path,mode)
 if path=='/proc/sys/kernel/random/uuid'then return {read=function()return event end,close=function()end}end
 return originalOpen(path,mode)
end
os.getenv=function(key)
 if key=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED'then return '1'end
 if key=='AI_MMO_RENDEZVOUS_TRIAL_ID'then return dynamic and 'unrelated-legacy-trial' or operation end
 if key=='AI_MMO_DYNAMIC_MEETINGS_ENABLED'then return dynamicEnabled and '1' or '0'end
end
os.time=function()return 10 end
local first={GetGUIDLow=function()return 70 end};local second={GetGUIDLow=function()return 80 end}
local terms,sample,timers,requests,outcomes,generation
local function reset()
 timers,requests,outcomes,generation={},{},{},1
 terms={kind='rendezvous',supplier_soul_id=7,recipient_soul_id=8,craft_operation_id=operation,demand_id=event,item_id=123,count=1,
  meeting={spawn_id=30,map_id=0,phase_mask=1,x=10,y=20,z=30}}
 sample={operation_id=operation,character_guid=70,observed_ms=10000,eligible=true,attempted=false,
  position={map_id=0,phase_mask=1,x=1,y=2,z=3},meeting={spawn_id=30,map_id=0,phase_mask=1,x=10,y=20,z=30}}
 first.ReadRendezvousReadiness=function()return sample end
 for _,p in ipairs({first,second})do
  p.GetMapId=function()return sample.position.map_id end
  p.GetPhaseMask=function()return sample.position.phase_mask end
  p.GetX=function()return sample.position.x end;p.GetY=function()return sample.position.y end;p.GetZ=function()return sample.position.z end
 end
 second.ReadRendezvousReadiness=function()sample.character_guid=80;return sample end
 CreateLuaEvent=function(fn)timers[#timers+1]=fn;return #timers end
 AI_MMO={native_sessions={ready=true,boot_id=operation,confirmed=function()return true end,enrolled=function()return true end,generation=function()return generation end},
  chat_runtime={actor_kind=function()return 'playerbot'end},cached_playerbot_soul=function(p)return p==first and 7 or 8 end,
  sidecar_post_async=function(path,body,_,cb)requests[#requests+1]={path=path,body=body,cb=cb};return true end}
 assert(loadfile('lua/scripts/25_production_json.lua'))();assert(loadfile('lua/scripts/30_rendezvous_offers.lua'))()
end
local function start(decision)
 return publish(first,second,operation,operation,terms,decision or 'meet',function(v,id)outcomes[#outcomes+1]={v,id}end)
end
reset();assert(start());assert(not start());assert(#requests==1)
local r=requests[1];assert(r.path==(dynamic and '/living-world/native/meeting-rendezvous/evidence' or '/living-world/native/rendezvous/evidence') and r.body.actor.soul_id==7 and r.body.peer.soul_id==8)
terms.count=9;sample.position.x=999;sample.meeting.x=999
assert(r.body.terms.count==1 and r.body.position.x==1 and r.body.terms.meeting.x==10)
r.cb(200,'{"duplicate":false,"command_authorized":false}');timers[1]()
assert(#outcomes==1 and outcomes[1][1]=='offer_recorded' and outcomes[1][2]==event)
reset();assert(start('decline') and #requests==1 and requests[1].body.decision=='decline')
reset();sample.eligible=false;assert(start('decline') and requests[1].body.eligible==false)
reset();first.ReadRendezvousReadiness=function()error('travel unavailable')end
sample.position.map_id=571;assert(start('decline') and requests[1].body.position.map_id==571)
assert(requests[1].body.eligible==false and requests[1].body.meeting==nil)
reset();first.GetX=function()return 0/0 end;assert(not start('decline') and #requests==0)
reset();assert(not start('maybe') and #requests==0)
reset();sample.eligible=false;assert(not start() and #requests==0)
reset();sample.attempted=true;assert(not start() and #requests==0)
reset();sample.character_guid=81;assert(not start() and #requests==0)
reset();sample.meeting.x=11;assert(not start() and #requests==0)
reset();sample.observed_ms=5999;assert(not start() and #requests==0)
reset();sample.observed_ms=11000;assert(not start() and #requests==0)
reset();sample.position.x=0/0;assert(not start() and #requests==0)
reset();first.ReadRendezvousReadiness=function()generation=2;return sample end;assert(not start() and #requests==0)
reset();first.ReadRendezvousReadiness=function()AI_MMO.native_sessions.ready=false;return sample end;assert(not start() and #requests==0)
reset();AI_MMO.native_sessions.enrolled=function()return false end;assert(not start() and #requests==0)
reset();CreateLuaEvent=function()error('unavailable')end;assert(not start() and #requests==0 and not next(AI_MMO.rendezvous_offers.pending))
reset();AI_MMO.sidecar_post_async=function()error('unavailable')end;assert(start());timers[1]()
assert(#outcomes==1 and outcomes[1][1]=='offer_unconfirmed' and not next(AI_MMO.rendezvous_offers.pending))
reset();assert(start());timers[1]();requests[1].cb(200,'{"duplicate":false,"command_authorized":false}')
assert(#outcomes==1 and outcomes[1][1]=='offer_unconfirmed' and #requests==1)
reset();assert(start());requests[1].cb(200,'{"duplicate":false,"command_authorized":true}')
assert(outcomes[1][1]=='offer_unconfirmed')
reset();assert(start());requests[1].cb(200,'{"duplicate":true,"command_authorized":false}')
assert(outcomes[1][1]=='offer_duplicate')
-- Each actor must be checked separately; the first request never offers for its peer.
reset();assert(start());assert(#requests==1)
event='33333333-3333-4333-8333-333333333333'
assert(publish(second,first,operation,operation,terms,'meet',function()end))
assert(#requests==2 and requests[2].body.actor.soul_id==8 and requests[2].body.peer.soul_id==7)
assert(requests[1].body.event_id~=requests[2].body.event_id)
if dynamic then
 reset();dynamicEnabled=false;assert(not start() and #requests==0);dynamicEnabled=true
 assert(not publish(first,second,operation,event,terms,'meet',function()end) and #requests==0)
 assert(start());assert(not publish(first,second,event,event,terms,'meet',function()end) and #requests==1)
end
print('PASS rendezvous offers: native readiness, actor-scoped choice, exact terms, identity refresh, copied payload, timeout and no movement authority; doubles only')
