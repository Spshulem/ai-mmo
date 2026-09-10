-- Synchronous native send only: call in the owning game callback after the
-- authenticated sidecar returns a fresh dispatch authorization. Never call
-- directly from a network worker or keep Player pointers across callbacks.
local F={used=false,dynamic_count=0};AI_MMO.rendezvous_send=F
local dynamic_attempted={}
local function id(v)return type(v)=='string' and v:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$')~=nil end
local function int(v,lo,hi)return type(v)=='number' and v%1==0 and v>=lo and v<=hi end
local function send(first,second,expected,reply,dynamic)
 local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
 local equal=AI_MMO.production_equal
 if (not dynamic and F.used) or not N or not N.ready or not C or type(equal)~='function'
  or os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1'
  or type(expected)~='table' or type(reply)~='table' or reply.command_authorized~=true
  or reply.duplicate~=false or reply.state~='indeterminate' or reply.version~=3 then return false,'not_authorized' end
 local d=reply.dispatch;local actors,spawn,operation
 local ok=pcall(function()
  assert(type(d)=='table' and id(d.operation_id) and d.operation_id==expected.operation_id
   and equal(d.scope,expected.scope))
  local s=d.scope;operation=d.operation_id;spawn=s.terms.meeting.spawn_id
  assert(dynamic and os.getenv('AI_MMO_DYNAMIC_MEETINGS_ENABLED')=='1' and operation==s.commitment_id
   or not dynamic and operation==os.getenv('AI_MMO_RENDEZVOUS_TRIAL_ID'))
  assert(not dynamic or (not dynamic_attempted[operation] and F.dynamic_count<1000))
  assert(id(s.commitment_id) and id(s.boot_id) and s.boot_id==N.boot_id and s.terms.kind=='rendezvous'
   and int(spawn,1,4294967295) and int(d.issued_ms,1,9007199254740991)
   and int(d.expires_ms,d.issued_ms+1,d.issued_ms+300000) and d.expires_ms==expected.expires_ms)
  local now=os.time()*1000
  -- Conservative deadline: never send during the final fractional second.
  assert(d.issued_ms<now+1000 and now+1000<d.expires_ms)
  actors={s.supplier,s.recipient}
  assert(first~=second and actors[1].soul_id~=actors[2].soul_id and actors[1].character_guid~=actors[2].character_guid)
  for i,p in ipairs({first,second})do
   local a=actors[i]
   assert(N.confirmed(p) and C.actor_kind(p)=='playerbot' and N.enrolled(a.soul_id)
    and AI_MMO.cached_playerbot_soul(p)==a.soul_id and p:GetGUIDLow()==a.character_guid and N.generation(p)==a.generation)
   local readiness=p:ReadRendezvousReadiness(operation,spawn)
   assert(type(readiness)=='table' and readiness.operation_id==operation and readiness.character_guid==a.character_guid
    and readiness.eligible==true and readiness.attempted==false and equal(readiness.meeting,s.terms.meeting))
  end
  assert(N.ready and N.boot_id==s.boot_id)
  for i,p in ipairs({first,second})do
   assert(N.confirmed(p) and p:GetGUIDLow()==actors[i].character_guid and N.generation(p)==actors[i].generation
    and AI_MMO.cached_playerbot_soul(p)==actors[i].soul_id)
  end
 end)
 if not ok then return false,'preflight_rejected' end
 -- Claim before either send. A crash between actors cannot rearm this pair.
 -- UUID validation above is mandatory before the fixed-path shell operation.
 local claimed,result=pcall(os.execute,'mkdir -m 700 /azerothcore/env/dist/logs/ai-mmo-rendezvous-'..operation..'.once 2>/dev/null')
 if not claimed or (result~=true and result~=0)then return false,'attempt_claim_unavailable' end
 if dynamic then dynamic_attempted[operation]=true;F.dynamic_count=F.dynamic_count+1 else F.used=true end
 local command='go rendezvous '..operation..' '..string.format('%.0f',spawn)
 for _,p in ipairs({first,second})do
  local sent=pcall(function()p:Whisper(command,0,p)end)
  if not sent then return true,'native_indeterminate' end
 end
 -- Whisper only queues a command; native observations must prove travel.
 return true,'commands_submitted'
end
function F.send(first,second,expected,reply)return send(first,second,expected,reply,false)end
function F.sendDiscovered(first,second,expected,reply)return send(first,second,expected,reply,true)end
