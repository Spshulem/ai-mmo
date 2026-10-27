-- Call only from pinned ALE's world-update callback after map workers finish.
-- Retain references, never Player objects, across asynchronous responses.
-- A permit is bounded capability, not an agreement, movement or item transfer.
local F={active=0,count=0};AI_MMO.meeting_permits=F
local attempted={}
local nativeReasons={invalid_expiry=true,gate_disabled=true,actor_unavailable=true,actor_map_mismatch=true,
 ai_unavailable=true,active_rendezvous=true,actor_ineligible=true,load_unready=true,site_missing=true,
 site_faction_missing=true,actor_not_overworld=true,site_incompatible=true,permit_rejected=true}
local retryablePreclaim={actor_ineligible=true,load_unready=true}
local function uuid(v)return type(v)=='string' and v:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$')~=nil end
local function integer(v,lo,hi)return type(v)=='number' and v%1==0 and v>=lo and v<=hi end
local function enabled()return os.getenv('AI_MMO_DYNAMIC_MEETINGS_ENABLED')=='1' and os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')=='1'end
local function copy(v,depth)
 if type(v)~='table'then assert(type(v)=='string' or type(v)=='number' or type(v)=='boolean');return v end
 assert(depth<8 and getmetatable(v)==nil);local out,n={},0
 for k,value in pairs(v)do n=n+1;assert(n<=40 and (type(k)=='string' or type(k)=='number'));out[k]=copy(value,depth+1)end
 return out
end
function F.request(first,second,commitment,callback)
 local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
 if not enabled() or not uuid(commitment) or attempted[commitment] or F.active>=20 or F.count>=1000
  or not N or not N.ready or not C or type(callback)~='function'
  or type(CreateLuaEvent)~='function' or type(AI_MMO.sidecar_post_async)~='function'
  or type(AI_MMO.production_decode)~='function' then return false end
 local refs,boot
 local captured=pcall(function()
  assert(first~=second);refs={C.capture(first),C.capture(second)};assert(refs[1] and refs[2]);boot=N.boot_id;assert(uuid(boot))
 end)
 if not captured then return false end
 local done=false
 local function finish(outcome,intent)
  if done then return end;done=true;F.active=F.active-1;pcall(callback,outcome,intent)
 end
 local failureStage='response'
 local function process(status,raw)
  assert(enabled() and status==200 and N.ready and N.boot_id==boot)
  failureStage='intent'
  local r=AI_MMO.production_decode(raw);assert(type(r)=='table');r=copy(r,0)
  local s=r.scope;local now=os.time()*1000
  assert(r.command_authorized==false and r.native_offer_required==true and r.both_chose_meet==true
   and r.operation_id==commitment and type(s)=='table' and s.commitment_id==commitment and s.boot_id==boot
   and integer(r.expires_ms,now+5001,now+300001))
  local actors={s.supplier,s.recipient};local choices={};assert(type(r.choices)=='table' and #r.choices==2)
  failureStage='choices'
  for _,choice in ipairs(r.choices)do
   assert(type(choice)=='table' and integer(choice.soul_id,1,9007199254740991) and not choices[choice.soul_id]
    and choice.choice=='meet' and integer(choice.expires_ms,r.expires_ms,now+300001));choices[choice.soul_id]=true
  end
  assert(type(actors[1])=='table' and type(actors[2])=='table' and actors[1].soul_id~=actors[2].soul_id
   and actors[1].character_guid~=actors[2].character_guid)
  local a,b=C.resolve(refs[1]),C.resolve(refs[2]);assert(a and b and a~=b)
  failureStage='actors'
  for i,p in ipairs({a,b})do
   local actor=actors[i]
   assert(choices[actor.soul_id] and N.enrolled(actor.soul_id) and N.confirmed(p) and C.actor_kind(p)=='playerbot'
    and p:GetGUIDLow()==actor.character_guid and N.generation(p)==actor.generation
    and AI_MMO.cached_playerbot_soul(p)==actor.soul_id)
  end
  assert(type(s.terms)=='table' and s.terms.kind=='rendezvous' and s.terms.supplier_soul_id==actors[1].soul_id
   and s.terms.recipient_soul_id==actors[2].soul_id and type(s.terms.meeting)=='table')
  local spawn=s.terms.meeting.spawn_id;assert(integer(spawn,1,4294967295))
  -- The native binding rechecks current bodies, availability, load, site and
  -- its persistent per-operation claim. No model inference occurs here.
  failureStage='native_rejected'
  local permit,reason=a:InstallRendezvousPermit(b,commitment,spawn,r.expires_ms)
  if not permit then failureStage=nativeReasons[reason] and reason or 'native_rejected';error('permit rejected')end
  if permit.duplicate==true then failureStage='duplicate';error('permit duplicate')end
  failureStage='native_response'
  assert(type(permit)=='table' and permit.operation_id==commitment and permit.spawn_id==spawn
   and permit.expires_ms==r.expires_ms and permit.command_authorized==false and permit.duplicate==false)
  return {operation_id=commitment,scope=s,expires_ms=r.expires_ms,command_authorized=false,native_offer_required=true}
 end
 local function received(status,raw)
  if done then return end
  local ok,intent=pcall(process,status,raw)
  local outcome=ok and 'permit_installed' or 'permit_'..failureStage..'_unconfirmed'
  -- These native denials happen before the durable permit claim and can change
  -- on the next world tick. Every other uncertain outcome remains one-shot so
  -- a possibly installed capability is never replayed.
  if retryablePreclaim[failureStage]then attempted[commitment]=nil end
  finish(outcome,ok and intent or nil)
 end
 attempted[commitment]=true;F.count=F.count+1;F.active=F.active+1
 local scheduled,timer=pcall(CreateLuaEvent,function()finish('permit_timeout_unconfirmed')end,4000,1)
 if not scheduled or not timer then finish('permit_timer_unconfirmed');return true end
 local sent,queued=pcall(AI_MMO.sidecar_post_async,'/living-world/native/meeting-plans/intent',{commitment_id=commitment},nil,received)
 if not sent or not queued then received(0,nil)end
 return true
end
