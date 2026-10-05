local now=1000;os.time=function()return now end
function RegisterPlayerEvent()end
local world={};function RegisterServerEvent(id,fn)world[id]=fn end
function CreateLuaEvent()end
local sent
io.open=function()return{read=function()return '11111111-1111-4111-8111-111111111111'end,close=function()end}end
AI_MMO={native_sessions={boot_id='11111111-1111-4111-8111-111111111111',generation=function()return 7 end},
    sidecar_post_async=function(_,body)sent=body;return true end}
local player={GetGUIDLow=function()return 101 end}
dofile('lua/scripts/07_soul_progress.lua')
local r=AI_MMO.soul_progress
local payload={party_departure_receipt={departed_at_ms=1000123}}
assert(r.enqueue_native_event(player,1,'party.departed','native:precise',payload,1000123))
world[13]();assert(sent and sent.occurred_at_ms==1000123 and sent.observed_at_ms>=sent.occurred_at_ms)
assert(not r.enqueue_native_event(player,1,'party.departed','native:future',payload,1001000))
assert(not r.enqueue_native_event(player,1,'quest.completed','wrong:adapter',payload,1000123))
print('Party departure native millisecond occurrence accepts only bound, nonfuture terminal receipt PASS')
