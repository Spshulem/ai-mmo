local operation='11111111-1111-4111-8111-111111111111'
local dynamic=arg and arg[1]=='discovered'
local dynamicEnabled=true
local getenv,open=os.getenv,io.open
os.getenv=function(key)
 if key=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED'then return '1'
 elseif key=='AI_MMO_RENDEZVOUS_TRIAL_ID'then return dynamic and 'unrelated-legacy-trial' or operation
 elseif key=='AI_MMO_DYNAMIC_MEETINGS_ENABLED'then return dynamicEnabled and '1' or '0' end
 return getenv(key)
end
io.open=function(path,mode)if path=='/proc/sys/kernel/random/uuid'then return {read=function()return '22222222-2222-4222-8222-222222222222'end,close=function()end}end return open(path,mode)end
local timers,queue,outcomes,generation,sample
local first={GetGUIDLow=function()return 70 end};local second={GetGUIDLow=function()return 80 end}
first.ReadRendezvousPair=function()return sample end
local function schedule(fn)timers[#timers+1]=fn;return #timers end
local function reset()
 CreateLuaEvent=schedule
 first.ReadRendezvousPair=function()return sample end
 timers,queue,outcomes,generation={},{},{},1
 sample={operation_id=operation,spawn_id=30,observed_ms=10000,actors={}}
 for i,guid in ipairs({70,80})do sample.actors[i]={character_guid=guid,checked_ms=9900,state='waiting',eligible=true,
  position={map_id=0,phase_mask=1,x=0,y=0,z=0}}end
 AI_MMO={native_sessions={ready=true,boot_id=operation,confirmed=function()return true end,enrolled=function()return true end,generation=function()return generation end},
  chat_runtime={actor_kind=function()return 'playerbot'end},cached_playerbot_soul=function(p)return p==first and 7 or 8 end,
  sidecar_post_async=function(path,body,_,cb)queue[#queue+1]={path=path,body=body,cb=cb};return true end}
 assert(loadfile('lua/scripts/25_production_json.lua'))();assert(loadfile('lua/scripts/30_rendezvous_results.lua'))()
end
local function start()
 local f=AI_MMO.rendezvous_results
 return (dynamic and f.publishDiscovered or f.publish)(first,second,operation,operation,30,function(v)outcomes[#outcomes+1]=v end)
end
reset();assert(start());assert(not start());assert(#queue==1)
local q=queue[1];assert(q.path==(dynamic and '/living-world/native/meeting-rendezvous/result' or '/living-world/native/rendezvous/result') and q.body.actors[2].actor.soul_id==8)
sample.actors[1].position.x=999;assert(q.body.actors[1].position.x==0)
q.cb(200,'{"duplicate":false,"command_authorized":false,"reservations_releasable":false}');timers[1]()
assert(#outcomes==1 and outcomes[1]=='observation_recorded' and not AI_MMO.rendezvous_results.busy)
reset();sample.actors[2].character_guid=81;assert(not start() and #queue==0)
reset();sample.actors[2].checked_ms=4999;assert(not start() and #queue==0)
reset();sample.actors[1].state='stalled';sample.actors[1].checked_ms=1000
sample.actors[2].state='expired';assert(start() and #queue==1)
assert(queue[1].body.actors[1].checked_ms==1000,'terminal transition time must not be rewritten')
reset();sample.operation_id='wrong';assert(not start() and #queue==0)
reset();AI_MMO.native_sessions.ready=false;assert(not start() and #queue==0)
reset();assert(start());timers[1]();queue[1].cb(200,'{"duplicate":false,"command_authorized":false,"reservations_releasable":false}')
assert(#outcomes==1 and outcomes[1]=='observation_unconfirmed' and #queue==1)
reset();assert(start());queue[1].cb(200,'{"duplicate":false,"command_authorized":true,"reservations_releasable":false}')
assert(outcomes[1]=='observation_unconfirmed')
reset();first.ReadRendezvousPair=function()generation=2;return sample end;assert(not start() and #queue==0)
reset();CreateLuaEvent=nil;assert(not start() and #queue==0 and not AI_MMO.rendezvous_results.busy)
reset();CreateLuaEvent=function()error('scheduler unavailable')end;assert(not start() and #queue==0 and not AI_MMO.rendezvous_results.busy)
reset();CreateLuaEvent=function()return nil end;assert(not start() and #queue==0 and not AI_MMO.rendezvous_results.busy)
reset();AI_MMO.sidecar_post_async=function()error('transport unavailable')end;assert(start());timers[1]();assert(#outcomes==1 and outcomes[1]=='observation_unconfirmed' and not AI_MMO.rendezvous_results.busy)
for _,duplicate in ipairs({false,true})do
 reset();local projection,eventId
 local f=AI_MMO.rendezvous_results
 assert((dynamic and f.publishDiscovered or f.publish)(first,second,operation,operation,30,function(_,event,status)projection=status;eventId=event end))
 queue[1].cb(200,'{"duplicate":'..tostring(duplicate)..',"command_authorized":false,"reservations_releasable":false,"status":"both_legs_ended"}')
 assert(eventId=='22222222-2222-4222-8222-222222222222')
 if duplicate then assert(projection==nil)else assert(projection=='both_legs_ended')end
end
if dynamic then
 reset();dynamicEnabled=false;assert(not start() and #queue==0);dynamicEnabled=true
 reset();assert(AI_MMO.rendezvous_results.publishDiscovered(first,second,operation,operation,30,function()end))
 assert(AI_MMO.rendezvous_results.dynamic_active==1)
 queue[1].cb(200,'{"duplicate":false,"command_authorized":false,"reservations_releasable":false}')
 assert(AI_MMO.rendezvous_results.dynamic_active==0)
end
print('PASS rendezvous observation publisher: native identity, copied sample, bounded outstanding request, timeout and no command authority')
