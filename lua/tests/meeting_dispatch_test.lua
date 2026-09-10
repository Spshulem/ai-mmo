local id='11111111-1111-4111-8111-111111111111'
local first={GetGUIDLow=function()return 70 end};local second={GetGUIDLow=function()return 80 end}
local expected,op,request,timer,outcomes,sends,live,enabled
os.getenv=function()return enabled and '1' or '0'end
local function reset()
 enabled=true;live=true;outcomes={};sends=0
 expected={operation_id=id,expires_ms=30000,scope={commitment_id=id,boot_id=id,
  supplier={soul_id=7,character_guid=70,generation=1},recipient={soul_id=8,character_guid=80,generation=1}}}
 op={action='dispatch',operation_id=id,commitment_id=id,expected_version=2,actor_soul_id=7,evidence_id=id}
 AI_MMO={native_sessions={ready=true,boot_id=id,confirmed=function()return true end,generation=function()return 1 end},
  cached_playerbot_soul=function(p)return p==first and 7 or 8 end,
  chat_runtime={capture=function(p)return p:GetGUIDLow()end,resolve=function(ref)if live then return ref==70 and first or second end end},
  production_decode=function()return {}end,
  sidecar_post_async=function(path,body,headers,cb)assert(path=='/living-world/native/meeting-rendezvous/dispatch' and body.action=='dispatch' and not headers);request=cb;return true end,
  rendezvous_send={sendDiscovered=function(a,b,intent,reply)assert(a==first and b==second and intent.operation_id==id);sends=sends+1;return true,'commands_submitted'end}}
 CreateLuaEvent=function(cb)timer=cb;return 1 end
 assert(loadfile('lua/scripts/34_meeting_dispatch.lua'))()
end
local function start()return AI_MMO.meeting_dispatch.start(first,second,expected,op,function(v)outcomes[#outcomes+1]=v end)end
reset();assert(start() and not start());request(200,'ok');timer();assert(sends==1 and outcomes[1]=='commands_submitted' and not start())
reset();assert(start());live=false;request(200,'ok');assert(sends==0 and outcomes[1]=='actor_changed')
reset();assert(start());timer();request(200,'late');assert(sends==0 and outcomes[1]=='dispatch_unconfirmed' and not start())
reset();AI_MMO.rendezvous_send.sendDiscovered=function()error('uncertain')end;assert(start());request(200,'ok');assert(outcomes[1]=='native_indeterminate' and not start())
reset();enabled=false;assert(not start());enabled=true
reset();op.commitment_id='22222222-2222-4222-8222-222222222222';assert(not start())
reset();expected.scope.commitment_id='22222222-2222-4222-8222-222222222222';assert(not start())
reset();AI_MMO.meeting_dispatch.active=20;assert(not start())
reset();AI_MMO.meeting_dispatch.count=1000;assert(not start())
reset();CreateLuaEvent=function()return nil end;assert(start() and outcomes[1]=='dispatch_unconfirmed' and not start())
print('PASS discovered dispatch: stored-operation identity, bounded request, fresh actor resolution, timeout and uncertain-send no replay')
