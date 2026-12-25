-- Convert one verified discovered arrival into one server-scoped native trade.
-- The server derives the immutable terms; this module only reports fresh local
-- holdings, obtains bilateral native offers, and executes an authorized trade.
local D={active=0,started=0,completed=0,failed=0};AI_MMO.dynamic_delivery=D
local attempted,preparationAttempted={},{}
local function integer(v,lo,hi)return type(v)=='number' and v%1==0 and v>=lo and v<=hi end
local function uuid(v)return type(v)=='string' and #v==36 and not v:find('[^0-9a-f%-]')end
local function enabled()return os.getenv('AI_MMO_DYNAMIC_MEETINGS_ENABLED')=='1' and os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')=='1'end
local function stack(player,itemId,count,allowLarger)
 for _,bag in ipairs({255,19,20,21,22})do
  local last=bag==255 and 38 or 35
  if bag~=255 then
   local container=player:GetItemByPos(255,bag)
   if container then local size=container:GetBagSize();if integer(size,0,36)then last=size-1 else return end else last=-1 end
  end
  for slot=(bag==255 and 23 or 0),last do
   local item=player:GetItemByPos(bag,slot)
   if item and item:GetEntry()==itemId and (item:GetCount()==count or allowLarger and item:GetCount()>count) and item:CanBeTraded() and not item:IsSoulBound()
    and not item:IsBoundAccountWide() and not player:HasQuestForItem(itemId)then
    return bag,slot,item:GetGUIDLow(),item
   end
  end
 end
end
function D.start(first,second,expected,event,callback)
 local N,C,T=AI_MMO.native_sessions,AI_MMO.chat_runtime,AI_MMO.material_trade
 if not enabled() or not N or not N.ready or not C or not T or type(T.trade)~='function' or type(callback)~='function'
  or D.active>=20 or D.started>=1000 or type(expected)~='table' or type(expected.scope)~='table'
  or not uuid(expected.operation_id) or not uuid(event) or attempted[expected.operation_id]then return false end
 local s=expected.scope;if expected.operation_id~=s.commitment_id or s.boot_id~=N.boot_id or type(s.terms)~='table'then return false end
 local supplier=first:GetGUIDLow()==s.supplier.character_guid and first or second
 local recipient=supplier==first and second or first
 if supplier:GetGUIDLow()~=s.supplier.character_guid or recipient:GetGUIDLow()~=s.recipient.character_guid then return false end
 local itemId,count=s.terms.item_id,s.terms.count
 if not integer(itemId,1,4294967295) or not integer(count,1,100000)then return false end
 local bag,slot,guid=stack(supplier,itemId,count)
 if not bag then
  local sourceBag,sourceSlot,sourceGuid,source=stack(supplier,itemId,count,true)
  if not sourceBag or preparationAttempted[expected.operation_id]then callback('exact_stack_unavailable');return false end
  preparationAttempted[expected.operation_id]=true
  local marker='/azerothcore/env/dist/logs/ai-mmo-dynamic-stack-'..expected.operation_id..'.once'
  local claimed=os.execute('mkdir -m 700 '..marker..' 2>/dev/null')
  if claimed~=true and claimed~=0 then callback('stack_preparation_claim_unavailable');return false end
  local ok,value=pcall(function()return supplier:PrepareMaterialTradeStack(source,count,0,expected.operation_id,
   recipient,s.terms.meeting.spawn_id)end)
  if not ok or type(value)~='table' then callback('stack_preparation_unconfirmed');return false end
  local observed=supplier:GetItemByPos(value.bag,value.slot)
  if not observed or observed:GetEntry()~=itemId or observed:GetGUIDLow()~=value.guid or observed:GetCount()~=count
   or value.count~=count or value.guid==sourceGuid then callback('stack_preparation_unconfirmed');return false end
  bag,slot,guid=value.bag,value.slot,value.guid
 end
 local supplierCount,recipientCount=supplier:GetItemCount(itemId,false),recipient:GetItemCount(itemId,false)
 local supplierMoney,recipientMoney=supplier:GetCoinage(),recipient:GetCoinage()
 if not integer(supplierCount,count,100000) or not integer(recipientCount,0,100000-count)
  or not integer(supplierMoney,0,2147483647) or not integer(recipientMoney,0,2147483647)then return false end
 attempted[expected.operation_id]=true;D.active=D.active+1;D.started=D.started+1
 local done=false
 local function finish(outcome)
  if done then return end;done=true;D.active=D.active-1
  if outcome=='trade_reconciled'then D.completed=D.completed+1 else D.failed=D.failed+1 end
  callback(outcome)
 end
 local handled=false
 local function ack(status,raw)
  if handled or done then return end;handled=true
  local ok,r=pcall(AI_MMO.production_decode,raw)
  if status~=200 or not ok or type(r)~='table' or r.command_authorized~=false or r.native_offer_required~=true
   or r.state~='current' or not uuid(r.trade_commitment_id) or r.meeting_commitment_id~=expected.operation_id
   or r.meeting_operation_id~=expected.operation_id or r.meeting_event_id~=event or type(r.terms)~='table'
   or r.terms.item_id~=itemId or r.terms.count~=count or r.terms.stack_guid~=guid
   or r.terms.craft_operation_id~=s.terms.craft_operation_id or r.terms.demand_id~=s.terms.demand_id
   or r.terms.supplier_soul_id~=s.supplier.soul_id or r.terms.recipient_soul_id~=s.recipient.soul_id then
   finish('delivery_scope_unconfirmed');return
  end
  local started=T.trade(supplier,recipient,bag,slot,r.terms,finish,{meeting_operation_id=expected.operation_id,
   meeting_event_id=event,meeting_spawn_id=s.terms.meeting.spawn_id,expires_ms=r.expires_ms,
   trade_commitment_id=r.trade_commitment_id})
  if not started then finish('trade_preflight_rejected')end
 end
 local scheduled,timer=pcall(CreateLuaEvent,function()ack(0,nil)end,4000,1)
 if not scheduled or not timer then finish('delivery_scope_unconfirmed');return false end
 local sent,queued=pcall(AI_MMO.sidecar_post_async,'/living-world/native/meeting-delivery/prepare',{
  meeting_operation_id=expected.operation_id,meeting_event_id=event,stack_guid=guid,stack_count=count,
  supplier_item_count=supplierCount,recipient_item_count=recipientCount,supplier_money=supplierMoney,recipient_money=recipientMoney},nil,ack)
 if not sent or not queued then ack(0,nil)end
 return true
end
