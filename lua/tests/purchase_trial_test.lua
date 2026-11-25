local getenv,time,execute=os.getenv,os.time,os.execute
local vendors,travels,claims,claimOK=true,0,0,true
os.execute=function(cmd)assert(cmd:find('ai-mmo-reagent-travel-',1,true));claims=claims+1;return claimOK end
local env,now,timer,ack,buys,generation={},1000,nil,nil,0,1
os.getenv=function(k)return env[k]end;os.time=function()return now end
function CreateLuaEvent(fn,delay,repeats)if repeats==0 then assert(delay==5000);timer=fn end end
local bot={ReadCraftRecipe=function()return {output={item_id=2455,count=1}}end,
    GetGUIDLow=function()return 100 end,IsAlive=function()return true end,IsInCombat=function()return false end,GetGroup=function()return nil end,
    GetCreaturesInRange=function()return vendors and {{}} or {}end,
    Whisper=function(_,message,_,owner)assert(message=='go reagent 2331 3371');assert(owner);travels=travels+1 end}
function GetPlayersInWorld()return {bot}end
local function load()
    timer=nil;ack=nil;buys=0;generation=1
    AI_MMO={native_sessions={ready=true,boot_id='11111111-1111-4111-8111-111111111111',generation=function()return generation end,
        enrolled=function(id)return id==7 end,confirmed=function()return true end},
        chat_runtime={MAX_PLAYERS=3200,SCAN_WINDOW=1200,actor_kind=function()return 'playerbot'end,capture=function(p)return p end,resolve=function(p)return p end},
        cached_playerbot_soul=function()return 7 end,json_get_string=function(s,k)return s:match('"'..k..'"%s*:%s*"([^"]*)"')end,
        sidecar_request_async=function(method,path,_,_,cb)assert(method=='GET' and path:find('item_id=2455',1,true));ack=cb;return true end,
        reagent_purchase={buy=function(p,npc,spell,item,demand,version,cap,reserve,cb)
            assert(p==bot and spell==2331 and item==3371 and version==2 and cap==100 and reserve==50)
            buys=buys+1;cb('purchased_and_paid');return true
        end}}
    assert(loadfile('lua/scripts/23_purchase_trial.lua'))()
end
load();assert(not timer)
env={LIVING_WORLD_NATIVE_EVIDENCE_ENABLED='1',LIVING_WORLD_PURCHASE_TRIAL_ID='11111111-1111-4111-8111-111111111111',
    LIVING_WORLD_PURCHASE_SOUL_ID='7',LIVING_WORLD_PURCHASE_SPELL_ID='2331',LIVING_WORLD_PURCHASE_ITEM_ID='3371',
    LIVING_WORLD_PURCHASE_MAX_COST='100',LIVING_WORLD_PURCHASE_RESERVE_GOLD='50',LIVING_WORLD_PURCHASE_DEADLINE_UNIX='1100'}
local demand='{"buyer_available":true,"travel_headroom_available":true,"demand":{"demand_id":"22222222-2222-4222-8222-222222222222","version":2,"item_id":2455}}'
load();timer();ack(200,demand);ack(200,demand);timer();assert(buys==1 and AI_MMO.purchase_trial.outcome=='purchased_and_paid')
load();timer();ack(200,'{"demand":null}');assert(buys==0 and AI_MMO.purchase_trial.enabled)
load();timer();generation=2;ack(200,demand);assert(buys==0 and not AI_MMO.purchase_trial.enabled)
load();timer();now=1100;ack(200,demand);assert(buys==0);load();assert(not timer,'expired deadline cannot rearm on restart')
now=1000;load();timer();ack(503,'private error');assert(buys==0 and AI_MMO.purchase_trial.enabled)
now=1015;timer();ack(429,'');now=1030;timer();ack(0,nil);assert(buys==0 and not AI_MMO.purchase_trial.enabled)
now=1000;load();timer();ack(503,'');local first=ack;timer();assert(ack==first)
now=1015;timer();ack(200,demand);assert(buys==1)
now=1000;load();AI_MMO.HTTP_MAX_INFLIGHT=8;AI_MMO.HTTP_INFLIGHT=6;timer();assert(not ack)
AI_MMO.HTTP_INFLIGHT=5;timer();assert(ack)
load();timer();ack(401,'');assert(not AI_MMO.purchase_trial.enabled and buys==0)
load();AI_MMO.reagent_purchase.used=true;timer();assert(not ack and buys==0)
load();timer();ack(200,demand:gsub('true','false'));assert(buys==0 and AI_MMO.purchase_trial.enabled)
env.LIVING_WORLD_PURCHASE_TRAVEL_ENABLED='1';env.LIVING_WORLD_PURCHASE_DEADLINE_UNIX='1500';vendors=false
load();timer();ack(200,demand:gsub('"travel_headroom_available":true','"travel_headroom_available":false'))
assert(travels==0 and claims==0 and AI_MMO.purchase_trial.enabled,'overload must not consume the trip')
timer();ack(200,demand:gsub('"travel_headroom_available":true,',''))
assert(travels==0 and claims==0,'missing headroom must not consume the trip')
load();timer();ack(200,demand);ack(200,demand);assert(travels==1 and claims==1 and buys==0)
timer();ack(200,demand);assert(travels==1 and claims==1)
vendors=true;timer();ack(200,demand);assert(buys==1 and travels==1,'arrival still uses purchase flow')
vendors=false;claimOK=false;load();timer();ack(200,demand);assert(travels==1 and claims==2 and not AI_MMO.purchase_trial.enabled)
os.getenv,os.time,os.execute=getenv,time,execute
print('PASS purchase trial: fresh demand lookup, empty demand, one attempt, duplicate callbacks, changed session, absolute deadline and failures')
