-- One configured, mutually funded material exchange. Never called by chat/model
-- output directly. A caller must first obtain a witnessed offer and buyer demand.
local F={used=false,attempted={}};AI_MMO.material_trade=F
local trial=os.getenv('LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID') or ''
local function int(n,lo,hi)return type(n)=='number' and n%1==0 and n>=lo and n<=hi end
local function id(v)return type(v)=='string' and #v==36 and not v:find('[^0-9a-f%-]') end
local function uuid()
 local f=io.open('/proc/sys/kernel/random/uuid','r');if not f then return end
 local v=f:read('*l');f:close();if id(v)then return v end
end
function F.trade(supplier,recipient,bag,slot,rawTerms,callback,rawHandoff)
 local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
 local equal,decode=AI_MMO.production_equal,AI_MMO.production_decode
 local dynamic=type(rawHandoff)=='table' and id(rawHandoff.trade_commitment_id)
 local commitment=dynamic and rawHandoff.trade_commitment_id or trial
 if ((not dynamic and F.used) or F.attempted[commitment]) or not id(commitment) or os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1'
  or not N or not C or not equal or not decode or type(callback)~='function' or type(rawTerms)~='table'
  or not int(bag,0,255) or not int(slot,0,255) then return false end
 -- Copy immutable terms before scheduling callbacks; caller mutation is not consent.
 local terms={};for k,v in pairs(rawTerms)do if type(v)=='table'then return false end;terms[k]=v end
 if terms.kind~='material_trade' or not id(terms.demand_id) or not int(terms.demand_version,1,9007199254740991)
  or (terms.craft_operation_id~=nil and not id(terms.craft_operation_id))
  or not int(terms.item_id,1,4294967295) or not int(terms.stack_guid,1,4294967295)
  or not int(terms.count,1,100000) or not int(terms.price_copper,0,2147483647)
  or not int(terms.supplier_reserve,0,100000) or not int(terms.recipient_gold_reserve,0,2147483647) then return false end
 local handoff
 if rawHandoff~=nil then
  if type(rawHandoff)~='table' or not id(rawHandoff.meeting_operation_id) or not id(rawHandoff.meeting_event_id)
   or (dynamic and (not int(rawHandoff.meeting_spawn_id,1,4294967295) or
    not int(rawHandoff.expires_ms,os.time()*1000+1,os.time()*1000+30000)))
   or (not dynamic and rawHandoff.meeting_operation_id~=os.getenv('AI_MMO_RENDEZVOUS_TRIAL_ID')) or not terms.craft_operation_id then return false end
  handoff={meeting_operation_id=rawHandoff.meeting_operation_id,meeting_event_id=rawHandoff.meeting_event_id,operation_id=uuid()}
  if not handoff.operation_id then return false end
 end
 local refs,actors,offers={},{},{}
 local boot=N.boot_id;local observed=os.time()*1000
 local ok=pcall(function()
  for role,p in pairs({supplier=supplier,recipient=recipient})do
   assert(N.confirmed(p) and C.actor_kind(p)=='playerbot')
   local soul=AI_MMO.cached_playerbot_soul(p);assert(soul and N.enrolled(soul) and soul==terms[role..'_soul_id'])
   refs[role]=C.capture(p);actors[role]={soul_id=soul,character_guid=p:GetGUIDLow(),generation=N.generation(p)}
  end
  assert(actors.supplier.soul_id~=actors.recipient.soul_id and actors.supplier.character_guid~=actors.recipient.character_guid)
 end)
 if not ok then return false end
 local function current(role)
  local p=C.resolve(refs[role]);local a=actors[role]
  if p and N.boot_id==boot and N.confirmed(p) and N.generation(p)==a.generation and p:GetGUIDLow()==a.character_guid
   and C.actor_kind(p)=='playerbot' and AI_MMO.cached_playerbot_soul(p)==a.soul_id then return p end
 end
 local function measure()
  local s,r=current('supplier'),current('recipient');assert(s and r)
  assert(AI_MMO.profession_body_ready(s,false) and AI_MMO.profession_body_ready(r,false))
  assert(s:GetMapId()==r:GetMapId() and s:GetInstanceId()==r:GetInstanceId() and s:GetDistance(r)<=5)
  local item=s:GetItemByPos(bag,slot);assert(item and item:GetGUIDLow()==terms.stack_guid and item:GetEntry()==terms.item_id and item:GetCount()==terms.count)
  local si,ri,sg,rg=s:GetItemCount(terms.item_id,false),r:GetItemCount(terms.item_id,false),s:GetCoinage(),r:GetCoinage()
  assert(int(si,terms.count+terms.supplier_reserve,100000) and int(ri,0,100000-terms.count))
  assert(int(sg,0,2147483647-terms.price_copper) and int(rg,terms.price_copper+terms.recipient_gold_reserve,2147483647))
  return {supplier_inventory=si,recipient_inventory=ri,supplier_money=sg,recipient_money=rg},s,r,item
 end
 local measured,before=pcall(measure);if not measured then return false end
 local acceptS,acceptR,operation,receiptId=uuid(),uuid(),uuid(),uuid()
 for role,a in pairs(actors)do
  local peer=actors[role=='supplier' and 'recipient' or 'supplier'];local event=uuid();if not event then return false end
  offers[role]={kind='material_trade_offer',event_id=event,commitment_id=commitment,decision='trade',role=role,
   boot_id=boot,soul_id=a.soul_id,character_guid=a.character_guid,generation=a.generation,observed_ms=observed,terms=terms,
   own_item_count=before[role..'_inventory'],own_money=before[role..'_money'],offered_stack_count=role=='supplier' and terms.count or 0,
   peer_character_guid=peer.character_guid,peer_generation=peer.generation,peer_nearby=true,can_trade=true,attempted=false}
 end
 if not acceptS or not acceptR or not operation or not receiptId then return false end
 F.attempted[commitment]=true;if not dynamic then F.used=true end;local finished=false
 local function finish(reason)if finished then return end;finished=true;callback(reason)end
 local function post(path,body,cb)
  local handled=false
  local function ack(status,response)
   if finished or handled then return end;handled=true
   local parsed=status==200 and decode(response) or nil
   if type(parsed)~='table'then finish('transport_unconfirmed');return end;cb(parsed)
  end
  local route
  if dynamic then route='/living-world/native/meeting-delivery/'..(path=='rendezvous-handoff' and 'handoff' or path)
  else route=path=='rendezvous-handoff' and '/living-world/native/rendezvous/handoff' or '/living-world/native/material-trade/'..path end
  local sent,queued=pcall(AI_MMO.sidecar_post_async,route,body,nil,ack)
  if not sent or not queued then ack(0,nil)end
  CreateLuaEvent(function()ack(0,nil)end,4000,1)
 end
 local function accept(role,op,version,cb)
  post('accept',{operation_id=op,commitment_id=commitment,expected_version=version,actor_soul_id=actors[role].soul_id,
   evidence_id=offers[role].event_id,action='accept'},function(r)
    if r.version~=version+1 or r.state~=(version==0 and 'proposed' or 'accepted')then finish('consent_unconfirmed');return end;cb()
   end)
 end
 post('evidence',offers.supplier,function()
 post('evidence',offers.recipient,function()
 post('propose',{commitment_id=commitment,source_event_id=offers.supplier.event_id,participants={actors.supplier.soul_id,actors.recipient.soul_id},terms=terms,deadline_ms=observed+30000},function(p)
  if p.state~='proposed' or p.version~=0 then finish('proposal_unconfirmed');return end
  local function dispatch()
   local intent={operation_id=operation,commitment_id=commitment,boot_id=boot,expected_version=2,supplier=actors.supplier,
    recipient=actors.recipient,terms=terms,issued_ms=os.time()*1000,expires_ms=dynamic and rawHandoff.expires_ms or observed+30000}
   post('dispatch',intent,function(auth)
    if auth.command_authorized~=true or auth.duplicate~=false or not equal(auth.intent,intent)then finish('dispatch_not_authorized');return end
    local valid,reader=pcall(function()
     assert(os.time()*1000<intent.expires_ms)
     local fresh,s,r,item=measure();assert(equal(fresh,before))
     if dynamic then
      local permit=s:InstallMaterialTradePermit(r,operation,commitment,handoff.meeting_operation_id,handoff.meeting_event_id,
       rawHandoff.meeting_spawn_id,terms.stack_guid,terms.item_id,terms.count,terms.price_copper,terms.supplier_reserve,
       terms.recipient_gold_reserve,intent.expires_ms)
      assert(type(permit)=='table' and permit.operation_id==operation and permit.commitment_id==commitment
       and permit.expires_ms==intent.expires_ms and permit.duplicate==false and permit.command_authorized==false)
     end
     return s:StartMaterialTrade(r,item,terms.count,terms.price_copper,terms.supplier_reserve,terms.recipient_gold_reserve,commitment)
    end)
    if not valid or type(reader)~='function'then finish('native_indeterminate');return end
    local function poll()
     if finished then return end
     if not current('supplier') or not current('recipient') or os.time()*1000>=intent.expires_ms then finish('native_indeterminate');return end
     local readOk,result=pcall(reader)
     if not readOk or type(result)~='table' or result.attempted~=true then finish('native_indeterminate');return end
     if result.persistence=='pending'then CreateLuaEvent(poll,250,1);return end
     if result.persistence~='committed'then finish('save_unconfirmed');return end
     local receipt={format='native-material-trade-v1',operation_id=operation,commitment_id=commitment,boot_id=boot,expected_version=2,
      supplier=actors.supplier,recipient=actors.recipient,item_id=terms.item_id,stack_guid=terms.stack_guid,count=terms.count,
      observed_ms=os.time()*1000,attempted=true,native_trade_completed=true,persistence='committed'}
     for _,key in ipairs({'supplier_inventory','recipient_inventory','supplier_money','recipient_money'})do
      local pair=result[key];if type(pair)~='table' or pair.before~=before[key] or not int(pair.after,0,key:find('money') and 2147483647 or 100000)then finish('snapshot_unreconciled');return end
      receipt[key]={before=pair.before,after=pair.after}
     end
     if receipt.supplier_inventory.before-receipt.supplier_inventory.after~=terms.count or receipt.recipient_inventory.after-receipt.recipient_inventory.before~=terms.count
      or receipt.supplier_money.after-receipt.supplier_money.before~=terms.price_copper or receipt.recipient_money.before-receipt.recipient_money.after~=terms.price_copper then finish('snapshot_unreconciled');return end
     post('evidence',{kind='material_trade_result',event_id=operation,receipt=receipt},function()
      post('settle',{receipt_id=receiptId,receipt=receipt},function(r)finish(r.state=='fulfilled' and 'trade_reconciled' or 'settlement_unconfirmed')end)
     end)
    end
    poll()
   end)
  end
  if handoff then
   post('rendezvous-handoff',{operation_id=handoff.operation_id,meeting_operation_id=handoff.meeting_operation_id,
    meeting_event_id=handoff.meeting_event_id,trade_commitment_id=commitment,
    supplier_acceptance={operation_id=acceptS,commitment_id=commitment,expected_version=0,actor_soul_id=actors.supplier.soul_id,
     evidence_id=offers.supplier.event_id,action='accept'},
    recipient_acceptance={operation_id=acceptR,commitment_id=commitment,expected_version=1,actor_soul_id=actors.recipient.soul_id,
     evidence_id=offers.recipient.event_id,action='accept'}},function(r)
    if r.command_authorized~=false or r.duplicate~=false or r.trade_version~=2 then finish('handoff_unconfirmed');return end
    local watcher=AI_MMO.rendezvous_watch
    if watcher and type(watcher.handoffConfirmed)=='function'then
     pcall(watcher.handoffConfirmed,handoff.meeting_operation_id,handoff.meeting_event_id)
    end
    dispatch()
   end)
  else
   accept('supplier',acceptS,0,function()accept('recipient',acceptR,1,dispatch)end)
  end
 end)end)end)
 return true
end
