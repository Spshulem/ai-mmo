os.getenv=function()return nil end
local now=1000;os.time=function()return now end
local tick;function CreateLuaEvent(fn,ms,repeats)if repeats==0 then tick=fn end;return 1 end
local function actor(id)
 return {id=id,ReadCraftRecipe=function()return {spell_id=1,skill_id=164,required_rank=1,
  reagents={{item_id=100,count=2},{item_id=200,count=1}}}end,GetSkillValue=function()return 10 end}
end
local a,b=actor(7),actor(8)
GetPlayersInWorld=function()return {a,b}end
local rows,reads={},0
AI_MMO={native_sessions={ready=true,boot_id='boot',confirmed=function()return true end,enrolled=function(id)return id==7 or id==8 end},
 chat_runtime={actor_kind=function()return 'playerbot'end},cached_playerbot_soul=function(p)return p.id end,
 item_demand={publish=function(p,id,n)rows[#rows+1]={soul=p.id,item=id,count=n};return true end}}
dofile('lua/scripts/25_production_json.lua')
local response='{"boot_id":"boot","hints":[{"soul_id":7,"item_id":200}],"observation_only":true,"command_authorized":false}'
AI_MMO.sidecar_request_async=function(_,path,_,_,cb)
 reads=reads+1;assert(path:find('/native/owed-demand-hints?',1,true));cb(200,response);cb(200,response);return true
end
dofile('lua/scripts/38_recipe_demand_scheduler.lua')
assert(AI_MMO.recipe_demand_scheduler.configure({1}))
for _=1,4 do tick()end
assert(#rows==4 and reads==1)
assert(rows[1].soul==7 and rows[2].soul==8 and rows[3].soul==7)
assert(rows[4].soul==7 and rows[4].item==200 and rows[4].count==1,'owed requirement gets a native observation turn')
tick();assert(rows[5].soul==8,'ordinary rotation is preserved')
assert(not AI_MMO.recipe_demand_scheduler.begin(a,999),'hint cannot manufacture a missing recipe')
AI_MMO.item_demand.busy=true;tick();assert(#rows==5);AI_MMO.item_demand.busy=false
-- Invalid or previous-boot hints cannot keep priority after cache expiry.
now=1061;response='{"boot_id":"retired","hints":[{"soul_id":7,"item_id":200}],"observation_only":true,"command_authorized":false}'
tick();tick();tick();assert(rows[8].soul==7 and rows[7].soul==8,'expired priority falls back to ordinary rotation')
assert(reads==2)
print('PASS owed-demand scheduling: bounded priority, normal fairness, real recipes, TTL and duplicate callbacks')
