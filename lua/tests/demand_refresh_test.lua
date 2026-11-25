local realGetenv=os.getenv
local env,now,timer,requests={},1000,nil,{}
os.getenv=function(key)return env[key] end
os.time=function()return now end
function CreateLuaEvent(fn,delay,repeats)assert(delay==5000 and repeats==0);timer=fn end
local p={soul=7}
function GetPlayersInWorld()return {p,{soul=8},{soul=9}}end
local function load()
    timer=nil;requests={}
    AI_MMO={item_demand={publish=function(actor,item,count)requests[#requests+1]={actor.soul,item,count};return true end},
        native_sessions={ready=true,enrolled=function(id)return id==7 or id==8 end,confirmed=function()return true end},
        chat_runtime={MAX_PLAYERS=3200,SCAN_WINDOW=1200,actor_kind=function()return 'playerbot' end},cached_playerbot_soul=function(actor)return actor.soul end}
    assert(loadfile('lua/scripts/19_demand_refresh.lua'))()
end
load();assert(timer==nil,'disabled by default')
env={LIVING_WORLD_DEMAND_REFRESH_ENABLED='1',LIVING_WORLD_DEMAND_SOUL_IDS='7,8',LIVING_WORLD_DEMAND_ITEM_ID='118',LIVING_WORLD_DEMAND_TARGET_COUNT='5'}
load();assert(timer and AI_MMO.demand_refresh.enabled)
timer();timer();assert(#requests==2 and requests[1][1]==7 and requests[2][1]==8)
assert(requests[1][2]==118 and requests[1][3]==5)
AI_MMO.item_demand.busy=true;timer();assert(#requests==2)
AI_MMO.item_demand.busy=false;AI_MMO.native_sessions.confirmed=function()return false end
timer();assert(#requests==2)
now=1900;timer();assert(not AI_MMO.demand_refresh.enabled and #requests==2)
for _,ids in ipairs({'7,7','7,,8','7,8,9,10,11','7,',' 7','0'}) do
    env.LIVING_WORLD_DEMAND_SOUL_IDS=ids;load();assert(timer==nil,'invalid cohort must not broaden')
end
env.LIVING_WORLD_DEMAND_SOUL_IDS='7,8';env.LIVING_WORLD_DEMAND_TARGET_COUNT='21';load();assert(timer==nil)
env.LIVING_WORLD_DEMAND_TARGET_COUNT='5';load()
AI_MMO.item_demand.publish=function()error('native unavailable')end
timer();assert(not AI_MMO.demand_refresh.enabled,'native errors stop the trial')
os.getenv=realGetenv
print('Demand refresh: explicit cohort, defaults off, bounded target, session gate, backpressure and deadline PASS')
