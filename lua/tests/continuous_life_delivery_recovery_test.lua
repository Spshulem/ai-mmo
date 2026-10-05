-- Real event bridge with deliberately starved timers and a lost HTTP callback.
local now=1000
os.time=function()return now end
local world,handlers,sent={}, {}, {}
local sequence=0
io.open=function(path)
    assert(path=='/proc/sys/kernel/random/uuid')
    sequence=sequence+1
    return {read=function()return string.format('00000000-0000-4000-8000-%012d',sequence)end,close=function()end}
end
function RegisterPlayerEvent(id,fn)handlers[id]=fn end
function RegisterServerEvent(id,fn)world[id]=fn end
function CreateLuaEvent()return 1 end -- accepted, but never executes
AI_MMO={
    native_sessions={boot_id='11111111-1111-4111-8111-111111111111',generation=function()return 7 end},
    sidecar_post_async=function(path,body,_,done)
        assert(path=='/soul/life/events')
        sent[#sent+1]={body=body,done=done};return true
    end,
}
local player={GetGUIDLow=function()return 101 end}
dofile('lua/scripts/07_soul_progress.lua')
local function enqueue(n)
    assert(AI_MMO.soul_progress.enqueue_native_event(player,42,'quest.snapshot','snapshot:'..n,
        {eligible_target_ids={},available_adapters={}}))
end
enqueue(1);enqueue(2)
world[13]();assert(#sent==1,'world update must deliver despite a starved timer')
world[13]();assert(#sent==1,'same tick must not duplicate in-flight work')
now=1011;world[13]();assert(#sent==1,'live callback deadline must be preserved')
now=1012;world[13]();assert(#sent==1,'lost callback starts bounded backoff')
now=1014;world[13]();assert(#sent==2,'world updates must retry a lost callback')
assert(sent[1].body==sent[2].body,'retry must retain the exact idempotent event')
sent[1].done(202);now=1015;world[13]()
assert(#sent==2,'late callback cannot consume or advance the newer request')
sent[2].done(202);now=1016;world[13]();assert(#sent==3)
assert(sent[3].body.dedupe_key=='snapshot:2','success advances FIFO once')
sent[2].done(202);sent[3].done(400);now=1017;world[13]()
assert(#sent==3,'permanent rejection must not be replayed')
enqueue(3)
for attempt=1,10 do
    now=now+65;world[13]();assert(#sent==3+attempt)
    sent[#sent].done(0)
end
now=now+65;world[13]()
assert(#sent==13,'retry exhaustion must remain terminal')
local precise=now*1000+123
assert(not AI_MMO.soul_progress.enqueue_native_event(player,42,'duel.completed','duel-invalid',
    {duel_receipt={ended_at_ms=precise},peer_duel_receipt={ended_at_ms=precise-1}},precise),
    'one-sided terminal timestamps cannot claim precise native occurrence')
assert(AI_MMO.soul_progress.enqueue_native_event(player,42,'duel.completed','duel-terminal',
    {duel_receipt={ended_at_ms=precise},peer_duel_receipt={ended_at_ms=precise}},precise))
now=now+1;world[13]()
assert(#sent==14 and sent[14].body.occurred_at_ms==precise and sent[14].body.observed_at_ms==precise,
    'durable outbox must preserve the exact shared native duel-end instant')
print('World-driven native event delivery, exact retry, late callback and exhaustion PASS')
