-- One dispatch attempt per discovered plan. The server re-resolves the stored
-- scope and choices transactionally; the sender owns the persistent native claim.
local F={active=0,count=0};AI_MMO.meeting_dispatch=F
local attempted={}
local function copy(v,depth,seen)
 if type(v)~='table'then assert(type(v)=='string' or type(v)=='number' or type(v)=='boolean');return v end
 assert(depth<8 and not seen[v] and getmetatable(v)==nil);seen[v]=true;local out,n={},0
 for k,value in pairs(v)do n=n+1;assert(n<=40 and (type(k)=='string' or type(k)=='number'));out[k]=copy(value,depth+1,seen)end
 seen[v]=nil;return out
end
function F.start(first,second,expected,operation,callback)
 local N,C,S=AI_MMO.native_sessions,AI_MMO.chat_runtime,AI_MMO.rendezvous_send
 if os.getenv('AI_MMO_DYNAMIC_MEETINGS_ENABLED')~='1' or os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1'
  or not N or not N.ready or not C or not S or type(S.sendDiscovered)~='function' or type(callback)~='function'
  or type(CreateLuaEvent)~='function' or type(AI_MMO.sidecar_post_async)~='function' or type(AI_MMO.production_decode)~='function'
  or F.active>=20 or F.count>=1000 then return false end
 local frozen,op,refs,key
 local ok=pcall(function()
  frozen=copy(expected,0,{});op=copy(operation,0,{});key=frozen.operation_id
  assert(type(key)=='string' and op.action=='dispatch' and op.operation_id==key and key==frozen.scope.commitment_id
   and op.commitment_id==key and op.expected_version==2 and frozen.scope.boot_id==N.boot_id and not attempted[key])
  assert(first~=second and N.confirmed(first) and N.confirmed(second))
  for i,p in ipairs({first,second})do
   local a=i==1 and frozen.scope.supplier or frozen.scope.recipient
   assert(p:GetGUIDLow()==a.character_guid and N.generation(p)==a.generation and AI_MMO.cached_playerbot_soul(p)==a.soul_id)
  end
  refs={C.capture(first),C.capture(second)};assert(refs[1] and refs[2])
 end)
 if not ok then return false end
 attempted[key]=true;F.active=F.active+1;F.count=F.count+1;local done=false
 local function finish(outcome)if done then return end;done=true;F.active=F.active-1;pcall(callback,outcome)end
 local function ack(status,raw)
  if done then return end
  local parsed,reply=pcall(AI_MMO.production_decode,raw)
  if status~=200 or not parsed or type(reply)~='table'then finish('dispatch_unconfirmed');return end
  local resolved,a,b=pcall(function()return C.resolve(refs[1]),C.resolve(refs[2])end)
  if not resolved or not a or not b or not N.ready or N.boot_id~=frozen.scope.boot_id then finish('actor_changed');return end
  local called,submitted,outcome=pcall(S.sendDiscovered,a,b,frozen,reply)
  if not called then finish('native_indeterminate');return end
  finish(outcome or (submitted and 'native_indeterminate' or 'dispatch_rejected'))
 end
 local scheduled,timer=pcall(CreateLuaEvent,function()finish('dispatch_unconfirmed')end,4000,1)
 if not scheduled or not timer then finish('dispatch_unconfirmed');return true end
 local sent,queued=pcall(AI_MMO.sidecar_post_async,'/living-world/native/meeting-rendezvous/dispatch',op,nil,ack)
 if not sent or not queued then ack(0,nil)end
 return true
end
