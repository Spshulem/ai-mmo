local trial='11111111-1111-4111-8111-111111111111'
local env,now,published,attempts,claimed,marker,near,owned,callback,handoff
os.getenv=function(k)return env[k]end;os.time=function()return now end
os.execute=function(cmd)assert(cmd:find(trial,1,true));claimed=claimed+1;return marker end
function CreateLuaEvent()end
local item={GetEntry=function()return 2589 end,GetCount=function()return 5 end,GetGUIDLow=function()return 100 end}
local function actor(guid)
 return {GetGUIDLow=function()return guid end,GetMapId=function()return 0 end,GetInstanceId=function()return 0 end,
 IsAlive=function()return true end,IsInCombat=function()return false end,IsMoving=function()return false end,
 IsCasting=function()return false end,HasUnitState=function(_,state)assert(state==0x100);return false end,
 GetDistance=function()return near and 2 or 20 end,GetCoinage=function()return 120 end,
 GetItemCount=function()return guid==70 and 7 or owned end,
 GetItemByPos=function(_,bag,slot)if guid==70 and bag==255 and slot==23 then return item end end,
 ReadCraftRecipe=function()return {spell_id=2963,reagents={{item_id=2589,count=5}}}end}
end
local s,r=actor(70),actor(80)
function GetPlayersInWorld()return {s,r}end
local function reset()
 now,published,attempts,claimed,marker,near,owned,callback=20,0,0,0,true,true,0,nil
 handoff=nil
 env={LIVING_WORLD_NATIVE_EVIDENCE_ENABLED='1',LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID=trial}
 for k,v in pairs({SUPPLIER_GUID=70,RECIPIENT_GUID=80,SPELL_ID=2963,ITEM_ID=2589,PRICE_COPPER=20,SUPPLIER_RESERVE=2,RECIPIENT_GOLD_RESERVE=100,DEADLINE_UNIX=100})do env['LIVING_WORLD_MATERIAL_TRADE_'..k]=tostring(v)end
 AI_MMO={native_sessions={ready=true,boot_id=trial,enrolled=function()return true end,confirmed=function()return true end,generation=function()return 1 end},
 chat_runtime={actor_kind=function()return 'playerbot'end,capture=function(p)return p end,resolve=function(p)return p end},
 cached_playerbot_soul=function(p)return p==s and 7 or 8 end,
 material_trade={trade=function(supplier,recipient,bag,slot,terms,cb,meeting)
  assert(supplier==s and recipient==r and bag==255 and slot==23 and terms.count==5 and terms.price_copper==20)
  assert(terms.craft_operation_id==(env.LIVING_WORLD_MATERIAL_TRADE_CRAFT_OPERATION_ID~='' and env.LIVING_WORLD_MATERIAL_TRADE_CRAFT_OPERATION_ID or nil))
  attempts=attempts+1;callback=cb;handoff=meeting;return true end},
 item_demand={publish=function(p,id,desired,cb)assert(p==r and id==2589 and desired==5);published=published+1;callback=cb;return true end}}
 assert(loadfile('lua/scripts/25_production_json.lua'))();assert(loadfile('lua/scripts/25_profession_readiness.lua'))();assert(loadfile('lua/scripts/29_material_trade_trial.lua'))()
end
local receipt='{"demand_id":"'..trial..'","version":1,"remaining":5,"expires_ms":50000}'
reset();AI_MMO.material_trade_trial.tick();assert(published==1 and attempts==0)
local demandCallback=callback;demandCallback(receipt);demandCallback(receipt)
assert(attempts==1 and claimed==1 and AI_MMO.material_trade_trial.outcome=='attempt_pending')
callback('trade_reconciled');assert(AI_MMO.material_trade_trial.outcome=='trade_reconciled')
reset();near=false;AI_MMO.material_trade_trial.tick();assert(published==0 and attempts==0)
reset();owned=5;AI_MMO.material_trade_trial.tick();assert(published==0 and AI_MMO.material_trade_trial.outcome=='no_recipe_deficit')
reset();marker=false;AI_MMO.material_trade_trial.tick();callback(receipt);assert(attempts==0 and claimed==1)
reset();AI_MMO.material_trade_trial.tick();now=101;callback(receipt);assert(attempts==0 and claimed==0)
reset();env.LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID='';assert(loadfile('lua/scripts/29_material_trade_trial.lua'))();assert(not AI_MMO.material_trade_trial.enabled)
reset();env.LIVING_WORLD_MATERIAL_TRADE_CRAFT_OPERATION_ID=trial;assert(loadfile('lua/scripts/29_material_trade_trial.lua'))();AI_MMO.material_trade_trial.tick();callback(receipt);assert(attempts==1)
reset();env.LIVING_WORLD_MATERIAL_TRADE_CRAFT_OPERATION_ID='invalid';assert(loadfile('lua/scripts/29_material_trade_trial.lua'))();assert(not AI_MMO.material_trade_trial.enabled)
local function meetingSetup()
 reset();env.AI_MMO_RENDEZVOUS_TRIAL_ID=trial;env.LIVING_WORLD_MATERIAL_TRADE_CRAFT_OPERATION_ID=trial
 assert(loadfile('lua/scripts/29_material_trade_trial.lua'))()
 return {operation_id=trial,scope={boot_id=trial,supplier={character_guid=70,soul_id=7,generation=1},
  recipient={character_guid=80,soul_id=8,generation=1},terms={craft_operation_id=trial,item_id=2589,count=5,demand_id=trial}}}
end
local e=meetingSetup();AI_MMO.material_trade_trial.tick();assert(published==0)
assert(AI_MMO.material_trade_trial.meetingObserved(e,trial));assert(published==1)
assert(not AI_MMO.material_trade_trial.meetingObserved(e,trial));callback(receipt)
assert(attempts==1 and handoff.meeting_operation_id==trial and handoff.meeting_event_id==trial)
e=meetingSetup();assert(AI_MMO.material_trade_trial.meetingObserved(e,trial));now=24;callback(receipt)
assert(attempts==0 and claimed==0 and AI_MMO.material_trade_trial.outcome=='meeting_evidence_expired')
e=meetingSetup();e.scope.terms.demand_id='22222222-2222-4222-8222-222222222222'
assert(AI_MMO.material_trade_trial.meetingObserved(e,trial));callback(receipt);assert(attempts==0 and claimed==0)
e=meetingSetup();e.scope.supplier.generation=2
assert(AI_MMO.material_trade_trial.meetingObserved(e,trial));assert(published==0 and attempts==0)
e=meetingSetup();e.scope.terms.count=4
assert(AI_MMO.material_trade_trial.meetingObserved(e,trial));assert(published==0 and attempts==0)
e=meetingSetup();e.scope.recipient.character_guid=999
assert(not AI_MMO.material_trade_trial.meetingObserved(e,trial));assert(published==0)
print('PASS material trial: recipe deficit, stock, one-shot marker, meeting handoff, identity/count/demand guards and stale callback rejection')
