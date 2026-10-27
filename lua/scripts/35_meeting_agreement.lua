-- Bilateral native offer and durable agreement for one already-permitted plan.
-- The model choices proposed meeting; each current body must still produce its
-- own native readiness offer before acceptance and exactly-once dispatch.
local F={active=0,count=0};AI_MMO.meeting_agreement=F
local attempted={}
local function uuid()
 local f=io.open('/proc/sys/kernel/random/uuid','r');if not f then return end
 local v=f:read('*l');f:close()
 if type(v)=='string' and v:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$')then return v end
end
local function copy(v,depth)
 if type(v)~='table'then assert(type(v)=='string' or type(v)=='number' or type(v)=='boolean');return v end
 assert(depth<8 and getmetatable(v)==nil);local out,n={},0
 for k,value in pairs(v)do n=n+1;assert(n<=40 and (type(k)=='string' or type(k)=='number'));out[k]=copy(value,depth+1)end
 return out
end
function F.start(first,second,intent,callback)
 local N,C,O,D=AI_MMO.native_sessions,AI_MMO.chat_runtime,AI_MMO.rendezvous_offers,AI_MMO.meeting_dispatch
 if os.getenv('AI_MMO_DYNAMIC_MEETINGS_ENABLED')~='1' or os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1'
  or not N or not N.ready or not C or not O or type(O.publishDiscovered)~='function' or not D or type(D.start)~='function'
  or type(callback)~='function' or type(CreateLuaEvent)~='function' or type(AI_MMO.sidecar_post_async)~='function'
  or type(AI_MMO.production_decode)~='function' or F.active>=20 or F.count>=1000 then return false end
 local frozen,refs,key,accepts
 local ok=pcall(function()
  frozen=copy(intent,0);key=frozen.operation_id;local s=frozen.scope
  assert(type(key)=='string' and key==s.commitment_id and s.boot_id==N.boot_id and not attempted[key]
   and frozen.command_authorized==false and frozen.native_offer_required==true
   and type(frozen.expires_ms)=='number' and frozen.expires_ms>os.time()*1000+5000)
  assert(first~=second);refs={C.capture(first),C.capture(second)};assert(refs[1] and refs[2])
  accepts={uuid(),uuid()};assert(accepts[1] and accepts[2] and accepts[1]~=accepts[2])
 end)
 if not ok then return false end
 attempted[key]=true;F.active=F.active+1;F.count=F.count+1
 local done,events=false,{}
 local function finish(outcome)if done then return end;done=true;F.active=F.active-1;pcall(callback,outcome,frozen)end
 local function current()
  local a,b=C.resolve(refs[1]),C.resolve(refs[2]);local s=frozen.scope
  if not a or not b or not N.ready or N.boot_id~=s.boot_id or os.time()*1000>=frozen.expires_ms then return end
  for i,p in ipairs({a,b})do
   local actor=i==1 and s.supplier or s.recipient
   if not N.confirmed(p) or C.actor_kind(p)~='playerbot' or not N.enrolled(actor.soul_id)
    or p:GetGUIDLow()~=actor.character_guid or N.generation(p)~=actor.generation
    or AI_MMO.cached_playerbot_soul(p)~=actor.soul_id then return end
  end
  return a,b
 end
 local function post(path,body,nextStep)
  if done then return end;local handled=false
  local function ack(status,raw)
   if done or handled then return end;handled=true
   local parsed,reply=pcall(AI_MMO.production_decode,raw)
   if status~=200 or not parsed or type(reply)~='table' or not pcall(nextStep,reply)then finish('agreement_unconfirmed')end
  end
  local sent,queued=pcall(AI_MMO.sidecar_post_async,'/living-world/native/meeting-rendezvous/'..path,body,nil,ack)
  if not sent or not queued then ack(0,nil)end
 end
 local function advance()
  if done or not events[1] or not events[2] or events[1]==events[2] or not current()then finish('agreement_identity_changed');return end
  local s=frozen.scope
  post('propose',{commitment_id=key,source_event_id=events[1],participants={s.supplier.soul_id,s.recipient.soul_id},terms=s.terms,
   deadline_ms=frozen.expires_ms},function(r)
   assert(r.state=='proposed' and r.version==0)
   local function accept(index)
    assert(current());local actor=index==1 and s.supplier or s.recipient
    post('accept',{operation_id=accepts[index],commitment_id=key,expected_version=index-1,actor_soul_id=actor.soul_id,
     evidence_id=events[index],action='accept'},function(reply)
     assert(reply.version==index and reply.state==(index==1 and 'proposed' or 'accepted'))
     if index==1 then accept(2);return end
     local a,b=current();assert(a and b)
     local operation={operation_id=key,commitment_id=key,expected_version=2,actor_soul_id=s.supplier.soul_id,
      evidence_id=events[1],action='dispatch'}
     assert(D.start(a,b,frozen,operation,function(outcome)finish(outcome)end))
    end)
   end
   accept(1)
  end)
 end
 local scheduled,timer=pcall(CreateLuaEvent,function()finish('agreement_timeout')end,4000,1)
 if not scheduled or not timer then finish('agreement_timeout');return true end
 local function offer(index)
  local a,b=current();if not a or not b then finish('actor_changed');return end
  local actor,peer=index==1 and a or b,index==1 and b or a
  local started=O.publishDiscovered(actor,peer,key,key,frozen.scope.terms,'meet',function(outcome,event)
   if done or events[index]then return end
   if outcome~='offer_recorded' then finish('offer_unconfirmed');return end
   events[index]=event;if index==1 then offer(2)else advance()end
  end)
  if not started then finish('offer_preflight_rejected')end
 end
 offer(1);return true
end
