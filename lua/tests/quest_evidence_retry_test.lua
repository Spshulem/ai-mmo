for _,path in ipairs({'lua/scripts/12_quest_execution.lua','lua/scripts/11_quest_commitments.lua'}) do
local file=assert(io.open(path,'r'));local source=file:read('*a');file:close()
local fragment=assert(source:match('(local function post.-)\nfunction E.begin') or source:match('(local function post.-)\nlocal function claim'))
local timers,calls={},{};local now=1000
os.time=function()return now end
function CreateLuaEvent(fn,ms)timers[#timers+1]={fn=fn,ms=ms}end
AI_MMO={sidecar_post_async=function(path,body,_,cb)calls[#calls+1]={body=body,cb=cb};return true end}
local post=assert(load(fragment..'\nreturn post'))()
local body={operation_id='same-operation'};local done=0
post('/commitments/transition',body,function(ok)assert(ok);done=done+1 end)
calls[1].cb(503);assert(done==0)
for _,t in ipairs(timers) do if t.ms==1000 then t.fn();break end end
assert(#calls==2 and calls[1].body==calls[2].body)
calls[2].cb(200,'receipt');calls[1].cb(200,'late');assert(done==1)
timers={};calls={};done=0
post('/commitments/transition',body,function(ok)assert(not ok);done=done+1 end)
calls[1].cb(409);assert(done==1 and #calls==1,'conflicts are not retried')
timers={};calls={};done=0
post('/commitments/transition',body,function(ok)assert(not ok);done=done+1 end)
for attempt=1,3 do
    now=1000+attempt*5;calls[attempt].cb(0)
    if attempt<3 then
        local retry
        for _,t in ipairs(timers) do if t.ms==1000 then retry=t.fn end end
        assert(retry);retry()
    end
end
assert(done==1 and #calls==3,'retry budget is finite')
print('Quest evidence retry: immutable identity, stale callback, conflict and exhaustion PASS')
end
