-- Execute the real asynchronous transport with a deterministic clock/network.
local clock,timers,responses=0,{},{}
function CreateLuaEvent(fn,delay,repeats)
    assert(repeats==1);timers[#timers+1]={fn=fn,at=clock+delay,delay=delay}
end
function HttpRequest(...)
    local args={...};responses[#responses+1]=args[#args]
end
local function advance(ms)
    clock=clock+ms
    for _,t in ipairs(timers) do if not t.done and t.at<=clock then t.done=true;t.fn() end end
end
dofile('lua/scripts/00_bootstrap.lua')
AI_MMO.SIDECAR_TOKEN='test-fixture'
local calls=0
assert(AI_MMO.sidecar_post_async('/soul/program',{},nil,function(status)
    calls=calls+1;assert(status==200)
end))
assert(timers[#timers].delay==20000)
advance(10000);assert(calls==0 and AI_MMO.HTTP_INFLIGHT==1,'planner timed out before its model response')
responses[1](200,'{}',{});assert(calls==1 and AI_MMO.HTTP_INFLIGHT==0)
advance(10000);assert(calls==1,'completed planner timer fired twice')
for _,path in ipairs({'/soul/program/current','/playerbot/strategy-state','/playerbot/lookup'}) do
    assert(AI_MMO.sidecar_post_async(path,{},nil,function()end))
    assert(timers[#timers].delay==6500,'ordinary read/ack deadline was widened')
    responses[#responses](200,'{}',{})
end
assert(AI_MMO.sidecar_post_async('/soul/authority/decide',{},nil,function()end))
assert(timers[#timers].delay==36000,'authority decide deadline must cover 35s model budget')
responses[#responses](200,'{}',{})
local timeouts=0
assert(AI_MMO.sidecar_post_async('/soul/program',{},nil,function(status,_,headers)
    assert(status==0 and headers.error=='timeout');timeouts=timeouts+1
end))
local late=responses[#responses]
advance(20000);late(200,'{}',{})
assert(timeouts==1 and AI_MMO.HTTP_INFLIGHT==0,'planner timeout must be finite and settled once')
for i=1,6 do assert(AI_MMO.sidecar_post_async('/soul/program',{},nil,function()end)) end
assert(not AI_MMO.sidecar_post_async('/soul/program',{},nil,function()end),'planner bypassed background cap')
for i=1,2 do
    assert(AI_MMO.sidecar_post_async('/playerbot/chat',{player_guid=i},nil,function()end))
    assert(timers[#timers].delay==20000)
end
assert(AI_MMO.HTTP_INFLIGHT==8,'directed chat reservation was lost')
advance(20000);assert(AI_MMO.HTTP_INFLIGHT==0)
print('PASS: slow planner response, short lookups, finite timeout, late callback and reserved chat capacity')
