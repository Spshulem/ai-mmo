local id=function(n)return string.format('00000000-0000-4000-8000-%012d',n)end
local boot,meeting,event,craft,demand=id(1),id(2),id(3),id(4),id(5)
os.getenv=function(k)return (k=='AI_MMO_DYNAMIC_MEETINGS_ENABLED' or k=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED') and '1' or nil end
os.execute=function(command)assert(command:find(meeting,1,true));return 0 end
local timers,posts,tradeCall,prepared={},{},nil,nil
CreateLuaEvent=function(fn)timers[#timers+1]=fn;return #timers end
local item={GetEntry=function()return 41510 end,GetCount=function()return 5 end,GetGUIDLow=function()return 42 end,
 CanBeTraded=function()return true end,IsSoulBound=function()return false end,IsBoundAccountWide=function()return false end}
local split={GetEntry=function()return 41510 end,GetCount=function()return 2 end,GetGUIDLow=function()return 43 end}
local function actor(guid,count,money)
 return {GetGUIDLow=function()return guid end,GetItemByPos=function(_,bag,slot)if bag==255 and slot==23 then return item elseif bag==255 and slot==24 and prepared then return split end end,
  GetItemCount=function()return count end,GetCoinage=function()return money end,HasQuestForItem=function()return false end}
end
local supplier,recipient=actor(70,5,10),actor(80,1,20)
supplier.PrepareMaterialTradeStack=function(_,source,count,reserve,operation,peer,spawn)
 assert(source==item and count==2 and reserve==0 and operation==meeting and peer==recipient and spawn==30)
 prepared=true;return {bag=255,slot=24,guid=43,count=2,item_id=41510}
end
local scope={commitment_id=meeting,boot_id=boot,supplier={soul_id=7,character_guid=70,generation=1},
 recipient={soul_id=8,character_guid=80,generation=1},terms={kind='rendezvous',supplier_soul_id=7,recipient_soul_id=8,
 craft_operation_id=craft,demand_id=demand,item_id=41510,count=2,meeting={spawn_id=30}}}
AI_MMO={native_sessions={ready=true,boot_id=boot},chat_runtime={},production_decode=function(raw)return raw end,
 sidecar_post_async=function(path,body,headers,cb)posts[#posts+1]={path=path,body=body,cb=cb};return true end,
 material_trade={trade=function(a,b,bag,slot,terms,cb,handoff)tradeCall={a,b,bag,slot,terms,cb,handoff};return true end}}
assert(loadfile('lua/scripts/38_dynamic_delivery.lua'))()
local outcomes={};assert(AI_MMO.dynamic_delivery.start(supplier,recipient,{operation_id=meeting,scope=scope},event,function(x)outcomes[#outcomes+1]=x end))
assert(#posts==1 and posts[1].path=='/living-world/native/meeting-delivery/prepare')
local request=posts[1].body;assert(prepared and request.stack_guid==43 and request.stack_count==2 and request.supplier_item_count==5 and request.recipient_money==20)
local terms={kind='material_trade',supplier_soul_id=7,recipient_soul_id=8,craft_operation_id=craft,demand_id=demand,
 demand_version=2,item_id=41510,stack_guid=43,count=2,price_copper=0,supplier_reserve=3,recipient_gold_reserve=20}
posts[1].cb(200,{command_authorized=false,native_offer_required=true,state='current',trade_commitment_id=id(6),
 meeting_commitment_id=meeting,meeting_operation_id=meeting,meeting_event_id=event,expires_ms=15000,terms=terms})
assert(tradeCall and tradeCall[1]==supplier and tradeCall[2]==recipient and tradeCall[3]==255 and tradeCall[4]==24)
assert(tradeCall[7].trade_commitment_id==id(6) and tradeCall[7].meeting_event_id==event)
assert(tradeCall[7].meeting_spawn_id==30 and tradeCall[7].expires_ms==15000)
tradeCall[6]('trade_reconciled');assert(outcomes[1]=='trade_reconciled' and AI_MMO.dynamic_delivery.completed==1)
for _,fn in ipairs(timers)do fn()end;assert(#outcomes==1)
assert(not AI_MMO.dynamic_delivery.start(supplier,recipient,{operation_id=meeting,scope=scope},event,function()end))
print('PASS dynamic delivery: verified arrival scope, durable exact-stack preparation, server terms and one-shot trade handoff')
