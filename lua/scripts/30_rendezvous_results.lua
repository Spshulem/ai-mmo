-- Observation publisher only. The future coordinator must call this from a
-- verified game/map callback; no global polling timer or movement is installed.
local F={busy=false,dynamic_active=0,dynamic_count=0};AI_MMO.rendezvous_results=F
local dynamic_pending={}
local terminal={wait_expired=true,stalled=true,expired=true,interrupted=true,cancelled=true}
local function id(v)return type(v)=='string' and v:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$')~=nil end
local function int(v,lo,hi)return type(v)=='number' and v%1==0 and v>=lo and v<=hi end
local function uuid()
 local file=io.open('/proc/sys/kernel/random/uuid','r');if not file then return end
 local value=file:read('*l');file:close();if id(value)then return value end
end
local function publish(first,second,operation,commitment,spawn,callback,dynamic)
 local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
 local scoped=dynamic and os.getenv('AI_MMO_DYNAMIC_MEETINGS_ENABLED')=='1' and operation==commitment
  or not dynamic and operation==os.getenv('AI_MMO_RENDEZVOUS_TRIAL_ID')
 if (not dynamic and F.busy) or (dynamic and (dynamic_pending[operation] or F.dynamic_active>=20 or F.dynamic_count>=10000))
  or os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1' or not N or not N.ready or not C
  or not id(operation) or not scoped or not id(commitment)
  or not int(spawn,1,4294967295) or type(callback)~='function' or type(AI_MMO.sidecar_post_async)~='function'
  or type(AI_MMO.production_decode)~='function' or type(CreateLuaEvent)~='function' then return false end
 local boot=N.boot_id;local actors={};local sample
 local ok=pcall(function()
  assert(id(boot) and first~=second)
  for index,player in ipairs({first,second})do
   assert(N.confirmed(player) and C.actor_kind(player)=='playerbot')
   local soul=AI_MMO.cached_playerbot_soul(player);local generation=N.generation(player)
   assert(int(soul,1,4294967295) and N.enrolled(soul) and int(generation,0,9007199254740991))
   actors[index]={soul_id=soul,character_guid=player:GetGUIDLow(),generation=generation}
  end
  assert(#actors==2 and actors[1].soul_id~=actors[2].soul_id and actors[1].character_guid~=actors[2].character_guid)
  sample=first:ReadRendezvousPair(second,operation,spawn)
  assert(type(sample)=='table' and sample.operation_id==operation and sample.spawn_id==spawn
   and int(sample.observed_ms,1,9007199254740991) and type(sample.actors)=='table' and #sample.actors==2)
  for index,player in ipairs({first,second})do
   assert(N.boot_id==boot and N.confirmed(player) and N.generation(player)==actors[index].generation
    and AI_MMO.cached_playerbot_soul(player)==actors[index].soul_id and player:GetGUIDLow()==actors[index].character_guid)
   local observed=sample.actors[index]
   assert(type(observed)=='table' and observed.character_guid==actors[index].character_guid
    and int(observed.checked_ms,1,sample.observed_ms)
    and (terminal[observed.state] or sample.observed_ms-observed.checked_ms<=5000)
    and type(observed.position)=='table' and type(observed.eligible)=='boolean')
  end
 end)
 if not ok then return false end
 local event=uuid();if not event then return false end
 local body={format='native-rendezvous-result-v1',event_id=event,operation_id=operation,commitment_id=commitment,
  boot_id=boot,spawn_id=spawn,observed_ms=sample.observed_ms,actors={}}
 -- Copy only native fields and locally confirmed identities, never caller prose.
 for index,observed in ipairs(sample.actors)do
  local p=observed.position
  body.actors[index]={actor=actors[index],checked_ms=observed.checked_ms,state=observed.state,eligible=observed.eligible,
   position={map_id=p.map_id,phase_mask=p.phase_mask,x=p.x,y=p.y,z=p.z}}
 end
 if dynamic then dynamic_pending[operation]=true;F.dynamic_active=F.dynamic_active+1;F.dynamic_count=F.dynamic_count+1
 else F.busy=true end
 local done=false
 local function ack(status,raw)
  if done then return end;done=true
  if dynamic then dynamic_pending[operation]=nil;F.dynamic_active=F.dynamic_active-1 else F.busy=false end
  local parsed,reply=pcall(AI_MMO.production_decode,raw)
  local outcome='observation_unconfirmed'
  if status==200 and parsed and type(reply)=='table' and reply.command_authorized==false
   and reply.reservations_releasable==false and type(reply.duplicate)=='boolean' then
   outcome=reply.duplicate and 'observation_duplicate' or 'observation_recorded'
  end
  local projection=parsed and type(reply)=='table' and reply.status or nil
  if projection~='meeting_observed' and projection~='both_legs_ended' and projection~='unconfirmed' then projection=nil end
  -- Only a newly recorded result carries a fresh projection. Duplicate
  -- acknowledgements must not be interpreted as a new meeting or stop.
  if outcome~='observation_recorded'then projection=nil end
  pcall(callback,outcome,event,projection)
 end
 -- Install the deadline before transport: a missing/failed scheduler must not
 -- leave an outstanding request permanently busy or send an unbounded request.
 local scheduled,timer=pcall(CreateLuaEvent,function()ack(0,nil)end,4000,1)
 if not scheduled or not timer then
  if dynamic then dynamic_pending[operation]=nil;F.dynamic_active=F.dynamic_active-1 else F.busy=false end
  return false
 end
 local path=dynamic and '/living-world/native/meeting-rendezvous/result' or '/living-world/native/rendezvous/result'
 local sent,queued=pcall(AI_MMO.sidecar_post_async,path,body,nil,ack)
 if not sent or not queued then ack(0,nil)end
 return true
end
function F.publish(first,second,operation,commitment,spawn,callback)
 return publish(first,second,operation,commitment,spawn,callback,false)
end
function F.publishDiscovered(first,second,operation,commitment,spawn,callback)
 return publish(first,second,operation,commitment,spawn,callback,true)
end
