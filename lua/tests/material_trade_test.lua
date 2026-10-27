local trial='11111111-1111-4111-8111-111111111111'
local getenv,open=os.getenv,io.open
local trialEnv={}
os.getenv=function(k)if trialEnv[k]then return trialEnv[k]elseif k=='LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID' or k=='AI_MMO_RENDEZVOUS_TRIAL_ID'then return trial elseif k=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED'then return '1'end return getenv(k)end
local serial=0;io.open=function(path,mode)if path=='/proc/sys/kernel/random/uuid'then serial=serial+1;return {read=function()return string.format('22222222-2222-4222-8222-%012d',serial)end,close=function()end}end return open(path,mode)end
local function encode(v)
 if type(v)=='string'then return '"'..v..'"'end;if type(v)~='table'then return tostring(v)end
 local out={};local array=#v>0;for k,x in pairs(v)do out[#out+1]=(array and '' or '"'..k..'":')..encode(x)end
 return (array and '[' or '{')..table.concat(out,',')..(array and ']' or '}')
end
local queue,timers,outcomes,calls,generation,now,persistence
os.time=function()return now end
function CreateLuaEvent(fn)timers[#timers+1]=fn end
local item={GetGUIDLow=function()return 100 end,GetEntry=function()return 2589 end,GetCount=function()return 5 end}
local function actor(id,items,gold)return {GetGUIDLow=function()return id end,GetMapId=function()return 0 end,GetInstanceId=function()return 0 end,
 IsAlive=function()return true end,IsInCombat=function()return false end,IsMoving=function()return false end,
 HasUnitState=function(_,state)assert(state==0x100);return false end,IsCasting=function()return false end,
 GetDistance=function()return 2 end,GetItemByPos=function()return item end,GetItemCount=function()return items end,GetCoinage=function()return gold end}end
local supplier,buyer=actor(70,7,100),actor(80,1,120)
supplier.StartMaterialTrade=function()calls=calls+1;return function()return {attempted=true,persistence=persistence,
 supplier_inventory={before=7,after=2},recipient_inventory={before=1,after=6},supplier_money={before=100,after=120},recipient_money={before=120,after=100}}end end
local terms={kind='material_trade',supplier_soul_id=7,recipient_soul_id=8,demand_id=trial,demand_version=1,item_id=2589,stack_guid=100,count=5,
 price_copper=20,supplier_reserve=2,recipient_gold_reserve=100}
local function reset()
 queue,timers,outcomes,calls,generation,now,persistence={},{},{},0,1,20,'committed'
 AI_MMO={native_sessions={boot_id=trial,confirmed=function()return true end,enrolled=function()return true end,generation=function()return generation end},
 chat_runtime={capture=function(p)return p end,resolve=function(p)return p end,actor_kind=function()return 'playerbot'end},
 cached_playerbot_soul=function(p)return p==supplier and 7 or 8 end,
 sidecar_post_async=function(path,body,_,cb)queue[#queue+1]={path=path,body=body,cb=cb};return true end}
 assert(loadfile('lua/scripts/25_production_json.lua'))();assert(loadfile('lua/scripts/25_profession_readiness.lua'))();assert(loadfile('lua/scripts/28_material_trade.lua'))()
end
local function start(handoff)return AI_MMO.material_trade.trade(supplier,buyer,0,23,terms,function(r)outcomes[#outcomes+1]=r end,handoff)end
local function ack(path,response,prefix)
 local q=table.remove(queue,1);assert(q and q.path==(prefix or '/living-world/native/material-trade/')..path)
 q.cb(200,encode(response or {}));q.cb(200,encode(response or {}));return q
end
local function prepare()
 assert(start());ack('evidence');ack('evidence');ack('propose',{state='proposed',version=0})
 ack('accept',{state='proposed',version=1});ack('accept',{state='accepted',version=2})
end
local function auth()return {command_authorized=true,duplicate=false,intent=queue[1].body}end
reset();prepare();ack('dispatch',auth());assert(calls==1)
local receipt=ack('evidence').body.receipt;assert(receipt.persistence=='committed' and receipt.recipient_inventory.after==6)
ack('settle',{state='fulfilled'});assert(outcomes[1]=='trade_reconciled' and not start())
for _,fn in ipairs(timers)do fn()end;assert(calls==1 and #outcomes==1)
reset();prepare();local a=auth();a.duplicate=true;ack('dispatch',a);assert(calls==0)
reset();prepare();local a=auth();a.intent.terms.price_copper=21; -- Simulate changed network response without mutating captured intent.
local changed=encode(a);a.intent.terms.price_copper=20;local q=table.remove(queue,1);q.cb(200,changed);assert(calls==0)
reset();prepare();generation=2;ack('dispatch',auth());assert(calls==0)
reset();prepare();persistence='pending';ack('dispatch',auth());assert(calls==1 and #queue==0)
persistence='committed';timers[#timers]();assert(#queue==1)
reset();prepare();persistence='failed';ack('dispatch',auth());assert(calls==1 and #queue==0 and outcomes[1]=='save_unconfirmed')
reset();prepare();now=51;ack('dispatch',auth());assert(calls==0)
reset();terms.craft_operation_id=trial
local dynamicId='33333333-3333-4333-8333-333333333333';local installs=0
supplier.InstallMaterialTradePermit=function(_,peer,operation,commitment,meetingOperation,meetingEvent,spawn,stackGuid,itemId,count,price,reserve,goldReserve,expires)
 installs=installs+1;assert(peer==buyer and commitment==dynamicId and meetingOperation==trial and meetingEvent==trial and spawn==30)
 assert(stackGuid==100 and itemId==2589 and count==5 and price==20 and reserve==2 and goldReserve==100 and expires==40000)
 return {operation_id=operation,commitment_id=commitment,expires_ms=expires,duplicate=false,command_authorized=false}
end
local dynamic={meeting_operation_id=trial,meeting_event_id=trial,meeting_spawn_id=30,expires_ms=40000,trade_commitment_id=dynamicId}
assert(start(dynamic));for _,path in ipairs({'evidence','evidence','propose'})do
 ack(path,path=='propose' and {state='proposed',version=0} or nil,'/living-world/native/meeting-delivery/')
end
local h=table.remove(queue,1);assert(h.path=='/living-world/native/meeting-delivery/handoff')
h.cb(200,encode({command_authorized=false,duplicate=false,trade_version=2}))
ack('dispatch',auth(),'/living-world/native/meeting-delivery/');assert(installs==1 and calls==1)
ack('evidence',nil,'/living-world/native/meeting-delivery/');ack('settle',{state='fulfilled'},'/living-world/native/meeting-delivery/')
assert(outcomes[1]=='trade_reconciled')
terms.craft_operation_id=nil
local meeting={meeting_operation_id=trial,meeting_event_id=trial}
local function prepareHandoff()
 terms.craft_operation_id=trial
 assert(start(meeting));ack('evidence');ack('evidence');ack('propose',{state='proposed',version=0})
 local q=table.remove(queue,1);assert(q.path=='/living-world/native/rendezvous/handoff')
 assert(q.body.supplier_acceptance.actor_soul_id==7 and q.body.recipient_acceptance.actor_soul_id==8)
 assert(q.body.supplier_acceptance.expected_version==0 and q.body.recipient_acceptance.expected_version==1)
 return q
end
reset();local q=prepareHandoff();local stopped=0
AI_MMO.rendezvous_watch={handoffConfirmed=function(op,event)assert(op==trial and event==trial);stopped=stopped+1 end}
q.cb(200,encode({command_authorized=false,duplicate=false,trade_version=2}));assert(calls==0 and stopped==1)
q.cb(200,encode({command_authorized=false,duplicate=false,trade_version=2}));assert(#queue==1)
ack('dispatch',auth());assert(calls==1);ack('evidence');ack('settle',{state='fulfilled'});assert(outcomes[1]=='trade_reconciled')
reset();q=prepareHandoff();q.cb(200,encode({command_authorized=false,duplicate=true,trade_version=2}))
assert(calls==0 and #queue==0 and outcomes[1]=='handoff_unconfirmed')
reset();q=prepareHandoff();for _,fn in ipairs(timers)do fn()end
q.cb(200,encode({command_authorized=false,duplicate=false,trade_version=2}));assert(calls==0 and #queue==0)
reset();q=prepareHandoff();generation=2;q.cb(200,encode({command_authorized=false,duplicate=false,trade_version=2}))
ack('dispatch',auth());assert(calls==0)
-- Compose the actual bounded caller and actual trade coordinator. Only native
-- APIs, demand transport and HTTP responses are doubles; no live sale claim.
reset()
for k,v in pairs({SUPPLIER_GUID=70,RECIPIENT_GUID=80,SPELL_ID=2963,ITEM_ID=2589,PRICE_COPPER=20,
 SUPPLIER_RESERVE=2,RECIPIENT_GOLD_RESERVE=100,DEADLINE_UNIX=100,CRAFT_OPERATION_ID=trial})do
 trialEnv['LIVING_WORLD_MATERIAL_TRADE_'..k]=tostring(v)
end
AI_MMO.native_sessions.ready=true
GetPlayersInWorld=function()return {supplier,buyer}end
buyer.ReadCraftRecipe=function()return {spell_id=2963,reagents={{item_id=2589,count=6}}}end
local demandCallback
AI_MMO.item_demand={publish=function(p,id,count,cb)assert(p==buyer and id==2589 and count==6);demandCallback=cb;return true end}
local originalExecute=os.execute;local markerClaims=0
os.execute=function()markerClaims=markerClaims+1;return true end
assert(loadfile('lua/scripts/29_material_trade_trial.lua'))()
local intent={operation_id=trial,scope={boot_id=trial,supplier={soul_id=7,character_guid=70,generation=1},
 recipient={soul_id=8,character_guid=80,generation=1},terms={craft_operation_id=trial,item_id=2589,count=5,demand_id=trial}}}
AI_MMO.material_trade_trial.tick();assert(not demandCallback and #queue==0)
assert(AI_MMO.material_trade_trial.meetingObserved(intent,trial));assert(demandCallback and markerClaims==0)
demandCallback(encode({demand_id=trial,version=1,remaining=5,expires_ms=50000}))
assert(markerClaims==1 and calls==0)
ack('evidence');ack('evidence');ack('propose',{state='proposed',version=0})
local handoffRequest=table.remove(queue,1)
assert(handoffRequest.path=='/living-world/native/rendezvous/handoff' and handoffRequest.body.meeting_event_id==trial)
handoffRequest.cb(200,encode({command_authorized=false,duplicate=false,trade_version=2}))
ack('dispatch',auth());assert(calls==1)
ack('evidence');ack('settle',{state='fulfilled'})
assert(AI_MMO.material_trade_trial.outcome=='trade_reconciled')
assert(not AI_MMO.material_trade_trial.meetingObserved(intent,trial) and calls==1 and markerClaims==1)
os.execute=originalExecute
print('PASS material trade coordinator: bilateral sequence, exact authorization, duplicate/expiry/generation guards, committed receipt')
