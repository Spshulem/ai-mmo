local id='11111111-1111-4111-8111-111111111111'
local first={GetGUIDLow=function()return 70 end};local second={GetGUIDLow=function()return 80 end}
local expected,requests,timers,outcomes,sends,claims,sequence,live,watchCallback
os.getenv=function(k)if k=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED'then return '1'elseif k=='AI_MMO_RENDEZVOUS_TRIAL_ID'then return id end end
os.time=function()return 10 end
local originalOpen=io.open
io.open=function(path,mode)
 if path=='/proc/sys/kernel/random/uuid'then
  sequence=sequence+1;local v=string.format('00000000-0000-4000-8000-%012d',sequence)
  return {read=function()return v end,close=function()end}
 end
 return originalOpen(path,mode)
end
local function json(value)
 if type(value)=='string'then return '"'..value..'"'end
 if type(value)~='table'then return tostring(value)end
 local parts={};for k,v in pairs(value)do parts[#parts+1]='"'..k..'":'..json(v)end
 return '{'..table.concat(parts,',')..'}'
end
local function reset()
 requests,timers,outcomes,sends,claims,sequence,live={},{},{},{},0,0,true
 watchCallback=nil
 local scope={commitment_id=id,boot_id=id,supplier={soul_id=7,character_guid=70,generation=1},
  recipient={soul_id=8,character_guid=80,generation=1},terms={kind='rendezvous',supplier_soul_id=7,recipient_soul_id=8,
   craft_operation_id=id,demand_id=id,item_id=123,count=1,meeting={spawn_id=30,map_id=0,phase_mask=1,x=0,y=0,z=0}}}
 expected={operation_id=id,scope=scope,expires_ms=30000}
 AI_MMO={native_sessions={ready=true,boot_id=id,confirmed=function()return true end,generation=function()return 1 end,enrolled=function()return true end},
  cached_playerbot_soul=function(p)return p==first and 7 or 8 end,
  chat_runtime={actor_kind=function()return 'playerbot'end,capture=function(p)return p:GetGUIDLow()end,
   resolve=function(ref)if live then return ref==70 and first or second end end},
  sidecar_post_async=function(path,body,_,cb)requests[#requests+1]={path=path,body=body,cb=cb};return true end,
  rendezvous_watch={start=function(a,b,intent,cb)assert(a==first and b==second and intent.operation_id==id);watchCallback=cb;return true end}}
 for _,p in ipairs({first,second})do
  p.GetMapId=function()return 0 end;p.GetPhaseMask=function()return 1 end
  p.GetX=function()return 1 end;p.GetY=function()return 1 end;p.GetZ=function()return 1 end
  p.ReadRendezvousReadiness=function(self)return {operation_id=id,character_guid=self:GetGUIDLow(),observed_ms=10000,
   eligible=true,attempted=false,meeting=scope.terms.meeting,position={map_id=0,phase_mask=1,x=1,y=1,z=1}}end
  p.StartRendezvousPair=function(self,peer,operation,spawn)
   assert(claims==1 and self==first and peer==second and operation==id and spawn==30)
   sends[#sends+1]=operation;return true
  end
 end
 os.execute=function()claims=claims+1;return true end
 CreateLuaEvent=function(fn,delay)timers[#timers+1]={fn=fn,delay=delay};return #timers end
 for _,file in ipairs({'25_production_json','30_rendezvous_offers','31_rendezvous_send','32_rendezvous_dispatch','33_rendezvous_agreement'})do
  assert(loadfile('lua/scripts/'..file..'.lua'))()
 end
end
local function start(decisions)return AI_MMO.rendezvous_agreement.start(first,second,expected,decisions or {[7]='meet',[8]='meet'},function(v)outcomes[#outcomes+1]=v end)end
local function ack(index,body)requests[index].cb(200,body)end
local function readyDispatch()
 assert(start() and #requests==1 and #sends==0)
 ack(1,'{"duplicate":false,"command_authorized":false}');assert(#requests==2)
 assert(requests[1].body.actor.soul_id==7 and requests[2].body.actor.soul_id==8)
 assert(requests[1].body.event_id~=requests[2].body.event_id)
 ack(1,'{"duplicate":false,"command_authorized":false}');assert(#requests==2,'duplicate first offer cannot start another second offer')
 ack(2,'{"duplicate":false,"command_authorized":false}');assert(#requests==3)
 assert(requests[3].body.source_event_id==requests[1].body.event_id)
 ack(3,'{"state":"proposed","version":0}');assert(requests[4].body.actor_soul_id==7)
 ack(4,'{"state":"proposed","version":1}');assert(requests[5].body.actor_soul_id==8)
 ack(5,'{"state":"accepted","version":2}');assert(#requests==6 and #sends==0)
 assert(requests[6].path=='/living-world/native/rendezvous/dispatch')
end
local function authorization(duplicate)
 return json({state='indeterminate',version=3,duplicate=duplicate,command_authorized=not duplicate,
  dispatch={operation_id=id,scope=expected.scope,issued_ms=10000,expires_ms=30000}})
end
reset();readyDispatch();ack(6,authorization(false))
assert(#sends==1 and claims==1 and #outcomes==1 and outcomes[1]=='commands_submitted' and not start())
for _,t in ipairs(timers)do t.fn()end;ack(6,authorization(false));assert(#sends==1 and #outcomes==1)
reset();assert(not start({[7]='meet',[8]='decline'}) and #requests==0)
reset();readyDispatch();ack(6,authorization(true));assert(#sends==0 and claims==0 and outcomes[1]=='not_authorized')
reset();readyDispatch();live=false;ack(6,authorization(false));assert(#sends==0 and outcomes[1]=='actor_changed')
reset();assert(start());timers[1].fn();ack(1,'{"duplicate":false,"command_authorized":false}')
assert(#requests==1 and #sends==0 and outcomes[1]=='agreement_timeout')
reset();assert(start());ack(1,'{"duplicate":true,"command_authorized":false}');assert(outcomes[1]=='offer_unconfirmed' and #sends==0)
reset();assert(start());ack(1,'{"duplicate":false,"command_authorized":false}');ack(2,'{"duplicate":false,"command_authorized":false}')
ack(3,'{"state":"accepted","version":2}');assert(#requests==3 and outcomes[1]=='proposal_unconfirmed')
reset();readyDispatch();first.StartRendezvousPair=function()error('native send failed')end;ack(6,authorization(false))
assert(#sends==0 and claims==1 and outcomes[1]=='native_indeterminate' and not start())
reset();local deliveries=0
AI_MMO.material_trade_trial={meetingObserved=function(intent,event)
 assert(intent.operation_id==id and intent.scope.terms.item_id==123 and event==id);deliveries=deliveries+1;return true
end}
readyDispatch();ack(6,authorization(false));assert(watchCallback and deliveries==0)
-- The request owner cannot change delivery terms after agreement captured them.
expected.scope.terms.item_id=999
watchCallback('observation_unconfirmed',id);assert(deliveries==0)
watchCallback('meeting_observed',id);assert(deliveries==1 and outcomes[#outcomes]=='meeting_observed')
AI_MMO.material_trade_trial.meetingObserved=function()error('delivery unavailable')end
watchCallback('meeting_observed',id);assert(outcomes[#outcomes]=='meeting_observed')
local function decline(version)
 return AI_MMO.rendezvous_agreement.decline(second,first,expected,version or 1,function(v)outcomes[#outcomes+1]=v end)
end
reset();assert(decline() and #requests==1 and #sends==0)
assert(requests[1].body.decision=='decline' and requests[1].body.actor.soul_id==8)
expected.scope.terms.item_id=999 -- Snapshot terms cannot change in flight.
ack(1,'{"duplicate":false,"command_authorized":false}')
assert(#requests==2 and requests[2].path=='/living-world/native/rendezvous/decline')
assert(requests[2].body.actor_soul_id==8 and requests[2].body.expected_version==1
 and requests[2].body.evidence_id==requests[1].body.event_id)
ack(2,'{"state":"declined","version":2,"duplicate":false}')
assert(#outcomes==1 and outcomes[1]=='proposal_declined' and #sends==0 and claims==0 and not decline())
for _,t in ipairs(timers)do t.fn()end;ack(2,'{"state":"declined","version":2}')
assert(#outcomes==1 and #requests==2)
reset();assert(decline());live=false;ack(1,'{"duplicate":false,"command_authorized":false}')
assert(#requests==1 and outcomes[1]=='decline_unconfirmed' and #sends==0)
reset();assert(decline());timers[1].fn();ack(1,'{"duplicate":false,"command_authorized":false}')
assert(#requests==1 and outcomes[1]=='decline_unconfirmed')
for _,reply in ipairs({'{"state":"accepted","version":2}','{"state":"declined","version":3}',
 '{"state":"declined","version":2,"command_authorized":true}','not json'})do
 reset();assert(decline());ack(1,'{"duplicate":false,"command_authorized":false}');ack(2,reply)
 assert(outcomes[1]=='decline_unconfirmed' and #sends==0 and claims==0)
end
reset();expected.scope.recipient.generation=2;assert(not decline() and #requests==0)
reset();expected.expires_ms=10000;assert(not decline() and #requests==0)
reset();assert(not decline(-1) and #requests==0)
reset();assert(decline());ack(1,'{"duplicate":true,"command_authorized":false}')
assert(#requests==1 and outcomes[1]=='decline_unconfirmed')
reset();CreateLuaEvent=function()error('no timer')end;assert(not decline() and #requests==0)
reset();AI_MMO.sidecar_post_async=function()error('no transport')end;assert(decline())
assert(outcomes[1]=='decline_unconfirmed' and #sends==0)
print('PASS composed rendezvous agreement: bilateral acceptance, actor-scoped durable decline, stale/timeout handling, exact atomic dispatch and no replay; native/HTTP doubles')

-- Use the real serializer and slot accounting for the complete handshake,
-- with population requests and a heartbeat kept in flight throughout.
reset()
local mapping=AI_MMO.cached_playerbot_soul
dofile('lua/scripts/00_bootstrap.lua')
AI_MMO.SIDECAR_TOKEN='fixture-token';AI_MMO.cached_playerbot_soul=mapping
HttpRequest=function(_,url,body,_,_,cb)
 requests[#requests+1]={path=url:sub(#AI_MMO.SIDECAR_URL+1),body=AI_MMO.production_decode(body),cb=cb}
end
for _=1,4 do assert(AI_MMO.sidecar_post_async('/soul/program',{},nil,function()end))end
assert(AI_MMO.sidecar_post_async('/living-world/native/session',{},nil,function()end))
assert(start() and #requests==6 and AI_MMO.HTTP_INFLIGHT==6)
ack(6,'{"duplicate":false,"command_authorized":false}')
assert(#requests==7 and AI_MMO.HTTP_INFLIGHT==6 and requests[7].body.actor.soul_id==8)
ack(7,'{"duplicate":false,"command_authorized":false}')
assert(requests[8].path=='/living-world/native/rendezvous/propose' and AI_MMO.HTTP_INFLIGHT==6)
ack(8,'{"state":"proposed","version":0}')
ack(9,'{"state":"proposed","version":1}')
ack(10,'{"state":"accepted","version":2}')
assert(#requests==11 and #sends==0)
ack(11,authorization(false));assert(#sends==1 and claims==1 and AI_MMO.HTTP_INFLIGHT==5)
print('PASS real transport agreement: serial evidence and continuation survive background plus heartbeat load')

reset();assert(start());ack(1,'{"duplicate":false,"command_authorized":false}');ack(2,'{"duplicate":false,"command_authorized":false}')
local logged;local originalPrint=print;print=function(v)logged=v end
requests[3].cb(0,'private payload',{error='local_backpressure'})
print=originalPrint
assert(logged:find('phase=propose status=0 reason=local_backpressure',1,true) and not logged:find('private',1,true))
assert(#sends==0 and outcomes[1]=='agreement_unconfirmed')
