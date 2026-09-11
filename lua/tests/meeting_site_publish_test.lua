local id='11111111-1111-4111-8111-111111111111'
local first,second,opportunity,sent,ack,timer,callbacks,outcome,selected,enabled,reply
local originalOpen=io.open
io.open=function(path,mode)
 if path=='/proc/sys/kernel/random/uuid'then return {read=function()return id end,close=function()end}end
 return originalOpen(path,mode)
end
os.getenv=function(k)if k=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED'then return enabled end end
os.time=function()return 10 end
function CreateLuaEvent(cb,ms,n)assert(ms==4000 and n==1);timer=cb;return 1 end
local function reset()
 enabled='1';sent=0;callbacks=0;outcome=nil
 local item={GetEntry=function()return 41510 end,GetCount=function()return 1 end,CanBeTraded=function()return true end,
  IsSoulBound=function()return false end,IsBoundAccountWide=function()return false end}
 first={GetGUIDLow=function()return 70 end,GetItemByPos=function(_,bag,slot)if bag==255 and slot==23 then return item end end,
  HasQuestForItem=function()return false end}
 second={GetGUIDLow=function()return 80 end}
 opportunity={boot_id=id,checked_ms=10000,supplier={soul_id=7,character_guid=70,generation=1},recipient={soul_id=8,character_guid=80,generation=1},
  terms={craft_operation_id=id,demand_id=id,item_id=41510,count=1,ignored='private'}}
 selected={boot_id=id,command_authorized=false,site={first_guid=70,second_guid=80,observed_ms=10000,spawn_id=30,
  map_id=0,phase_mask=1,x=0,y=-1057.43994140625,z=402.97198486328125,first_distance=20,second_distance=30,ignored='private'}}
 reply={event_id=id,duplicate=false,command_authorized=false}
 AI_MMO={native_sessions={ready=true,boot_id=id,confirmed=function()return true end,enrolled=function()return true end,generation=function()return 1 end},
  chat_runtime={actor_kind=function()return 'playerbot'end},cached_playerbot_soul=function(p)return p==first and 7 or 8 end,
  meeting_sites={choose=function()return selected end},production_decode=function()return reply end,
  sidecar_post_async=function(path,body,_,cb)
   assert(path=='/living-world/native/meeting-sites' and body.site.y==selected.site.y and not body.site.ignored and not body.terms.ignored)
   assert(body.event_id==id and body.kind=='meeting_site_observation');sent=sent+1;ack=cb;return true
  end}
 assert(loadfile('lua/scripts/31_meeting_site_publish.lua'))()
end
local function publish()return AI_MMO.meeting_site_publish.publish(first,second,opportunity,function(value,event)assert(event==id);callbacks=callbacks+1;outcome=value end)end
reset();assert(publish());assert(not publish() and sent==1);ack(200,'ack');ack(200,'ack');assert(callbacks==1 and outcome=='site_recorded')
reset();assert(publish());timer();ack(200,'ack');assert(callbacks==1 and outcome=='site_unconfirmed' and not AI_MMO.meeting_site_publish.busy)
reset();assert(publish());reply.command_authorized=true;ack(200,'ack');assert(outcome=='site_unconfirmed')
reset();opportunity.checked_ms=1;assert(not publish() and sent==0)
reset();opportunity.supplier.generation=2;assert(not publish() and sent==0)
reset();first.GetItemByPos=function()end;assert(not publish() and sent==0)
reset();selected=nil;assert(not publish() and sent==0)
reset();enabled='0';assert(not publish() and sent==0)
print('PASS meeting site publisher: whitelisted observation, current actors, no duplicate callbacks, timeout, no fabricated site or authority')
