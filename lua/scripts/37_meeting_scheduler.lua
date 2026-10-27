-- Advisory ready-plan polling and bounded handoff into permit/agreement/watch.
-- Every authority-bearing stage re-reads durable state; this loop never invents
-- scope, consent, movement, arrival or delivery.
local S={busy=false,attempts=0,started=0,arrivals=0,failed=0,outcome='disabled'};AI_MMO.meeting_scheduler=S
local attempted={}
local nextDiscovery=0
local function integer(v,lo,hi)return type(v)=='number' and v%1==0 and v>=lo and v<=hi end
local function enabled()return os.getenv('AI_MMO_DYNAMIC_MEETINGS_ENABLED')=='1' and os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')=='1'end
local function setOutcome(value)
 if S.outcome~=value then S.outcome=value;print('[ai-mmo] meeting_scheduler outcome='..value)end
end
local function players(guid1,guid2)
 local function direct(guid)
  if type(GetPlayerByGUID)~='function'then return end
  local ok,p=pcall(GetPlayerByGUID,guid)
  if ok and p and p:GetGUIDLow()==guid then return p end
 end
 local first,second=direct(guid1),direct(guid2)
 if first and second then return first,second end
 local world=GetPlayersInWorld() or {}
 local scanLimit=tonumber(AI_MMO.chat_runtime and AI_MMO.chat_runtime.MAX_PLAYERS) or #world
 for i=1,math.min(#world,scanLimit)do local p=world[i];local guid=p:GetGUIDLow()
  if not first and guid==guid1 then first=p end;if not second and guid==guid2 then second=p end
  if first and second then break end
 end
 return first,second
end
local function actors(intent)
 local s=type(intent)=='table' and intent.scope
 if type(s)~='table' or type(s.supplier)~='table' or type(s.recipient)~='table'then return end
 return players(s.supplier.character_guid,s.recipient.character_guid)
end
function S.tick()
 local N,P,A,W=AI_MMO.native_sessions,AI_MMO.meeting_permits,AI_MMO.meeting_agreement,AI_MMO.meeting_watch
 if N and type(N.tick)=='function'then pcall(N.tick)end
 if not enabled() or S.busy or S.attempts>=1000 or not N or not N.ready or not P or not A or not W
  or type(P.request)~='function' or type(A.start)~='function' or type(W.start)~='function'
  or type(AI_MMO.sidecar_request_async)~='function' or type(AI_MMO.production_decode)~='function'then return false end
 local boot=N.boot_id;if type(boot)~='string' or #boot~=36 or boot:find('[^0-9a-f%-]')then return false end
 S.busy=true;local done=false
 local function finish(outcome)if done then return end;done=true;S.busy=false;setOutcome(outcome);if outcome:match('unconfirmed$')then S.failed=S.failed+1 end end
 local function resolve(intent)
  local first,second=actors(intent);if not first or not second then return end
  return first,second
 end
 local function process(status,raw)
  local decoded,r=pcall(AI_MMO.production_decode,raw)
  if status~=200 or not decoded or type(r)~='table' or r.boot_id~=boot or N.boot_id~=boot or not N.ready
   or r.revalidation_required~=true or r.command_authorized~=false or r.native_offer_required~=true
   or type(r.plans)~='table' or #r.plans>2 then finish('ready_plans_unconfirmed');return end
  local selected
  for _,plan in ipairs(r.plans)do
   local s=type(plan)=='table' and plan.scope
   if type(s)~='table' or plan.operation_id~=s.commitment_id or s.boot_id~=boot
    or not integer(plan.expires_ms,os.time()*1000+5001,os.time()*1000+300001)
    or type(s.supplier)~='table' or type(s.recipient)~='table'
    or not integer(s.supplier.character_guid,1,9007199254740991)
    or not integer(s.recipient.character_guid,1,9007199254740991)then finish('ready_plans_unconfirmed');return end
   if not attempted[plan.operation_id] then selected=plan;break end
  end
  if not selected then
   -- Some loaded realms exhaust a standalone timer slot while 1,000 bodies
   -- initialize. Reuse this already-live coordinator at the original bounded
   -- cadence so meeting discovery cannot remain silently stranded.
   local discovery=AI_MMO.meeting_site_discovery
   if os.time()>=nextDiscovery and discovery and type(discovery.tick)=='function'then
    nextDiscovery=os.time()+60
    pcall(discovery.tick)
   end
   finish('no_ready_plan');return
  end
  local first,second=resolve(selected);if not first or not second then finish('actors_unavailable');return end
  local operation=selected.operation_id;attempted[operation]=true;S.attempts=S.attempts+1
  local requested=P.request(first,second,operation,function(permitOutcome,intent)
   if done then return end
   if permitOutcome~='permit_installed' or type(intent)~='table' or intent.operation_id~=operation then
    if permitOutcome=='permit_load_unready_unconfirmed' or permitOutcome=='permit_actor_ineligible_unconfirmed'then
     attempted[operation]=nil
    end
    finish(type(permitOutcome)=='string' and permitOutcome:match('^permit_[a-z_]+_unconfirmed$') and permitOutcome or 'permit_unconfirmed');return
   end
   local a,b=resolve(intent);if not a or not b then finish('actors_unavailable');return end
   local agreed=A.start(a,b,intent,function(agreementOutcome,expected)
    if done then return end
    if agreementOutcome~='commands_submitted' or type(expected)~='table'then finish('agreement_unconfirmed');return end
    local p,q=resolve(expected);if not p or not q then finish('actors_unavailable');return end
    local watched=W.start(p,q,expected,function(watchOutcome,event)
     if watchOutcome=='meeting_observed'then
      S.arrivals=S.arrivals+1;setOutcome('meeting_observed')
      local delivery=AI_MMO.dynamic_delivery
      local x,y=resolve(expected)
      if not delivery or type(delivery.start)~='function' or not x or not y
       or not delivery.start(x,y,expected,event,function(outcome)setOutcome(outcome)end)then setOutcome('delivery_preflight_rejected')end
     elseif watchOutcome=='meeting_handed_off'then setOutcome('meeting_handed_off')
     else setOutcome(watchOutcome) end
    end)
    if not watched then finish('watch_unconfirmed');return end
    S.started=S.started+1;finish('watch_started')
   end)
   if not agreed then finish('agreement_unconfirmed')end
  end)
  if not requested then finish('permit_unconfirmed')end
 end
 local function received(status,raw)if done then return end;if not pcall(process,status,raw)then finish('ready_plans_unconfirmed')end end
 local scheduled,timer=pcall(CreateLuaEvent,function()received(0,nil)end,4000,1)
 if not scheduled or not timer then finish('ready_plans_unconfirmed');return false end
 local sent,queued=pcall(AI_MMO.sidecar_request_async,'GET','/living-world/native/meeting-plans/ready?boot_id='..boot,nil,nil,received)
 if not sent or not queued then received(0,nil)end
 return true
end
if enabled()then
 setOutcome('waiting')
 CreateLuaEvent(function()if not pcall(S.tick)then S.busy=false;S.failed=S.failed+1;setOutcome('ready_plans_unconfirmed')end end,2000,0)
end
