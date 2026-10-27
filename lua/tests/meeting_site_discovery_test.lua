local id='11111111-1111-4111-8111-111111111111'
local timers,reply,ack,complete,published,enabled,players,queued,planAck,planRequests
os.getenv=function(k)if k=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED'then return '1'else return enabled end end
function CreateLuaEvent(cb,ms,n)timers[ms]=cb;return 1 end
function GetPlayersInWorld()return players end
local function reset()
 timers={};published=0;enabled='1';queued=true;planRequests=0
 players={{GetGUIDLow=function()return 70 end},{GetGUIDLow=function()return 80 end}}
 reply={boot_id=id,command_authorized=false,revalidation_required=true,opportunities={
  {supplier={character_guid=70},recipient={character_guid=80}}}}
 AI_MMO={native_sessions={ready=true,boot_id=id},production_decode=function()return reply end,
  meeting_site_publish={publish=function(a,b,q,cb)
   assert(a==players[1] and b==players[2] and q==reply.opportunities[1]);published=published+1;complete=cb;return true
  end},sidecar_post_async=function(path,body,headers,cb)
   assert(path=='/living-world/native/meeting-plans' and body.event_id==id and not headers)
   planRequests=planRequests+1;planAck=cb;return true
  end,sidecar_request_async=function(method,path,body,headers,cb)
   assert(method=='GET' and path=='/living-world/native/delivery-opportunities?boot_id='..id and not body and not headers)
   ack=cb;return queued
  end}
 assert(loadfile('lua/scripts/32_meeting_site_discovery.lua'))()
end
local function tick()AI_MMO.meeting_site_discovery.tick()end
local function outcome()return AI_MMO.meeting_site_discovery.outcome end
reset();tick();ack(200,'ok');ack(200,'ok');timers[4000]();assert(published==1 and AI_MMO.meeting_site_discovery.busy)
complete('site_recorded',id);assert(planRequests==1 and AI_MMO.meeting_site_discovery.busy)
reply={command_authorized=false,native_offer_required=true,state='current'};planAck(200,'ok');planAck(200,'ok')
assert(outcome()=='plan_recorded' and not AI_MMO.meeting_site_discovery.busy)
reset();tick();ack(200,'ok');complete('site_recorded',id);timers[4000]();planAck(200,'late');assert(outcome()=='plan_unconfirmed')
reset();tick();timers[4000]();ack(200,'late');assert(published==0 and outcome()=='discovery_unavailable')
reset();tick();AI_MMO.native_sessions.boot_id='changed';ack(200,'ok');assert(published==0)
reset();reply.command_authorized=true;tick();ack(200,'ok');assert(published==0)
reset();reply.opportunities={};tick();ack(200,'ok');assert(outcome()=='no_current_opportunity')
reset();players={};tick();ack(200,'ok');assert(outcome()=='actors_unavailable')
reset();players[1].GetGUIDLow=function()error('gone')end;tick();ack(200,'ok');assert(outcome()=='discovery_unconfirmed' and not AI_MMO.meeting_site_discovery.busy)
reset();queued=false;tick();assert(outcome()=='discovery_unavailable')
reset();enabled='0';timers={};assert(loadfile('lua/scripts/32_meeting_site_discovery.lua'))();assert(not next(timers) and outcome()=='disabled')
print('PASS meeting site discovery: opt-in, fresh boot, bounded selection, timeout, late callbacks and actor exceptions; no travel')
