-- One bounded dispatch request. Pinned ALE drains HTTP responses and global
-- timers in OnWorldUpdate after MapMgr waits for workers. Resolve actors there;
-- do not retain Player pointers in HTTP closures or port to worker callbacks.
local F={used=false,busy=false};AI_MMO.rendezvous_dispatch=F
local function copy(value,depth,seen)
 if type(value)~='table'then
  assert(type(value)=='string' or type(value)=='number' or type(value)=='boolean');return value
 end
 assert(depth<8 and not seen[value] and getmetatable(value)==nil);seen[value]=true
 local out,count={},0
 for k,v in pairs(value)do
  count=count+1;assert(count<=40 and (type(k)=='string' or type(k)=='number'))
  out[k]=copy(v,depth+1,seen)
 end
 seen[value]=nil;return out
end
function F.start(first,second,expected,operation,callback)
 local N,C,S=AI_MMO.native_sessions,AI_MMO.chat_runtime,AI_MMO.rendezvous_send
 if F.used or F.busy or not N or not N.ready or not C or not S or type(callback)~='function'
  or os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1'
  or type(CreateLuaEvent)~='function' or type(AI_MMO.production_decode)~='function'
  or type(AI_MMO.sidecar_post_async)~='function' then return false end
 local frozen,op,refs
 local ok=pcall(function()
  frozen=copy(expected,0,{});op=copy(operation,0,{})
  assert(op.action=='dispatch' and op.operation_id==frozen.operation_id and op.operation_id==os.getenv('AI_MMO_RENDEZVOUS_TRIAL_ID')
   and op.commitment_id==frozen.scope.commitment_id
   and op.expected_version==2 and frozen.scope.boot_id==N.boot_id)
  assert(first~=second and N.confirmed(first) and N.confirmed(second))
  for i,p in ipairs({first,second})do
   local a=i==1 and frozen.scope.supplier or frozen.scope.recipient
   assert(p:GetGUIDLow()==a.character_guid and N.generation(p)==a.generation and AI_MMO.cached_playerbot_soul(p)==a.soul_id)
  end
  refs={C.capture(first),C.capture(second)};assert(refs[1] and refs[2])
 end)
 if not ok then return false end
 -- Only refs and copied values are closed over below, never first/second.
 F.used=true;F.busy=true;local done=false
 local function finish(outcome)
  if done then return end;done=true;F.busy=false;pcall(callback,outcome)
 end
 local handled=false
 local function ack(status,raw)
  if done or handled then return end;handled=true
  local parsed,reply=pcall(AI_MMO.production_decode,raw)
  if status~=200 or not parsed or type(reply)~='table'then finish('dispatch_unconfirmed');return end
  local resolved,a,b=pcall(function()return C.resolve(refs[1]),C.resolve(refs[2])end)
  if not resolved or not a or not b then finish('actor_changed');return end
  local sent,attempted,outcome=pcall(S.send,a,b,frozen,reply)
  if not sent then finish('native_indeterminate');return end
  finish(outcome or (attempted and 'native_indeterminate' or 'dispatch_rejected'))
 end
 local scheduled,timer=pcall(CreateLuaEvent,function()finish('dispatch_unconfirmed')end,4000,1)
 if not scheduled or not timer then F.used=false;F.busy=false;return false end
 local sent,queued=pcall(AI_MMO.sidecar_post_async,'/living-world/native/rendezvous/dispatch',op,nil,ack)
 if not sent or not queued then ack(0,nil)end
 return true
end
