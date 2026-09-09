local id='11111111-1111-4111-8111-111111111111'
os.getenv=function(key)
 if key=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED'then return '1'end
 if key=='AI_MMO_RENDEZVOUS_TRIAL_ID'then return id end
end
local first={GetGUIDLow=function()return 70 end};local second={GetGUIDLow=function()return 80 end}
local expected,op,timers,requests,outcomes,sends,live
local function reset()
 timers,requests,outcomes,sends,live={},{},{},{},true
 expected={operation_id=id,expires_ms=30000,scope={commitment_id=id,boot_id=id,
  supplier={soul_id=7,character_guid=70,generation=1},recipient={soul_id=8,character_guid=80,generation=1}}}
 op={action='dispatch',operation_id=id,commitment_id=id,expected_version=2,actor_soul_id=7,evidence_id=id}
 AI_MMO={native_sessions={ready=true,boot_id=id,confirmed=function()return true end,generation=function()return 1 end},
  cached_playerbot_soul=function(p)return p==first and 7 or 8 end,
  chat_runtime={capture=function(p)return p:GetGUIDLow()end,resolve=function(ref)if live then return ref==70 and first or second end end},
  sidecar_post_async=function(path,body,_,cb)requests[#requests+1]={path=path,body=body,cb=cb};return true end,
  rendezvous_send={send=function(a,b,intent,reply)
   assert(a==first and b==second and intent.scope.supplier.soul_id==7)
   sends[#sends+1]=intent;return true,'commands_submitted'
  end}}
 CreateLuaEvent=function(fn)timers[#timers+1]=fn;return #timers end
 assert(loadfile('lua/scripts/25_production_json.lua'))();assert(loadfile('lua/scripts/32_rendezvous_dispatch.lua'))()
end
local function start()return AI_MMO.rendezvous_dispatch.start(first,second,expected,op,function(v)outcomes[#outcomes+1]=v end)end
reset();assert(start() and not start());assert(requests[1].path=='/living-world/native/rendezvous/dispatch')
expected.scope.supplier.soul_id=99;op.actor_soul_id=99
assert(requests[1].body.actor_soul_id==7);requests[1].cb(200,'{}');timers[1]()
assert(#sends==1 and #outcomes==1 and outcomes[1]=='commands_submitted' and not start())
reset();assert(start());timers[1]();requests[1].cb(200,'{}');assert(#sends==0 and #outcomes==1 and not start())
reset();assert(start());live=false;requests[1].cb(200,'{}');assert(#sends==0 and outcomes[1]=='actor_changed')
reset();assert(start());requests[1].cb(503,'{}');assert(#sends==0 and outcomes[1]=='dispatch_unconfirmed')
reset();CreateLuaEvent=function()return nil end;assert(not start() and #requests==0)
reset();AI_MMO.sidecar_post_async=function()error('uncertain request')end;assert(start() and not start())
assert(outcomes[1]=='dispatch_unconfirmed' and #sends==0)
reset();AI_MMO.rendezvous_send.send=function()error('uncertain native send')end;assert(start());requests[1].cb(200,'{}')
assert(outcomes[1]=='native_indeterminate' and not start())
print('PASS rendezvous dispatch callback: copied intent, fresh reference resolution, bounded request, late-response suppression and no retry; doubles only')
