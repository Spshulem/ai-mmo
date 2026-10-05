os.getenv=function(k) if k=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED' then return '1' end end
function CreateLuaEvent() return 1 end
AI_MMO={chat_runtime={generation=function() return 7 end}}
dofile('lua/scripts/13_continuous_quest_execution.lua')
local reads=0
local row={character_guid=101,native_generation=22,evidence_source='native_lfg_readiness',execution_available=false}
local player={GetGUIDLow=function() return 101 end}
function player:ReadSoulDungeonObservation() reads=reads+1;return row end
local observe=AI_MMO.continuous_quest_execution.dungeon_observation
assert(observe(player,false)==nil and reads==0,'no native read outside cohort')
assert(observe(player,true)==row and reads==1,'bounded observation of this body')
assert(row.actor_generation==7 and row.native_generation==22,'independent Lua and native counters are retained')
row.execution_available=true;assert(observe(player,true)==nil,'readiness cannot grant queue authority')
row.execution_available=false;row.native_generation='22';assert(observe(player,true)==nil,'malformed native generation rejected')
row.native_generation=22;row.character_guid=102;assert(observe(player,true)==nil,'other body rejected')
player.ReadSoulDungeonObservation=function()error('unavailable')end
assert(observe(player,true)==nil,'native failure remains unknown')
player.ReadSoulDungeonObservation=nil
assert(observe(player,true)==nil,'old runtime cannot fabricate readiness')
print('Cohort-only dungeon readiness is body/generation bound, read-only and fail closed PASS')
