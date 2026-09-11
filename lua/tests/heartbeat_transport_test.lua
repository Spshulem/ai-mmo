local enabled=true
local callbacks={}
os.getenv=function(key)
 if key=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED' then return enabled and '1' or '0' end
 if key=='AI_MMO_SIDECAR_TOKEN' then return 'fixture-token' end
end
function CreateLuaEvent()return 1 end
function HttpRequest(...)local args={...};callbacks[#callbacks+1]=args[#args] end
dofile('lua/scripts/00_bootstrap.lua')
local function post(path,body)
 return AI_MMO.sidecar_post_async(path,body or {},nil,function()end)
end
for _=1,4 do assert(post('/soul/program'))end
assert(not post('/soul/program'),'background cannot occupy heartbeat reserve')
assert(post('/living-world/native/session'),'heartbeat can use reserved slot')
assert(AI_MMO.sidecar_request_async('GET','/living-world/native/cohort?boot_id=fixture',nil,nil,function()end),
 'native cohort control plane has capacity alongside background work')
callbacks[6](200,'{}',{})
assert(AI_MMO.sidecar_request_async('GET','/living-world/souls/49/item-demand/41510',nil,nil,function()end),
 'production demand read has capacity alongside heartbeat')
callbacks[7](200,'{}',{})
assert(post('/living-world/native/production/propose'),'production agreement has reserved capacity')
callbacks[8](200,'{}',{})
assert(post('/living-world/native/rendezvous/evidence'),'rendezvous agreement retains reserved capacity')
assert(not post('/living-world/native/session'),'heartbeats preserve directed capacity')
for _=1,2 do assert(post('/playerbot/chat',{player_guid=1}))end
assert(AI_MMO.HTTP_INFLIGHT==8 and not post('/playerbot/chat',{player_guid=1}))
callbacks[9](200,'{}',{});callbacks[9](200,'{}',{})
assert(AI_MMO.HTTP_INFLIGHT==7,'duplicate callbacks do not release another slot')
for _,callback in ipairs(callbacks)do callback(200,'{}',{})end
assert(AI_MMO.HTTP_INFLIGHT==0)
enabled=false
for _=1,6 do assert(post('/soul/program'))end
assert(not post('/soul/program'),'disabled native evidence preserves original limit')
print('heartbeat transport: reserved capacity, directed capacity, total cap and duplicate callbacks PASS')
