-- Execute from the repository root with Lua 5.2; no server/network needed.
local handlers, sent = {}, {}
AI_MMO = {
    is_playerbot_session = function(p) return p.bot == true end,
    chat_runtime = {actor_kind = function(p) return p.bot and 'playerbot' or 'human' end},
    sidecar_post_async = function(_, body) sent[#sent + 1] = body; return true end,
}
function RegisterPlayerEvent(id, fn) handlers[id] = fn end
local function actor(id, instance, phase, distance)
    local p = { bot = true }
    function p:GetGUIDLow() return id end
    function p:GetName() return "Fixture" .. id end
    function p:IsInWorld() return true end
    function p:GetMapId() return 0 end
    function p:GetInstanceId() return instance end
    function p:GetPhaseMask() return phase end
    function p:GetX() return 0 end
    function p:GetY() return 0 end
    function p:GetLevel() return 20 end
    function p:GetDistance(other) return other.distance end
    function p:GetCreaturesInRange() return {} end
    p.distance = distance or 0
    return p
end
dofile("lua/scripts/soul_observe.lua")
assert(not handlers[55] and not handlers[20], "private group activity is observable")
local human = actor(1, 7, 1)
human.bot = false
function human:GetPlayersInRange()
    return { actor(2, 7, 1, 10), actor(3, 8, 1, 10), actor(4, 7, 2, 10), actor(5, 7, 1, 50) }
end
handlers[13](13, human, 19)
assert(#sent == 1 and #sent[1].witnesses.character_guids == 1)
assert(sent[1].witnesses.character_guids[1] == 2, "cross-instance, phase, or distant witness leaked")
assert(sent[1].witnesses.instance == 7 and sent[1].witnesses.phase == 1)
assert(sent[1].actor_kind == 'human', 'observer must preserve native actor classification')
local unavailable = actor(6, 7, 1)
unavailable.GetPlayersInRange = function() error("native API unavailable") end
handlers[13](13, unavailable, 19)
assert(#sent==1 and AI_MMO.observation_delivery.witness_unavailable==1, "missing native method must not enqueue a no-op")
local alone=actor(7,7,1);alone.GetPlayersInRange=function()return {} end
handlers[13](13,alone,19)
assert(#sent==1 and AI_MMO.observation_delivery.no_witnesses==1,'empty audience consumed transport capacity')
local observedBot=actor(8,7,1);observedBot.GetPlayersInRange=function()return {actor(9,7,1,2)} end
handlers[13](13,observedBot,19)
assert(sent[2].actor_kind == 'playerbot', 'bot observation must not be classified as human')
print("PASS: native witness boundary, phase/instance/distance isolation, private group exclusion, missing API")
local originalTime,originalPrint=os.time,print
local now,logs,callback,sequence=100,{},nil,100
os.time=function()return now end
print=function(message)logs[#logs+1]=message end
AI_MMO.sidecar_post_async=function(_,_,_,cb)callback=cb;return true end
local function observe(status,headers)
    sequence=sequence+1;local p=actor(sequence,7,1);p.GetPlayersInRange=function()return {actor(900,7,1,2)} end
    handlers[13](13,p,19);callback(status,nil,headers);callback(status,nil,headers)
end
observe(200,{})
for i=1,10 do observe(0,{error='local_backpressure'}) end
assert(#logs==1 and AI_MMO.observation_delivery.local_backpressure==10)
now=130;observe(0,{error='timeout'})
assert(#logs==2 and logs[2]:find('backpressure=10',1,true) and logs[2]:find('timeout=1',1,true))
observe(503,{error='untrusted diagnostic'})
observe(0,{error='untrusted diagnostic'})
observe(0,{error='internal_token_unavailable'})
observe(0,{error='http_request_unavailable'})
local d=AI_MMO.observation_delivery
assert(d.succeeded==1 and d.http_error==1 and d.transport_error==1 and d.internal_token_unavailable==1 and d.http_request_unavailable==1)
assert(#logs==2 and d.attempted==18,'duplicate callback or per-event log flood')
for _,line in ipairs(logs)do assert(not line:find('Fixture',1,true) and not line:find('untrusted',1,true))end
os.time,print=originalTime,originalPrint
print('PASS: bounded observation failure diagnostics, duplicate callback, safe reasons and log throttling')
