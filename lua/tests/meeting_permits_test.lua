local id='11111111-1111-4111-8111-111111111111'
local enabled,now,reply,ack,timer,installs,requests,outcomes,live,first,second,duplicate
os.getenv=function()return enabled and '1' or '0'end
os.time=function()return now end
local function reset()
 enabled=true;now=10;installs=0;requests=0;outcomes={};live=true;duplicate=false
 first={GetGUIDLow=function()return 70 end};second={GetGUIDLow=function()return 80 end}
 first.InstallRendezvousPermit=function(self,peer,operation,spawn,expires)
  assert(self==first and peer==second and operation==id and spawn==123 and expires==310000)
  installs=installs+1;return {operation_id=operation,spawn_id=spawn,expires_ms=expires,command_authorized=false,duplicate=duplicate}
 end
 reply={operation_id=id,expires_ms=310000,command_authorized=false,native_offer_required=true,both_chose_meet=true,
  choices={{soul_id=7,choice='meet',expires_ms=310000},{soul_id=8,choice='meet',expires_ms=310000}},
  scope={commitment_id=id,boot_id=id,supplier={soul_id=7,character_guid=70,generation=1},recipient={soul_id=8,character_guid=80,generation=1},
   terms={kind='rendezvous',supplier_soul_id=7,recipient_soul_id=8,meeting={spawn_id=123}}}}
 AI_MMO={native_sessions={ready=true,boot_id=id,enrolled=function(s)return s==7 or s==8 end,confirmed=function()return live end,generation=function()return 1 end},
  cached_playerbot_soul=function(p)return p==first and 7 or 8 end,
  chat_runtime={capture=function(p)return p:GetGUIDLow()end,resolve=function(ref)if live then return ref==70 and first or second end end,actor_kind=function()return 'playerbot'end},
  production_decode=function()return reply end,
  sidecar_post_async=function(path,body,headers,cb)
   assert(path=='/living-world/native/meeting-plans/intent' and body.commitment_id==id and not body.scope and not headers)
   requests=requests+1;ack=cb;return true
  end}
 CreateLuaEvent=function(cb)timer=cb;return 1 end
 assert(loadfile('lua/scripts/33_meeting_permits.lua'))()
end
local function start()return AI_MMO.meeting_permits.request(first,second,id,function(outcome,intent)outcomes[#outcomes+1]={outcome,intent}end)end
local function unconfirmed()return #outcomes==1 and outcomes[1][1]:match('^permit_[a-z_]+_unconfirmed$')end
reset();assert(start() and not start());ack(200,'ok');ack(200,'duplicate');timer()
assert(installs==1 and #outcomes==1 and outcomes[1][1]=='permit_installed' and outcomes[1][2].command_authorized==false)
reply.scope.supplier.soul_id=99;assert(outcomes[1][2].scope.supplier.soul_id==7)
assert(AI_MMO.meeting_permits.active==0 and not start())
for _,change in ipairs({
 function()enabled=false end,function()live=false end,function()now=306 end,
 function()reply.command_authorized=true end,function()reply.both_chose_meet=false end,
 function()reply.choices[2].choice='decline'end,function()reply.choices[2].soul_id=7 end,
 function()reply.scope.recipient.generation=2 end,function()reply.scope.boot_id='changed'end,
 function()reply.scope.terms.meeting.spawn_id=-1 end,function()reply.expires_ms=999999 end,
 function()reply.scope.supplier.character_guid=80 end,
})do
 reset();assert(start());change();ack(200,'ok');assert(installs==0 and unconfirmed())
end
reset();assert(start());timer();ack(200,'late');assert(installs==0 and outcomes[1][1]=='permit_timeout_unconfirmed' and not start())
reset();duplicate=true;assert(start());ack(200,'ok');assert(installs==1 and outcomes[1][1]=='permit_duplicate_unconfirmed' and not start())
reset();first.InstallRendezvousPermit=function()installs=installs+1;error('uncertain')end
assert(start());ack(200,'ok');assert(installs==1 and outcomes[1][1]=='permit_native_rejected_unconfirmed' and not start())
reset();first.InstallRendezvousPermit=function()installs=installs+1;return nil,'load_unready'end
assert(start());ack(200,'ok');assert(installs==1 and outcomes[1][1]=='permit_load_unready_unconfirmed' and start())
reset();first.InstallRendezvousPermit=function()installs=installs+1;return nil,'actor_ineligible'end
assert(start());ack(200,'ok');assert(installs==1 and outcomes[1][1]=='permit_actor_ineligible_unconfirmed' and start())
reset();first.InstallRendezvousPermit=function()installs=installs+1;return nil,'private text must not propagate'end
assert(start());ack(200,'ok');assert(installs==1 and outcomes[1][1]=='permit_native_rejected_unconfirmed' and not start())
reset();enabled=false;assert(not start() and requests==0)
reset();AI_MMO.meeting_permits.active=20;assert(not start() and requests==0)
reset();AI_MMO.meeting_permits.count=1000;assert(not start() and requests==0)
reset();CreateLuaEvent=function()return nil end;assert(start() and requests==0 and not start())
reset();AI_MMO.sidecar_post_async=function()error('uncertain')end;assert(start() and not start() and #outcomes==1)
print('PASS discovered permits: exact plan request, bilateral intent, fresh bodies, bounded lifetime, timeout, duplicate/uncertain suppression; no travel')
