local callbacks,now={},1000
os.time=function()return now end
os.getenv=function(key)
 if key=='AI_MMO_SIDECAR_TOKEN' then return 'fixture-token' end
 if key=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED' then return '1' end
end
function CreateLuaEvent()return 1 end
function HttpRequest(...)
 local args={...};callbacks[#callbacks+1]=args[#args]
end
dofile('lua/scripts/00_bootstrap.lua')

local observed={}
assert(AI_MMO.find_playerbot_soul_async(100029,function(soul,errorName)
 observed[#observed+1]={soul=soul,errorName=errorName}
end))
assert(#callbacks==1)
callbacks[1](0,nil,{error='local_backpressure'})
assert(observed[1].soul==nil and observed[1].errorName=='lookup_failed')

-- An immediate retry must reach transport; failure is not a cached miss.
assert(AI_MMO.find_playerbot_soul_async(100029,function(soul,errorName)
 observed[#observed+1]={soul=soul,errorName=errorName}
end))
assert(#callbacks==2,'transport failure poisoned the mapping miss cache')
callbacks[2](200,'{"soul_id":49}',{})
assert(observed[2].soul==49 and observed[2].errorName==nil,
 'expected resolved soul 49, got '..tostring(observed[2].soul)..' / '..tostring(observed[2].errorName))
assert(AI_MMO.cached_playerbot_soul(100029)==49)
AI_MMO.find_playerbot_soul_async(100029,function(soul)observed[#observed+1]={soul=soul}end)
assert(#callbacks==2 and observed[3].soul==49,'positive mapping did not remain cached')

-- A successful authoritative response without a mapping may be cached briefly.
AI_MMO.find_playerbot_soul_async(100030,function()end)
assert(#callbacks==3);callbacks[3](200,'{}',{})
local _,kind=AI_MMO.find_playerbot_soul_async(100030,function()end)
assert(#callbacks==3 and kind=='cached_miss')

local syncCalls=0
AI_MMO.sidecar_post=function()
 syncCalls=syncCalls+1
 if syncCalls==1 then return nil end
 return '{"soul_id":50}'
end
assert(AI_MMO.find_playerbot_soul(100050)==nil)
assert(AI_MMO.find_playerbot_soul(100050)==50 and syncCalls==2,
 'synchronous transport failure poisoned the mapping miss cache')
print('playerbot mapping cache: transport failures retry, authoritative misses expire, positives persist PASS')
