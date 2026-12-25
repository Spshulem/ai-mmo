local generation,owned,usable=1,2,true
local read,ack,body,requests,timers,results=nil,nil,nil,0,{},{}
local player={GetGUIDLow=function()return 70 end,GetItemCount=function(_,id,bank)assert(id==118 and bank);return owned end,
    CanUseItem=function()return usable end}
AI_MMO={native_sessions={boot_id='boot',confirmed=function()return true end,generation=function()return generation end,enrolled=function()return true end},
    chat_runtime={actor_kind=function()return 'playerbot' end,capture=function(p)return p end,resolve=function(p)return p end},
    cached_playerbot_soul=function()return 7 end,
    sidecar_request_async=function(method,path,_,_,cb)assert(method=='GET' and path=='/living-world/souls/7/item-demand/118');read=cb;return true end,
    sidecar_post_async=function(path,q,_,cb)assert(path=='/living-world/native/item-demand');requests=requests+1;body=q;ack=cb;return true end}
local realOpen=io.open
io.open=function(path,mode)
    if path=='/proc/sys/kernel/random/uuid' then return {read=function()return '11111111-1111-4111-8111-111111111111' end,close=function()end} end
    return realOpen(path,mode)
end
function CreateLuaEvent(fn,delay)timers[#timers+1]={fn=fn,delay=delay}end
assert(loadfile('lua/scripts/18_item_demand.lua'))()
local F=AI_MMO.item_demand
local function done(r)results[#results+1]=r or 'unavailable'end
local revision='{"soul_id":7,"item_id":118,"version":2}'
assert(F.publish(player,118,5,done));assert(not F.publish(player,118,5,done))
read(200,revision);read(200,revision);assert(requests==1 and body.owned_count==2 and body.expected_version==2)
local original=body;ack(503,nil)
local retry=timers[#timers];assert(retry.delay==1000);retry.fn()
assert(body==original and requests==2,'retry preserves event and observation identity')
ack(200,'{"version":3}');ack(200,'{"version":3}');assert(#results==1 and not F.busy)
owned=5;assert(F.publish(player,118,5,done));read(200,revision)
assert(body.owned_count==5,'fulfilled target is still reported');ack(409,nil)
assert(results[2]=='unavailable' and not F.busy,'conflicts do not silently rebase')
usable=false;assert(F.publish(player,118,5,done));read(200,revision);assert(body.usable==false)
generation=2;ack(200,'{"version":3}');assert(#results==2 and not F.busy,'stale session cannot deliver receipt')
assert(F.publish(player,118,5,done));read(200,'{"soul_id":8,"item_id":118,"version":2}')
assert(results[3]=='unavailable','wrong actor revision rejected')
assert(not F.publish(player,118,21,done));assert(not F.publish(player,0,5,done))
assert(F.publish(player,118,5,done));read(200,revision)
local before=requests
for attempt=1,3 do
    ack(503,nil)
    if attempt<3 then timers[#timers].fn() end
end
assert(requests==before+2 and not F.busy and results[4]=='unavailable','at most three attempts')
print('Native item demand: banked counts, clearing shortages, stable retries, conflicts, stale sessions and bounded attempts PASS')
