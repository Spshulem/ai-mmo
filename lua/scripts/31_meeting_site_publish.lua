-- Publishes one observed destination, never consent or a movement command.
local F={busy=false};AI_MMO.meeting_site_publish=F
local function hasExactDeliveryStack(player,itemId,count)
 if type(itemId)~='number' or itemId%1~=0 or type(count)~='number' or count%1~=0 or count<1 then return false end
 for _,bag in ipairs({255,19,20,21,22})do
  local first,last=0,35
  if bag==255 then first,last=23,38 else
   local container=player:GetItemByPos(255,bag)
   if container then local size=container:GetBagSize();if type(size)~='number' or size%1~=0 or size<0 or size>36 then return false end;last=size-1
   else last=-1 end
  end
  for slot=first,last do
   local item=player:GetItemByPos(bag,slot)
   if item and item:GetEntry()==itemId and item:GetCount()==count and item:CanBeTraded()
    and not item:IsSoulBound() and not item:IsBoundAccountWide() and not player:HasQuestForItem(itemId) then return true end
  end
 end
 return false
end
local function uuid()
 local f=io.open('/proc/sys/kernel/random/uuid','r');if not f then return end
 local v=f:read('*l');f:close()
 if type(v)=='string' and v:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$')then return v end
end
function F.publish(first,second,opportunity,callback)
 local N,C,S=AI_MMO.native_sessions,AI_MMO.chat_runtime,AI_MMO.meeting_sites
 if os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1' or F.busy or not N or not N.ready or not C or not S or type(callback)~='function'
  or type(AI_MMO.sidecar_post_async)~='function' or type(AI_MMO.production_decode)~='function' or type(CreateLuaEvent)~='function' then return false end
 local ok,body=pcall(function()
  assert(opportunity.boot_id==N.boot_id and type(opportunity.checked_ms)=='number'
   and opportunity.checked_ms< (os.time()+1)*1000 and opportunity.checked_ms>=os.time()*1000-4000)
  assert(type(opportunity.terms)=='table' and hasExactDeliveryStack(first,opportunity.terms.item_id,opportunity.terms.count))
  local actors={}
  for i,p in ipairs({first,second})do
   local a=i==1 and opportunity.supplier or opportunity.recipient
   assert(N.confirmed(p) and C.actor_kind(p)=='playerbot' and N.enrolled(a.soul_id)
    and AI_MMO.cached_playerbot_soul(p)==a.soul_id and p:GetGUIDLow()==a.character_guid and N.generation(p)==a.generation)
   actors[i]={soul_id=a.soul_id,character_guid=a.character_guid,generation=a.generation}
  end
  local selected=S.choose(first,second);assert(selected and selected.boot_id==N.boot_id and selected.command_authorized==false)
  local site={};for _,k in ipairs({'first_guid','second_guid','observed_ms','spawn_id','map_id','phase_mask','x','y','z','first_distance','second_distance'})do site[k]=selected.site[k]end
  local event=uuid();assert(event)
  return {kind='meeting_site_observation',event_id=event,boot_id=selected.boot_id,supplier=actors[1],recipient=actors[2],site=site,
   terms={craft_operation_id=opportunity.terms.craft_operation_id,demand_id=opportunity.terms.demand_id,item_id=opportunity.terms.item_id,count=opportunity.terms.count}}
 end)
 if not ok then return false end
 F.busy=true;local done=false
 local function ack(status,raw)
  if done then return end;done=true;F.busy=false
  local parsed,r=pcall(AI_MMO.production_decode,raw)
  local confirmed=status==200 and parsed and type(r)=='table' and r.event_id==body.event_id and type(r.duplicate)=='boolean' and r.command_authorized==false
  pcall(callback,confirmed and 'site_recorded' or 'site_unconfirmed',body.event_id)
 end
 local scheduled,timer=pcall(CreateLuaEvent,function()ack(0,nil)end,4000,1)
 if not scheduled or not timer then F.busy=false;return false end
 local sent,queued=pcall(AI_MMO.sidecar_post_async,'/living-world/native/meeting-sites',body,nil,ack)
 if not sent or not queued then ack(0,nil)end
 return true
end
