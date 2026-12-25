-- On-demand bilateral agreement flow, not an autonomous choice policy.
-- Both actor controllers must supply their own decision before this is called.
local F={used=false,busy=false};AI_MMO.rendezvous_agreement=F
local function uuid()
 local f=io.open('/proc/sys/kernel/random/uuid','r');if not f then return end
 local v=f:read('*l');f:close()
 if type(v)=='string' and v:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$')then return v end
end
local function copy(v,depth)
 if type(v)~='table'then assert(type(v)=='number' or type(v)=='string' or type(v)=='boolean');return v end
 assert(depth<8 and getmetatable(v)==nil);local out,n={},0
 for k,value in pairs(v)do n=n+1;assert(n<=40 and (type(k)=='string' or type(k)=='number'));out[k]=copy(value,depth+1)end
 return out
end
-- A controller may refuse an existing proposal independently of its peer.
-- This sequence never accepts, dispatches, cancels movement or frees actors
-- itself. Only the durable store can decline a still-proposed agreement.
local refusals={}
function F.decline(player,peer,expected,version,callback)
 local N,C,O=AI_MMO.native_sessions,AI_MMO.chat_runtime,AI_MMO.rendezvous_offers
 if F.busy or not N or not N.ready or not C or not O or type(callback)~='function'
  or type(version)~='number' or version%1~=0 or version<0 or version>=9007199254740991
  or type(CreateLuaEvent)~='function' or type(AI_MMO.sidecar_post_async)~='function'
  or type(AI_MMO.production_decode)~='function'then return false end
 local frozen,refs,actor,other,operation,key
 local ok=pcall(function()
  frozen=copy(expected,0);local s=frozen.scope
  assert(player~=peer and s.boot_id==N.boot_id and frozen.operation_id==os.getenv('AI_MMO_RENDEZVOUS_TRIAL_ID'))
  assert(type(frozen.expires_ms)=='number' and frozen.expires_ms>os.time()*1000)
  local soul=AI_MMO.cached_playerbot_soul(player)
  actor=s.supplier.soul_id==soul and s.supplier or s.recipient
  other=actor==s.supplier and s.recipient or s.supplier
  assert(actor.soul_id==soul and actor.soul_id~=other.soul_id)
  refs={C.capture(player),C.capture(peer)};assert(refs[1] and refs[2])
  key=s.commitment_id..':'..actor.soul_id;assert(not refusals[key])
  operation=uuid();assert(operation)
 end)
 if not ok then return false end
 local function current()
  if not N.ready or N.boot_id~=frozen.scope.boot_id or os.time()*1000>=frozen.expires_ms then return end
  local a,b=C.resolve(refs[1]),C.resolve(refs[2]);if not a or not b then return end
  for i,p in ipairs({a,b})do
   local wanted=i==1 and actor or other
   if not N.confirmed(p) or C.actor_kind(p)~='playerbot' or not N.enrolled(wanted.soul_id)
    or AI_MMO.cached_playerbot_soul(p)~=wanted.soul_id or p:GetGUIDLow()~=wanted.character_guid
    or N.generation(p)~=wanted.generation then return end
  end
  return a,b
 end
 local a,b=current();if not a or not b then return false end
 local done,advanced=false,false
 local function finish(outcome)if done then return end;done=true;pcall(callback,outcome)end
 local scheduled,timer=pcall(CreateLuaEvent,function()finish('decline_unconfirmed')end,4000,1)
 if not scheduled or not timer then return false end
 refusals[key]=true
 local function offered(outcome,event)
  if done or advanced then return end;advanced=true
  if outcome~='offer_recorded' or not current()then finish('decline_unconfirmed');return end
  local body={operation_id=operation,commitment_id=frozen.scope.commitment_id,expected_version=version,
   actor_soul_id=actor.soul_id,evidence_id=event,action='decline'}
  local function ack(status,raw)
   if done then return end
   local parsed,reply=pcall(AI_MMO.production_decode,raw)
   if status==200 and parsed and type(reply)=='table' and reply.state=='declined'
    and reply.version==version+1 and reply.command_authorized~=true then finish('proposal_declined')
   else finish('decline_unconfirmed')end
  end
  local sent,queued=pcall(AI_MMO.sidecar_post_async,'/living-world/native/rendezvous/decline',body,nil,ack)
  if not sent or not queued then finish('decline_unconfirmed')end
 end
 local sent,started=pcall(O.publish,a,b,frozen.operation_id,frozen.scope.commitment_id,frozen.scope.terms,'decline',offered)
 if not sent or not started then finish('decline_unconfirmed')end
 return true
end
function F.start(first,second,expected,decisions,callback)
 local N,C,O,D,W=AI_MMO.native_sessions,AI_MMO.chat_runtime,AI_MMO.rendezvous_offers,AI_MMO.rendezvous_dispatch,AI_MMO.rendezvous_watch
 if F.used or F.busy or not N or not N.ready or not C or not O or not D or type(callback)~='function'
  or type(CreateLuaEvent)~='function' or type(AI_MMO.sidecar_post_async)~='function'
  or not W or type(W.start)~='function'
  or type(AI_MMO.production_decode)~='function' or os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1' then return false end
 local frozen,refs,accepts
 local ok=pcall(function()
  frozen=copy(expected,0);local s=frozen.scope
  assert(first~=second and s.boot_id==N.boot_id and frozen.operation_id==os.getenv('AI_MMO_RENDEZVOUS_TRIAL_ID'))
  assert(type(decisions)=='table' and decisions[s.supplier.soul_id]=='meet' and decisions[s.recipient.soul_id]=='meet')
  assert(type(frozen.expires_ms)=='number' and frozen.expires_ms%1==0
   and frozen.expires_ms>os.time()*1000+5000 and frozen.expires_ms<=os.time()*1000+300000)
  refs={C.capture(first),C.capture(second)};assert(refs[1] and refs[2])
  accepts={uuid(),uuid()};assert(accepts[1] and accepts[2] and accepts[1]~=accepts[2])
 end)
 if not ok then return false end
 F.used=true;F.busy=true;local done,advanced=false,false;local events={}
 local function finish(outcome)if done then return end;done=true;F.busy=false;pcall(callback,outcome)end
 local function current()
  local a,b=C.resolve(refs[1]),C.resolve(refs[2]);local s=frozen.scope
  if not a or not b or not N.ready or N.boot_id~=s.boot_id then return end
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
  local function ack(status,raw,headers)
   if done or handled then return end;handled=true
   local parsed,reply=pcall(AI_MMO.production_decode,raw)
   if status~=200 or not parsed or type(reply)~='table'then
    local code=type(status)=='number' and status or 0
    local reason=code==0 and 'transport_error' or code==200 and 'invalid_response' or 'http_rejected'
    if code==0 and type(headers)=='table' and
     ({local_backpressure=true,timeout=true,http_request_unavailable=true,internal_token_unavailable=true,invalid_json_body=true})[headers.error] then reason=headers.error end
    print(string.format('[ai-mmo] rendezvous_request phase=%s status=%d reason=%s',path,code,reason))
    finish('agreement_unconfirmed');return
   end
   if not pcall(nextStep,reply)then finish('agreement_unconfirmed')end
  end
  local sent,queued=pcall(AI_MMO.sidecar_post_async,'/living-world/native/rendezvous/'..path,body,nil,ack)
  if not sent or not queued then ack(0,nil)end
 end
 local function advance()
  if done or advanced or not events[1] or not events[2]then return end;advanced=true
  if events[1]==events[2] or not current()then finish('agreement_identity_changed');return end
  local s=frozen.scope
  post('propose',{commitment_id=s.commitment_id,source_event_id=events[1],participants={s.supplier.soul_id,s.recipient.soul_id},
   terms=s.terms,deadline_ms=frozen.expires_ms},function(reply)
   if reply.state~='proposed' or reply.version~=0 then finish('proposal_unconfirmed');return end
   local function accept(index)
    if not current()then finish('actor_changed');return end
    local actor=index==1 and s.supplier or s.recipient
    post('accept',{operation_id=accepts[index],commitment_id=s.commitment_id,expected_version=index-1,
     actor_soul_id=actor.soul_id,evidence_id=events[index],action='accept'},function(r)
     if r.version~=index or r.state~=(index==1 and 'proposed' or 'accepted')then finish('consent_unconfirmed');return end
     if index==1 then accept(2);return end
     local a,b=current();if not a or not b then finish('actor_changed');return end
     local op={operation_id=frozen.operation_id,commitment_id=s.commitment_id,expected_version=2,
      actor_soul_id=s.supplier.soul_id,evidence_id=events[1],action='dispatch'}
     -- The dispatch component has its own timeout. Stop the agreement timeout
     -- before handing over; its callback owns the final result from here.
     local started=D.start(a,b,frozen,op,function(outcome)
      if outcome=='commands_submitted' or outcome=='native_indeterminate'then
       local watchOk,watchStarted=pcall(function()
        local p,q=current()
        return p and q and W.start(p,q,frozen,function(status,event)
         if status=='meeting_observed' then
          local trial=AI_MMO.material_trade_trial
          if trial and type(trial.meetingObserved)=='function'then pcall(trial.meetingObserved,frozen,event)end
         end
         pcall(callback,status,event)
        end)
       end)
       if not watchOk or not watchStarted then
        finish('dispatch_observation_unavailable');return
       end
      end
      finish(outcome)
     end)
     if not started then finish('dispatch_preflight_rejected')else advanced='dispatching'end
    end)
   end
   accept(1)
  end)
 end
 local scheduled,timer=pcall(CreateLuaEvent,function()if advanced~='dispatching'then finish('agreement_timeout')end end,4000,1)
 if not scheduled or not timer then F.used=false;F.busy=false;return false end
 local offer
 offer=function(index)
  if done then return end
  local a,b=current();if not a or not b then finish('actor_changed');return end
  local actor,peer=index==1 and a or b,index==1 and b or a
  local started=O.publish(actor,peer,frozen.operation_id,frozen.scope.commitment_id,frozen.scope.terms,'meet',function(outcome,event)
   if done or events[index]then return end
   if outcome~='offer_recorded' then finish('offer_unconfirmed');return end
   events[index]=event
   if index==1 then if not pcall(offer,2)then finish('agreement_unconfirmed')end;return end
   if not pcall(advance)then finish('agreement_unconfirmed')end
  end)
  if not started then finish('offer_preflight_rejected')end
 end
 if not pcall(offer,1)then finish('agreement_unconfirmed')end
 return true
end
