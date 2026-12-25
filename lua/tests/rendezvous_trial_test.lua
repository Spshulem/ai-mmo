local id='11111111-1111-4111-8111-111111111111'
local env,now,manifest,claims,calls,marker,online,ready
os.getenv=function(k)return env[k]end;os.time=function()return now end
local originalOpen=io.open
io.open=function(path,mode)
 if path:find('/azerothcore/',1,true)then
  assert(path=='/azerothcore/env/dist/logs/ai-mmo-rendezvous-'..id..'.json')
  if not manifest then return end
  return {read=function(_,n)assert(n==8193);return 'manifest'end,close=function()end}
 end
 return originalOpen(path,mode)
end
os.execute=function(command)assert(command:find('controller-'..id..'.once',1,true));claims=claims+1;return marker end
function CreateLuaEvent()return 1 end
local first={GetGUIDLow=function()return 70 end};local second={GetGUIDLow=function()return 80 end}
GetPlayersInWorld=function()return online and {first,second} or {first}end
local function reset()
 now,claims,calls,marker,online=10,0,0,true,true
 ready=true
 for _,p in ipairs({first,second})do p.ReadRendezvousReadiness=function(self,operation,spawn)
  if not ready then return nil end
  return {operation_id=operation,character_guid=self:GetGUIDLow(),eligible=true,attempted=false,
   observed_ms=now*1000+500,meeting={spawn_id=spawn}}
 end end
 env={AI_MMO_RENDEZVOUS_TRIAL_ENABLED='1',LIVING_WORLD_NATIVE_EVIDENCE_ENABLED='1',
  AI_MMO_RENDEZVOUS_TRIAL_ID=id,AI_MMO_RENDEZVOUS_DEADLINE_UNIX='100'}
 manifest={operation_id=id,expires_ms=50000,scope={boot_id=id,supplier={soul_id=7,character_guid=70,generation=1},
  recipient={soul_id=8,character_guid=80,generation=1},terms={meeting={spawn_id=123}}},decisions={['7']='meet',['8']='meet'}}
 AI_MMO={native_sessions={ready=true,boot_id=id,enrolled=function()return true end,confirmed=function()return true end,generation=function()return 1 end},
  chat_runtime={actor_kind=function()return 'playerbot'end},cached_playerbot_soul=function(p)return p==first and 7 or 8 end,
  production_decode=function()return manifest end,rendezvous_agreement={start=function(a,b,intent,decisions,cb)
   assert(a==first and b==second and intent.scope==manifest.scope and decisions[7]=='meet' and decisions[8]=='meet')
   calls=calls+1;cb('commands_submitted');return true
  end}}
 assert(loadfile('lua/scripts/35_rendezvous_trial.lua'))()
end
reset();AI_MMO.rendezvous_trial.tick();AI_MMO.rendezvous_trial.tick();assert(calls==1 and claims==1)
reset();manifest=nil;AI_MMO.rendezvous_trial.tick();assert(calls==0 and claims==0)
reset();manifest.scope.boot_id='retired';AI_MMO.rendezvous_trial.tick();assert(calls==0 and claims==0)
reset();manifest.decisions['8']='decline';AI_MMO.rendezvous_trial.tick();assert(calls==0 and claims==0)
reset();online=false;AI_MMO.rendezvous_trial.tick();assert(calls==0 and claims==0)
reset();manifest.scope.recipient.generation=2;AI_MMO.rendezvous_trial.tick();assert(calls==0 and claims==0)
reset();now=100;AI_MMO.rendezvous_trial.tick();assert(calls==0 and claims==0)
reset();marker=false;AI_MMO.rendezvous_trial.tick();assert(calls==0 and claims==1)
reset();ready=false;AI_MMO.rendezvous_trial.tick();assert(calls==0 and claims==0 and AI_MMO.rendezvous_trial.enabled)
ready=true;AI_MMO.rendezvous_trial.tick();assert(calls==1 and claims==1)
reset();second.ReadRendezvousReadiness=function()return nil end;AI_MMO.rendezvous_trial.tick();assert(calls==0 and claims==0)
reset();env.AI_MMO_RENDEZVOUS_TRIAL_ENABLED='0';assert(loadfile('lua/scripts/35_rendezvous_trial.lua'))()
assert(not AI_MMO.rendezvous_trial.enabled)
print('PASS rendezvous trial: explicit bilateral decisions, current sessions, expiry and persistent one-attempt guard; doubles only')
local reply,ack,requests
local function modelReset()
 reset();env.AI_MMO_RENDEZVOUS_DECISION_SOURCE='model'
 manifest.decision_source='model';manifest.decisions=nil;manifest.scope.commitment_id=id
 requests=0;reply={commitment_id=id,boot_id=id,expires_ms=49000,command_authorized=false,native_offer_required=true,
  choices={{soul_id=7,choice='meet'},{soul_id=8,choice='meet'}}}
 AI_MMO.production_decode=function(raw)if raw=='reply'then return reply end;return manifest end
 AI_MMO.sidecar_post_async=function(path,body,_,callback)
  assert(path=='/living-world/native/rendezvous/choices' and body==manifest.scope);requests=requests+1;ack=callback;return true
 end
 assert(loadfile('lua/scripts/35_rendezvous_trial.lua'))()
end
modelReset();AI_MMO.rendezvous_trial.tick();AI_MMO.rendezvous_trial.tick();assert(requests==1 and calls==0 and claims==0)
ack(200,'reply');ack(200,'reply');AI_MMO.rendezvous_trial.tick();assert(calls==1 and claims==1 and manifest.expires_ms==49000)
for _,choice in ipairs({'decline','defer'})do
 modelReset();AI_MMO.rendezvous_trial.tick();reply.choices[2].choice=choice;ack(200,'reply');AI_MMO.rendezvous_trial.tick();assert(calls==0 and claims==0)
end
modelReset();AI_MMO.rendezvous_trial.tick();ack(409,nil);AI_MMO.rendezvous_trial.tick();assert(requests==2 and claims==0)
modelReset();AI_MMO.rendezvous_trial.tick();reply.choices[2].soul_id=7;ack(200,'reply');AI_MMO.rendezvous_trial.tick();assert(calls==0 and claims==0)
modelReset();AI_MMO.rendezvous_trial.tick();ack(200,'reply');now=45;AI_MMO.rendezvous_trial.tick();assert(calls==0 and claims==0)
modelReset();AI_MMO.rendezvous_trial.tick();ack(200,'reply');ready=false;AI_MMO.rendezvous_trial.tick();assert(calls==0 and claims==0)
modelReset();AI_MMO.rendezvous_trial.tick();ack(200,'reply');manifest.scope.recipient.generation=2;AI_MMO.rendezvous_trial.tick();assert(calls==0 and claims==0)
modelReset();manifest.decision_source='operator';AI_MMO.rendezvous_trial.tick();assert(requests==0 and claims==0)
print('PASS model meeting consumption: independent choices, decline/defer, duplicates, stale/changed actors and native readiness; doubles only')
