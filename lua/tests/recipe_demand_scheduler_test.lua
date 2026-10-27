os.getenv=function()return nil end
local tick,interval
function CreateLuaEvent(fn,ms)tick,interval=fn,ms;return 1 end
function GetPlayersInWorld()return {}end
local observed,known,rank,busy={},true,30,false
local p={ReadCraftRecipe=function(_,id)
 if not known then return end
 return {spell_id=id,skill_id=164,required_rank=25,reagents={{item_id=100,count=id==1 and 5 or 3},{item_id=200,count=1}}}
end,GetSkillValue=function()return rank end}
AI_MMO={native_sessions={ready=true,confirmed=function()return true end,enrolled=function(id)return id==7 end},
 chat_runtime={actor_kind=function()return 'playerbot' end},cached_playerbot_soul=function()return 7 end,
 item_demand={publish=function(actor,id,count)assert(actor==p);observed[#observed+1]={id,count};return true end}}
dofile('lua/scripts/38_recipe_demand_scheduler.lua')
local D=AI_MMO.recipe_demand_scheduler
assert(not D.begin(p));assert(not D.configure({1,1}));assert(not D.configure({0}));assert(D.configure({1,2}))
assert(D.begin(p));assert(D.begin(p));assert(observed[1][1]==100 and observed[1][2]==5)
assert(observed[2][1]==200 and observed[2][2]==1,'rotate reagents without summing alternative recipes')
known=false;assert(not D.begin(p));known=true;rank=1;assert(not D.begin(p));rank=30
AI_MMO.item_demand.busy=true;assert(not D.begin(p));AI_MMO.item_demand.busy=false
AI_MMO.native_sessions.confirmed=function()return false end;assert(not D.begin(p))
AI_MMO.native_sessions.confirmed=function()return true end
p.ReadCraftRecipe=function(_,id)return {spell_id=id,skill_id=164,required_rank=25,reagents={{item_id=100,count=21}}}end
assert(not D.begin(p),'oversized craft is not silently truncated')
p.ReadCraftRecipe=function()error('native unavailable')end;assert(not D.begin(p))
assert(#observed==2,'no inventory write or invented demand on failure')
print('PASS recipe demand scheduling: known skills, bounded one-craft needs, rotation, identity and backpressure')

-- A thousand unrelated actors must not delay an enrolled actor's observation
-- beyond its lease. Failed transport still uses the per-tick attempt budget.
local q={ReadCraftRecipe=function(_,id)return {spell_id=id,skill_id=164,required_rank=25,reagents={{item_id=100,count=1}}}end,
 GetSkillValue=function()return 30 end}
p.ReadCraftRecipe=q.ReadCraftRecipe
local crowd={};for i=1,998 do crowd[i]={}end;crowd[999]=p;crowd[1000]=q
GetPlayersInWorld=function()return crowd end
AI_MMO.native_sessions.confirmed=function(actor)return actor==p or actor==q end
AI_MMO.cached_playerbot_soul=function(actor)return actor==p and 7 or 8 end
AI_MMO.native_sessions.enrolled=function(id)return id==7 or id==8 end
local attempted={}
AI_MMO.item_demand.publish=function(actor)attempted[#attempted+1]=actor;return false end
assert(interval==250)
tick();assert(#attempted==1 and attempted[1]==p)
tick();assert(#attempted==2 and attempted[2]==q,'round robin survives rejected transport')
AI_MMO.item_demand.busy=true;tick();assert(#attempted==2)
print('PASS crowded recipe demand: bounded scan, one attempt per tick, fairness and busy suppression')
