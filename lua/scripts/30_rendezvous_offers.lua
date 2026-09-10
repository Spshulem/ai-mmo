-- Actor-scoped meeting offers. Invoke from the actor's owning game callback
-- after its controller chooses these terms. This installs no polling or travel.
local F={pending={}};AI_MMO.rendezvous_offers=F
local function id(v)return type(v)=='string' and v:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$')~=nil end
local function int(v,lo,hi)return type(v)=='number' and v%1==0 and v>=lo and v<=hi end
local function finite(v)return type(v)=='number' and v==v and v~=math.huge and v~=-math.huge end
local function point(p)
 return type(p)=='table' and int(p.map_id,0,65535) and int(p.phase_mask,1,4294967295)
  and finite(p.x) and finite(p.y) and finite(p.z)
end
local function copyPoint(p)return {map_id=p.map_id,phase_mask=p.phase_mask,x=p.x,y=p.y,z=p.z}end
local function uuid()
 local f=io.open('/proc/sys/kernel/random/uuid','r');if not f then return end
 local v=f:read('*l');f:close();if id(v)then return v end
end
local function publish(player,peer,operation,commitment,terms,decision,callback,dynamic)
 local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
 local scoped=dynamic and os.getenv('AI_MMO_DYNAMIC_MEETINGS_ENABLED')=='1' and operation==commitment
  or not dynamic and operation==os.getenv('AI_MMO_RENDEZVOUS_TRIAL_ID')
 if os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1' or not id(operation)
  or not scoped or not id(commitment)
  or not N or not N.ready or not C or type(terms)~='table' or (decision~='meet' and decision~='decline')
  or type(callback)~='function' or type(CreateLuaEvent)~='function'
  or type(AI_MMO.sidecar_post_async)~='function' or type(AI_MMO.production_decode)~='function' then return false end
 local boot=N.boot_id;local actor,other,sample,body
 local ok=pcall(function()
  assert(id(boot) and player~=peer and terms.kind=='rendezvous')
  local function identity(p)
   assert(N.confirmed(p) and C.actor_kind(p)=='playerbot')
   local soul=AI_MMO.cached_playerbot_soul(p);local guid=p:GetGUIDLow();local generation=N.generation(p)
   assert(int(soul,1,4294967295) and N.enrolled(soul) and int(guid,1,4294967295) and int(generation,0,9007199254740991))
   return {soul_id=soul,character_guid=guid,generation=generation}
  end
  actor,other=identity(player),identity(peer)
  assert(actor.soul_id~=other.soul_id and actor.character_guid~=other.character_guid and not F.pending[actor.soul_id])
  assert((terms.supplier_soul_id==actor.soul_id and terms.recipient_soul_id==other.soul_id)
   or (terms.recipient_soul_id==actor.soul_id and terms.supplier_soul_id==other.soul_id))
  assert(id(terms.craft_operation_id) and id(terms.demand_id) and int(terms.item_id,1,4294967295)
   and int(terms.count,1,100000) and point(terms.meeting) and int(terms.meeting.spawn_id,1,4294967295))
  if decision=='decline' then
   -- Refusing is not a movement request. Observe this actor directly even if
   -- combat, a quest or another commitment makes travel unavailable. The
   -- meeting here is the proposal's terms, not a new spawn-readiness claim.
   sample={operation_id=operation,character_guid=actor.character_guid,observed_ms=os.time()*1000,
    eligible=false,attempted=false,position={map_id=player:GetMapId(),phase_mask=player:GetPhaseMask(),
     x=player:GetX(),y=player:GetY(),z=player:GetZ()},meeting=copyPoint(terms.meeting)}
   sample.meeting.spawn_id=terms.meeting.spawn_id
  else sample=player:ReadRendezvousReadiness(operation,terms.meeting.spawn_id) end
  assert(type(sample)=='table' and sample.operation_id==operation and sample.character_guid==actor.character_guid
   and type(sample.eligible)=='boolean' and (decision=='decline' or sample.eligible==true)
   and sample.attempted==false and point(sample.position) and point(sample.meeting)
   and int(sample.observed_ms,1,9007199254740991))
  local now=os.time()*1000
  -- os.time has whole-second precision; the sidecar enforces the exact 5s age.
  assert(sample.observed_ms<now+1000 and sample.observed_ms>=now-4000)
  for _,key in ipairs({'spawn_id','map_id','phase_mask','x','y','z'})do
   assert(sample.meeting[key]==terms.meeting[key])
  end
  assert(decision=='decline' or sample.position.map_id==terms.meeting.map_id)
  local current,currentPeer=identity(player),identity(peer)
  assert(N.ready and N.boot_id==boot)
  for _,key in ipairs({'soul_id','character_guid','generation'})do
   assert(current[key]==actor[key] and currentPeer[key]==other[key])
  end
  local meeting=copyPoint(sample.meeting);meeting.spawn_id=sample.meeting.spawn_id
  -- A new payload is built from whitelisted terms and the native observation.
  -- Callers cannot overwrite native position, freshness, identity or readiness.
  body={kind='rendezvous_offer',commitment_id=commitment,boot_id=boot,actor=actor,peer=other,
   observed_ms=sample.observed_ms,decision=decision,eligible=sample.eligible,attempted=false,position=copyPoint(sample.position),
   terms={kind='rendezvous',supplier_soul_id=terms.supplier_soul_id,recipient_soul_id=terms.recipient_soul_id,
    craft_operation_id=terms.craft_operation_id,demand_id=terms.demand_id,item_id=terms.item_id,count=terms.count,meeting=meeting}}
 end)
 if not ok then return false end
 local event=uuid();if not event then return false end;body.event_id=event
 F.pending[actor.soul_id]=true;local done=false
 local function ack(status,raw)
  if done then return end;done=true;F.pending[actor.soul_id]=nil
  local parsed,reply=pcall(AI_MMO.production_decode,raw)
  local outcome='offer_unconfirmed'
  if status==200 and parsed and type(reply)=='table' and reply.command_authorized==false and type(reply.duplicate)=='boolean' then
   outcome=reply.duplicate and 'offer_duplicate' or 'offer_recorded'
  end
  -- Event identity is a reference, not acceptance or dispatch authority.
  pcall(callback,outcome,event)
 end
 local scheduled,timer=pcall(CreateLuaEvent,function()ack(0,nil)end,4000,1)
 if not scheduled or not timer then F.pending[actor.soul_id]=nil;return false end
 local path=dynamic and '/living-world/native/meeting-rendezvous/evidence' or '/living-world/native/rendezvous/evidence'
 local sent,queued=pcall(AI_MMO.sidecar_post_async,path,body,nil,ack)
 if not sent or not queued then ack(0,nil)end
 return true
end
function F.publish(player,peer,operation,commitment,terms,decision,callback)
 return publish(player,peer,operation,commitment,terms,decision,callback,false)
end
-- Native readiness must match an installed per-meeting permit. The dynamic
-- endpoint independently resolves the durable plan; no configured-trial fallback.
function F.publishDiscovered(player,peer,operation,commitment,terms,decision,callback)
 return publish(player,peer,operation,commitment,terms,decision,callback,true)
end
