local uuid='11111111-1111-4111-8111-111111111111'
local dynamic=arg and arg[1]=='discovered'
local dynamicEnabled=true
os.getenv=function(key)
 if key=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED'then return '1'end
 if key=='AI_MMO_RENDEZVOUS_TRIAL_ID'then return uuid end
 if key=='AI_MMO_DYNAMIC_MEETINGS_ENABLED'then return dynamicEnabled and '1' or '0'end
end
os.time=function()return 10 end
local first={GetGUIDLow=function()return 70 end};local second={GetGUIDLow=function()return 80 end}
local expected,reply,claims,sends,startResult
local function reset()
 claims,sends,startResult=0,{},true
 local scope={commitment_id=uuid,boot_id=uuid,supplier={soul_id=7,character_guid=70,generation=1},
  recipient={soul_id=8,character_guid=80,generation=1},terms={kind='rendezvous',meeting={spawn_id=30,map_id=0,phase_mask=1,x=0,y=0,z=0}}}
 expected={operation_id=uuid,scope=scope,expires_ms=30000}
 reply={command_authorized=true,duplicate=false,state='indeterminate',version=3,
  dispatch={operation_id=uuid,scope=scope,issued_ms=10000,expires_ms=30000}}
 AI_MMO={native_sessions={ready=true,boot_id=uuid,confirmed=function()return true end,enrolled=function()return true end,generation=function()return 1 end},
  chat_runtime={actor_kind=function()return 'playerbot'end},cached_playerbot_soul=function(p)return p==first and 7 or 8 end}
 for _,p in ipairs({first,second})do
  p.ReadRendezvousReadiness=function(self)return {operation_id=uuid,character_guid=self:GetGUIDLow(),eligible=true,attempted=false,meeting=scope.terms.meeting}end
 end
 first.StartRendezvousPair=function(self,peer,operation,spawn)
  assert(claims==1 and self==first and peer==second and operation==uuid and spawn==30)
  if startResult then sends={70,80} end
  return startResult
 end
 os.execute=function(command)assert(command=='mkdir -m 700 /azerothcore/env/dist/logs/ai-mmo-rendezvous-'..uuid..'.once 2>/dev/null');claims=claims+1;return true end
 assert(loadfile('lua/scripts/25_production_json.lua'))();assert(loadfile('lua/scripts/31_rendezvous_send.lua'))()
end
local function send()local f=AI_MMO.rendezvous_send;return (dynamic and f.sendDiscovered or f.send)(first,second,expected,reply)end
reset();local ok,status=send();assert(ok and status=='commands_submitted' and #sends==2);assert(not send() and claims==1)
reset();reply.duplicate=true;assert(not send() and claims==0)
reset();reply.command_authorized=false;assert(not send() and claims==0)
reset();reply.dispatch.operation_id='invalid';assert(not send() and claims==0)
reset();reply.version=4;assert(not send() and claims==0)
reset();reply.dispatch.expires_ms=11000;expected.expires_ms=11000;assert(not send() and claims==0)
reset();AI_MMO.native_sessions.generation=function()return 2 end;assert(not send() and claims==0)
reset();second.ReadRendezvousReadiness=function()return nil end;assert(not send() and claims==0 and #sends==0)
reset();os.execute=function()claims=claims+1;return nil end;assert(not send() and #sends==0)
reset();first.StartRendezvousPair=function()error('uncertain send')end;ok,status=send()
assert(ok and status=='native_indeterminate' and #sends==0 and not send() and claims==1)
reset();startResult=false;ok,status=send()
assert(ok and status=='native_indeterminate' and #sends==0 and not send() and claims==1)
-- Recreating the Lua module cannot bypass the durable marker after a restart.
assert(loadfile('lua/scripts/31_rendezvous_send.lua'))();os.execute=function()return nil end
assert(not send() and #sends==0)
if dynamic then
 reset();dynamicEnabled=false;assert(not send() and claims==0);dynamicEnabled=true
 reset();expected.scope.commitment_id='22222222-2222-4222-8222-222222222222';reply.dispatch.scope.commitment_id=expected.scope.commitment_id
 assert(not send() and claims==0)
 reset();AI_MMO.rendezvous_send.dynamic_count=1000;assert(not send() and claims==0)
end
print('PASS rendezvous sender: exact authorization, preflight both actors, marker-before-send, partial failure and restart no replay; doubles only')
