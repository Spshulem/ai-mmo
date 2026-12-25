-- Bounded observation loop. No models, manifests, reservations or travel.
local O={busy=false,outcome='disabled',cursor=0};AI_MMO.meeting_site_discovery=O
if os.getenv('AI_MMO_MEETING_SITE_DISCOVERY_ENABLED')~='1' or os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1'then return end
local function setOutcome(value)
 if O.outcome~=value then O.outcome=value;print('[ai-mmo] meeting_site_discovery outcome='..value)end
end
setOutcome('waiting')
function O.tick()
 local N,F=AI_MMO.native_sessions,AI_MMO.meeting_site_publish
 if O.busy or not N or not N.ready or not F or type(AI_MMO.sidecar_request_async)~='function' or type(AI_MMO.production_decode)~='function'then return end
 local boot=N.boot_id
 if type(boot)~='string' or #boot~=36 or boot:find('[^0-9a-f%-]')then return end
 O.busy=true;local handled=false
 local function process(status,raw)
  local parsed,r=pcall(AI_MMO.production_decode,raw)
  if status~=200 or not parsed or type(r)~='table' or not N.ready or N.boot_id~=boot or r.boot_id~=boot
   or r.command_authorized~=false or r.revalidation_required~=true or type(r.opportunities)~='table' or #r.opportunities>20 then
   O.busy=false;setOutcome('discovery_unavailable');return
  end
  if #r.opportunities==0 then O.busy=false;setOutcome('no_current_opportunity');return end
  O.cursor=O.cursor%#r.opportunities+1
  local q=r.opportunities[O.cursor]
  if type(q)~='table' or type(q.supplier)~='table' or type(q.recipient)~='table'then O.busy=false;setOutcome('invalid_opportunity');return end
  local function direct(guid)
   if type(GetPlayerByGUID)~='function'then return end
   local ok,p=pcall(GetPlayerByGUID,guid)
   if ok and p and p:GetGUIDLow()==guid then return p end
  end
  local first,second=direct(q.supplier.character_guid),direct(q.recipient.character_guid)
  if not first or not second then
   local players=GetPlayersInWorld() or {}
   local scanLimit=tonumber(AI_MMO.chat_runtime and AI_MMO.chat_runtime.MAX_PLAYERS) or #players
   for i=1,math.min(#players,scanLimit)do
    local p=players[i];local guid=p:GetGUIDLow()
    if not first and guid==q.supplier.character_guid then first=p end
    if not second and guid==q.recipient.character_guid then second=p end
    if first and second then break end
   end
  end
  if not first or not second then O.busy=false;setOutcome('actors_unavailable');return end
  local called,started=pcall(F.publish,first,second,q,function(outcome,event)
   if outcome~='site_recorded' or type(event)~='string' or type(AI_MMO.sidecar_post_async)~='function'then
     O.busy=false;setOutcome('site_unconfirmed');return
   end
   local finished=false
   local function planned(code,body)
    if finished then return end;finished=true;O.busy=false
    local decoded,plan=pcall(AI_MMO.production_decode,body)
    setOutcome(code==200 and decoded and type(plan)=='table' and plan.command_authorized==false
     and plan.native_offer_required==true and plan.state=='current' and N.boot_id==boot and N.ready
     and 'plan_recorded' or 'plan_unconfirmed')
   end
   local timed,handle=pcall(CreateLuaEvent,function()planned(0,nil)end,4000,1)
   if not timed or not handle then planned(0,nil);return end
   local sent,queued=pcall(AI_MMO.sidecar_post_async,'/living-world/native/meeting-plans',{event_id=event},nil,planned)
   if not sent or not queued then planned(0,nil)end
  end)
  if not called or not started then O.busy=false;setOutcome('site_unavailable')end
 end
 local function received(status,raw)
  if handled then return end;handled=true
  if not pcall(process,status,raw)then O.busy=false;setOutcome('discovery_unconfirmed')end
 end
 local scheduled,timer=pcall(CreateLuaEvent,function()received(0,nil)end,4000,1)
 if not scheduled or not timer then O.busy=false;return end
 local sent,queued=pcall(AI_MMO.sidecar_request_async,'GET','/living-world/native/delivery-opportunities?boot_id='..boot,nil,nil,received)
 if not sent or not queued then received(0,nil)end
end
CreateLuaEvent(function()if not pcall(O.tick)then O.busy=false;setOutcome('discovery_unconfirmed')end end,60000,0)
