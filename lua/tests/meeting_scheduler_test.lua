local id='11111111-1111-4111-8111-111111111111';local boot='22222222-2222-4222-8222-222222222222'
local first={GetGUIDLow=function()return 70 end};local second={GetGUIDLow=function()return 80 end}
local requests,timers,permit,agreement,watch,enabled,discoveries
os.time=function()return 10 end;os.getenv=function()return enabled and '1' or '0'end
GetPlayersInWorld=function()return {first,second}end
local scope={commitment_id=id,boot_id=boot,supplier={soul_id=7,character_guid=70,generation=1},recipient={soul_id=8,character_guid=80,generation=1}}
local function reset()
 enabled=true;requests={};timers={};permit=nil;agreement=nil;watch=nil;discoveries=0
 AI_MMO={native_sessions={ready=true,boot_id=boot},production_decode=function(raw)return raw end,
  sidecar_request_async=function(method,path,body,headers,cb)requests[#requests+1]={method,path,cb};return true end,
  meeting_permits={request=function(a,b,operation,cb)assert(a==first and b==second and operation==id);permit=cb;return true end},
  meeting_agreement={start=function(a,b,intent,cb)assert(a==first and b==second and intent.operation_id==id);agreement=cb;return true end},
  meeting_watch={start=function(a,b,intent,cb)assert(a==first and b==second and intent.operation_id==id);watch=cb;return true end},
  meeting_site_discovery={tick=function()discoveries=discoveries+1 end},
  dynamic_delivery={start=function(a,b,intent,event,cb)assert(a==first and b==second and intent.operation_id==id and event==id);cb('trade_reconciled');return true end}}
 CreateLuaEvent=function(fn,delay,repeats)timers[#timers+1]={fn,delay,repeats};return #timers end
 assert(loadfile('lua/scripts/37_meeting_scheduler.lua'))()
end
local ready={boot_id=boot,revalidation_required=true,command_authorized=false,native_offer_required=true,
 plans={{operation_id=id,expires_ms=310000,scope=scope}}}
reset();assert(AI_MMO.meeting_scheduler.tick());requests[1][3](200,ready);permit('permit_load_unready_unconfirmed')
assert(AI_MMO.meeting_scheduler.outcome=='permit_load_unready_unconfirmed' and AI_MMO.meeting_scheduler.failed==1)
assert(AI_MMO.meeting_scheduler.tick());requests[2][3](200,ready);assert(permit,'transient load denial retries the same immutable plan')
permit('permit_actor_ineligible_unconfirmed');assert(AI_MMO.meeting_scheduler.outcome=='permit_actor_ineligible_unconfirmed')
assert(AI_MMO.meeting_scheduler.tick());requests[3][3](200,ready);assert(permit,'transient actor eligibility denial retries the same immutable plan')
reset();assert(AI_MMO.meeting_scheduler.tick() and #requests==1)
assert(requests[1][1]=='GET' and requests[1][2]=='/living-world/native/meeting-plans/ready?boot_id='..boot);requests[1][3](200,ready)
permit('permit_installed',{operation_id=id,scope=scope,expires_ms=310000});agreement('commands_submitted',{operation_id=id,scope=scope,expires_ms=310000})
assert(watch and AI_MMO.meeting_scheduler.outcome=='watch_started' and AI_MMO.meeting_scheduler.started==1)
watch('meeting_observed',id);assert(AI_MMO.meeting_scheduler.outcome=='trade_reconciled')
assert(AI_MMO.meeting_scheduler.tick());requests[2][3](200,ready);assert(AI_MMO.meeting_scheduler.outcome=='no_ready_plan' and discoveries==1)
assert(AI_MMO.meeting_scheduler.tick());requests[3][3](200,{boot_id=boot,revalidation_required=true,command_authorized=false,native_offer_required=true,plans={}})
assert(discoveries==1,'discovery fallback retains its 60-second cadence')
reset();assert(AI_MMO.meeting_scheduler.tick());requests[1][3](200,{boot_id=boot,revalidation_required=true,command_authorized=true,native_offer_required=true,plans={}})
assert(AI_MMO.meeting_scheduler.outcome=='ready_plans_unconfirmed')
reset();enabled=false;assert(not AI_MMO.meeting_scheduler.tick() and #requests==0)
print('PASS meeting scheduler: advisory ready-plan polling, exact actors, permit-agreement-watch sequence and one attempt per plan')
