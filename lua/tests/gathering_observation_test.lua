local enabled=false
os.getenv=function(key)if key=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED' or (enabled and key=='AI_MMO_SOUL_GATHERING_ENABLED') then return '1' end end
function CreateLuaEvent()return 1 end
AI_MMO={}
dofile('lua/scripts/13_continuous_quest_execution.lua')
local reads=0
local nodes={}
local player={GetGameObjectsInRange=function(_,radius)assert(radius==80);return nodes end}
function player:ReadSoulGatheringObservation(node)reads=reads+1;return node end
local function row(id)return {node_guid=id,entry=1731,skill_id=186,required_skill=1,skill_value=75,
 distance_yards=30,evidence_source='native_gathering_node',execution_available=false,inventory_capacity_verified=false}end
nodes={row(1)}
local observe=AI_MMO.continuous_quest_execution.gathering_observations
assert(#observe(player,false)==0 and reads==0,'outside cohort performs no observation')
assert(#observe(player,true)==1 and reads==1)
nodes[1].execution_available=true;assert(#observe(player,true)==0,'observation cannot claim execution permission')
enabled=true
AI_MMO.continuous_gathering={allowed_actor=function()return false end}
assert(observe(player,true)[1].execution_available==false,'outside execution selector remains observation only')
nodes[1].execution_available=true
AI_MMO.continuous_gathering.allowed_actor=function()return true end
assert(observe(player,true)[1].execution_available==true,'native permission also requires the explicit execution selector');enabled=false
nodes[1]=row(1);nodes[1].inventory_capacity_verified=true;assert(#observe(player,true)==0)
nodes[1]=row(1);nodes[1].skill_value=0;assert(#observe(player,true)==0)
nodes[1]=row(1);nodes[1].distance_yards=81;assert(#observe(player,true)==0)
nodes[1]=row(1);nodes[1].node_guid='1';assert(#observe(player,true)==0)
nodes={};for i=1,30 do nodes[i]=row(i) end
assert(#observe(player,true)==4,'bounded model-visible observations')
nodes={};for i=1,30 do nodes[i]=false end
reads=0;assert(#observe(player,true)==0 and reads==20,'bounded native probing')
nodes={row(1),row(2)}
player.ReadSoulGatheringObservation=function(_,node)if node.node_guid==2 then error('native unavailable') end;return node end
assert(#observe(player,true)==0,'native errors cannot leave partial confident observations')
player.ReadSoulGatheringObservation=nil;assert(#observe(player,true)==0,'older native runtime degrades without a fabricated capability')
print('Gathering observations are bounded, cohort-only, non-authorizing and fail closed PASS')
