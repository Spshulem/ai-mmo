-- One bounded supply trial for an existing learned recipe. Never grants stock,
-- gold, skills or travel; waits for the two configured bots to meet naturally.
local T={enabled=false,busy=false,outcome='disabled'};AI_MMO.material_trade_trial=T
local function number(key,lo,hi)
 local n=tonumber(os.getenv('LIVING_WORLD_MATERIAL_TRADE_'..key));if n and n%1==0 and n>=lo and n<=hi then return n end
end
local trial=os.getenv('LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID') or ''
local craftOperation=os.getenv('LIVING_WORLD_MATERIAL_TRADE_CRAFT_OPERATION_ID') or ''
local supplierGuid,recipientGuid=number('SUPPLIER_GUID',1,4294967295),number('RECIPIENT_GUID',1,4294967295)
local spell,itemId=number('SPELL_ID',1,4294967295),number('ITEM_ID',1,4294967295)
local price,reserve,goldReserve=number('PRICE_COPPER',0,2147483647),number('SUPPLIER_RESERVE',0,100000),number('RECIPIENT_GOLD_RESERVE',0,2147483647)
local deadline=number('DEADLINE_UNIX',1,9007199254740991)
local meetingTrial=os.getenv('AI_MMO_RENDEZVOUS_TRIAL_ID') or ''
local meeting
local preparationAttempted=false
if os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1' or #trial~=36 or trial:find('[^0-9a-f%-]')
 or (craftOperation~='' and (#craftOperation~=36 or craftOperation:find('[^0-9a-f%-]')))
 or not supplierGuid or not recipientGuid or supplierGuid==recipientGuid or not spell or not itemId or not price or not reserve or not goldReserve
 or not deadline or deadline<=os.time() or deadline>os.time()+3600 then return end
T.enabled=true;T.outcome='waiting_for_recipe_suppliers'
local function stop(reason)T.enabled=false;T.busy=false;T.outcome=reason;print('[ai-mmo] material_trade_trial outcome='..reason)end
-- The agreement callback may forward only its first freshly recorded meeting.
-- This is a capped delivery caller, not an autonomous profession policy.
function T.meetingObserved(expected,event)
 if not T.enabled or T.busy or meeting or meetingTrial=='' or craftOperation=='' then return false end
 local ok,value=pcall(function()
  local scope=expected.scope;local terms=scope.terms
  assert(expected.operation_id==meetingTrial and type(event)=='string' and #event==36 and not event:find('[^0-9a-f%-]'))
  assert(scope.supplier.character_guid==supplierGuid and scope.recipient.character_guid==recipientGuid)
  assert(terms.craft_operation_id==craftOperation and terms.item_id==itemId)
  assert(type(terms.count)=='number' and terms.count%1==0 and terms.count>0 and terms.count<=20)
  assert(type(terms.demand_id)=='string' and scope.boot_id==AI_MMO.native_sessions.boot_id)
  return {operation=expected.operation_id,event=event,deadline=os.time()+4,boot=scope.boot_id,
   supplierGeneration=scope.supplier.generation,recipientGeneration=scope.recipient.generation,
   supplierSoul=scope.supplier.soul_id,recipientSoul=scope.recipient.soul_id,count=terms.count,demand=terms.demand_id}
 end)
 if not ok then return false end
 meeting=value
 if not pcall(T.tick)then stop('native_api_unavailable')end
 return true
end
function T.tick()
 if not T.enabled or T.busy then return end
 if os.time()>=deadline then stop('expired_without_attempt');return end
 if meetingTrial~='' and not meeting then return end -- never race ordinary acceptance against meeting reservations
 if meeting and os.time()>=meeting.deadline then stop('meeting_evidence_expired');return end
 local F,D,N,C=AI_MMO.material_trade,AI_MMO.item_demand,AI_MMO.native_sessions,AI_MMO.chat_runtime
 if not F or not D or not N or not N.ready or not C or D.busy then return end
 if F.used then stop('attempt_already_consumed');return end
 local s,r;local players=GetPlayersInWorld() or {}
 -- Tests and compatible older chat runtimes may not publish MAX_PLAYERS.
 -- The production bridge still supplies the bound; otherwise the already
 -- materialized player array is the finite scan limit.
 local scanLimit=tonumber(AI_MMO.chat_runtime.MAX_PLAYERS) or #players
 for i=1,math.min(#players,scanLimit)do
  local p=players[i]
  if N.confirmed(p) and C.actor_kind(p)=='playerbot'then
   if p:GetGUIDLow()==supplierGuid then s=p elseif p:GetGUIDLow()==recipientGuid then r=p end
  end
 end
 if not s or not r then return end
 if meeting and (N.boot_id~=meeting.boot or N.generation(s)~=meeting.supplierGeneration or N.generation(r)~=meeting.recipientGeneration
  or AI_MMO.cached_playerbot_soul(s)~=meeting.supplierSoul or AI_MMO.cached_playerbot_soul(r)~=meeting.recipientSoul)then stop('actor_changed');return end
 if not AI_MMO.profession_body_ready(s,false) or not AI_MMO.profession_body_ready(r,false) then return end
 local supplierSoul,recipientSoul=AI_MMO.cached_playerbot_soul(s),AI_MMO.cached_playerbot_soul(r)
 if not supplierSoul or not recipientSoul or not N.enrolled(supplierSoul) or not N.enrolled(recipientSoul) then stop('participant_not_enrolled');return end
 if s:GetMapId()~=r:GetMapId() or s:GetInstanceId()~=r:GetInstanceId() or s:GetDistance(r)>5 then return end
 local recipe=r:ReadCraftRecipe(spell);if type(recipe)~='table' or recipe.spell_id~=spell then return end
 local desired
 for _,v in ipairs(recipe.reagents or {})do if v.item_id==itemId then desired=v.count end end
 if type(desired)~='number' or desired%1~=0 or desired<1 or desired>20 then stop('unsupported_recipe_deficit');return end
 local missing=desired-r:GetItemCount(itemId,false)
 if missing<=0 then stop('no_recipe_deficit');return end
 if r:GetCoinage()<price+goldReserve then return end
 local chosen,splitSource
 -- Backpack plus the four equipped bags; never bank/equipped/quest grants.
 for _,bag in ipairs({255,19,20,21,22})do
  for slot=(bag==255 and 23 or 0),(bag==255 and 38 or 35)do
   local item=s:GetItemByPos(bag,slot)
   local wanted=meeting and meeting.count or missing
   if not splitSource and item and item:GetEntry()==itemId and item:GetCount()>wanted
    and s:GetItemCount(itemId,false)-wanted>=reserve then splitSource=item end
   if item and item:GetEntry()==itemId and item:GetCount()<=missing and item:GetCount()>0
    and (not meeting or item:GetCount()==meeting.count)
    and s:GetItemCount(itemId,false)-item:GetCount()>=reserve then
    chosen={bag=bag,slot=slot,guid=item:GetGUIDLow(),count=item:GetCount()};break
   end
  end
  if chosen then break end
 end
 if not chosen and splitSource and not preparationAttempted then
  preparationAttempted=true
  -- A restart cannot repeat an uncertain inventory split. This marker is
  -- separate from the later bilateral trade dispatch claim.
  local claimed=os.execute('mkdir -m 700 /azerothcore/env/dist/logs/ai-mmo-material-preparation-'..trial..'.once 2>/dev/null')
  if claimed~=true and claimed~=0 then stop('stack_preparation_claim_unavailable');return end
  local ok,value=pcall(function()return s:PrepareMaterialTradeStack(splitSource,meeting and meeting.count or missing,reserve,trial)end)
  if not ok or type(value)~='table' then stop('stack_preparation_unconfirmed');return end
  local observed=s:GetItemByPos(value.bag,value.slot)
  if not observed or observed:GetEntry()~=itemId or observed:GetGUIDLow()~=value.guid
   or observed:GetCount()~=value.count or value.count~=(meeting and meeting.count or missing) then
   stop('stack_preparation_unconfirmed');return
  end
  chosen={bag=value.bag,slot=value.slot,guid=value.guid,count=value.count}
 end
 if not chosen then return end
 local refs={s=C.capture(s),r=C.capture(r)};local boot=N.boot_id;local sg,rg=N.generation(s),N.generation(r)
 T.busy=true;T.outcome='observing_recipe_demand';local handled=false
 local function result(raw)
  if handled or not T.enabled then return end;handled=true
  if os.time()>=deadline then stop('expired_without_attempt');return end
  if meeting and os.time()>=meeting.deadline then stop('meeting_evidence_expired');return end
  local d=AI_MMO.production_decode(raw)
  if type(d)~='table' or type(d.remaining)~='number' or d.remaining<chosen.count or type(d.demand_id)~='string'
   or type(d.version)~='number' or type(d.expires_ms)~='number' or d.expires_ms<=os.time()*1000 then stop('demand_unconfirmed');return end
  if meeting and d.demand_id~=meeting.demand then stop('meeting_demand_changed');return end
  local supplier,recipient=C.resolve(refs.s),C.resolve(refs.r)
  if not supplier or not recipient or N.boot_id~=boot or N.generation(supplier)~=sg or N.generation(recipient)~=rg then stop('actor_changed');return end
  if not AI_MMO.profession_body_ready(supplier,false) or not AI_MMO.profession_body_ready(recipient,false) then stop('trader_busy_before_dispatch');return end
  local terms={kind='material_trade',supplier_soul_id=supplierSoul,recipient_soul_id=recipientSoul,demand_id=d.demand_id,demand_version=d.version,
   item_id=itemId,stack_guid=chosen.guid,count=chosen.count,price_copper=price,supplier_reserve=reserve,recipient_gold_reserve=goldReserve}
  if craftOperation~='' then terms.craft_operation_id=craftOperation end
  -- Private atomic marker precedes any dispatch; restart cannot rearm a trial.
  local claimed=os.execute('mkdir -m 700 /azerothcore/env/dist/logs/ai-mmo-material-'..trial..'.once 2>/dev/null')
  if claimed~=true and claimed~=0 then stop('attempt_claim_unavailable');return end
  local handoff=meeting and {meeting_operation_id=meeting.operation,meeting_event_id=meeting.event} or nil
  if not F.trade(supplier,recipient,chosen.bag,chosen.slot,terms,stop,handoff)then stop('trade_preflight_rejected');return end
  if T.enabled then T.enabled=false;T.busy=false;T.outcome='attempt_pending' end
 end
 if not D.publish(r,itemId,desired,function(raw)if not pcall(result,raw)then stop('native_api_unavailable')end end)then stop('demand_unavailable');return end
 CreateLuaEvent(function()if T.enabled and not handled then stop('demand_timeout')end end,25000,1)
end
CreateLuaEvent(function()if not pcall(T.tick)then stop('native_api_unavailable')end end,5000,0)
