-- Bounded observation/recovery after dispatch; no movement or trade commands.
-- Global timers and HTTP callbacks use the verified pinned world-thread path.
local F={used=false,busy=false};AI_MMO.rendezvous_watch=F
local function uuid()
 local f=io.open('/proc/sys/kernel/random/uuid','r');if not f then return end
 local v=f:read('*l');f:close()
 if type(v)=='string' and v:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$')then return v end
end
function F.start(first,second,expected,callback)
 local N,C,R=AI_MMO.native_sessions,AI_MMO.chat_runtime,AI_MMO.rendezvous_results
 if F.used or F.busy or not N or not N.ready or not C or not R or type(callback)~='function'
  or type(CreateLuaEvent)~='function' or type(AI_MMO.sidecar_post_async)~='function'
  or type(AI_MMO.production_decode)~='function' or os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1' then return false end
 local refs,actors,boot,operation,commitment,spawn,failure,expires
 local ok=pcall(function()
  local s=expected.scope;boot=s.boot_id;operation=expected.operation_id;commitment=s.commitment_id;spawn=s.terms.meeting.spawn_id
  assert(first~=second and boot==N.boot_id and operation==os.getenv('AI_MMO_RENDEZVOUS_TRIAL_ID'))
  expires=expected.expires_ms
  assert(type(expires)=='number' and expires%1==0 and expires>os.time()*1000 and expires<=os.time()*1000+300000)
  refs={C.capture(first),C.capture(second)};assert(refs[1] and refs[2])
  actors={}
  for i,a in ipairs({s.supplier,s.recipient})do actors[i]={soul_id=a.soul_id,character_guid=a.character_guid,generation=a.generation}end
  failure=uuid();assert(failure)
 end)
 if not ok then return false end
 F.used=true;F.busy=true;local done,meeting,settling,cancelAttempted=false,false,false,false
 local meetingEvent
 local deadline=os.time()+310 -- native leg max is five minutes; bounded observation grace
 local function emit(outcome,event)pcall(callback,outcome,event)end
 local function finish(outcome)if done then return end;done=true;F.busy=false;emit(outcome)end
 -- Called only after the trade caller receives an authenticated, nonduplicate
 -- atomic handoff acknowledgment. Stops observation; never authorizes trade.
 F.handoffConfirmed=function(op,event)
  if done or settling or not meeting or op~=operation or event~=meetingEvent then return false end
  finish('meeting_handed_off');return true
 end
 local function schedule(fn,delay)
  local scheduled,timer=pcall(CreateLuaEvent,fn,delay,1)
  if not scheduled or not timer then finish('observation_unconfirmed');return false end
  return true
 end
 local tick
 local function again()if not done then schedule(tick,1000)end end
 local function fail(event)
  if done or settling then return end;settling=true;local handled=false
  local function ack(status,raw)
   if done or handled then return end;handled=true
   local parsed,r=pcall(AI_MMO.production_decode,raw)
   if status==200 and parsed and type(r)=='table' and r.state=='failed' and r.version==4
    and type(r.duplicate)=='boolean' then finish('meeting_failed_reconciled')else finish('failure_unconfirmed')end
  end
  if not schedule(function()ack(0,nil)end,4000)then return end
  local sent,queued=pcall(AI_MMO.sidecar_post_async,'/living-world/native/rendezvous/fail',
   {operation_id=failure,commitment_id=commitment,expected_version=3,actor_soul_id=actors[1].soul_id,evidence_id=event,action='fail'},nil,ack)
  if not sent or not queued then ack(0,nil)end
 end
 tick=function()
  if done or settling then return end
  if os.time()>=deadline then finish('observation_window_ended');return end
  local checked,a,b=pcall(function()
   local p,q=C.resolve(refs[1]),C.resolve(refs[2]);assert(p and q and N.ready and N.boot_id==boot)
   for i,player in ipairs({p,q})do
    local actor=actors[i]
    assert(N.confirmed(player) and N.generation(player)==actor.generation and player:GetGUIDLow()==actor.character_guid
     and AI_MMO.cached_playerbot_soul(player)==actor.soul_id)
   end
   return p,q
  end)
  if not checked then finish('actor_changed');return end
  if os.time()*1000>=expires and not cancelAttempted then
   cancelAttempted=true
   -- No replay of a native send. A native tombstone blocks even a queued leg
   -- that has not installed a target. Only a later stored pair receipt may fail
   -- the commitment; the boolean acknowledgement never releases reservations.
   local cancelled,result=pcall(function()return a:CancelRendezvousPair(b,operation,spawn)end)
   if not cancelled or result~=true then finish('cancellation_unconfirmed');return end
  end
  local handled=false
  local startedOk,started=pcall(R.publish,a,b,operation,commitment,spawn,function(outcome,event,projection)
   if done or handled then return end;handled=true
   if outcome=='observation_recorded' and projection=='both_legs_ended'then fail(event);return end
   if outcome=='observation_recorded' and projection=='meeting_observed' and not meeting then
    meeting=true;meetingEvent=event;emit('meeting_observed',event)
   end
   again()
  end)
  if not startedOk or not started then
   if not handled then handled=true;again()end
  end
 end
 -- Schedule first so actor access occurs only in the verified world callback.
 if not schedule(tick,1)then return false end
 return true
end
