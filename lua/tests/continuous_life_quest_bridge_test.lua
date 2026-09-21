-- Execute from the repository root with Lua 5.2; no server/network needed.
local handlers,timers,sent={}, {}, {}
local cachedSoul=42
local originalOpen=io.open
local sequence=0
io.open=function(path,mode)
    if path=='/proc/sys/kernel/random/uuid' then
        sequence=sequence+1
        local value=string.format('00000000-0000-4000-8000-%012d',sequence)
        return {read=function()return value end,close=function()end}
    end
    return originalOpen(path,mode)
end
AI_MMO={
    chat_runtime={MAX_PLAYERS=3200},
    native_sessions={boot_id='11111111-1111-4111-8111-111111111111',generation=function()return 7 end},
    is_playerbot_session=function()return true end,
    cached_playerbot_soul=function()return cachedSoul end,
    find_playerbot_soul_async=function(guid,callback)assert(guid==101);callback(42);return true end,
    sidecar_post_async=function(path,body,_,callback)
        sent[#sent+1]={path=path,body=body};callback(202,'{}',{});return true
    end,
}
function RegisterPlayerEvent(id,fn)handlers[id]=fn end
function CreateLuaEvent(fn)timers[#timers+1]=fn;return #timers end
local player={}
function player:GetGUIDLow()return 101 end
function player:GetLevel()return 23 end
function player:GetXP()return 456 end
dofile('lua/scripts/07_soul_progress.lua')
handlers[54](54,player,9001)
assert(#timers==1,'quest completion did not schedule durable delivery')
timers[1]()
assert(#sent==1 and sent[1].path=='/soul/life/events')
local event=sent[1].body
assert(event.soul_id==42 and event.actor_soul_id==42 and event.actor_generation==7)
assert(event.source.kind=='native' and event.source.identity=='worldserver.quest')
assert(event.source.boot_id=='11111111-1111-4111-8111-111111111111')
assert(event.kind=='quest.completed' and event.authority=='observed' and event.audience=='self')
assert(event.payload.quest_id==9001 and event.payload.level==23 and event.payload.xp==456)
assert(#event.payload.eligible_target_ids==0 and #event.payload.available_adapters==0)
assert(event.payload.outcome=='completed' and event.payload.evidence_source=='native_quest_reward')
assert(event.dedupe_key=='quest:9001:completed:soul:42:generation:7')
handlers[54](54,player,9001)
assert(#timers==1 and #sent==1,'duplicate native reward was delivered twice')
cachedSoul=nil
handlers[54](54,player,9002)
assert(#timers==2,'cold mapping dropped a native quest completion')
timers[2]()
assert(#sent==2 and sent[2].body.payload.quest_id==9002,'resolved cold mapping did not reach the inbox bridge')
AI_MMO.continuous_quest_execution={active={[101]={target_id=9003,soul_id=42,generation=7,
    lease_id='22222222-2222-4222-8222-222222222222',activity_id='33333333-3333-4333-8333-333333333333',
    activity_version=1,expires_at_ms=os.time()*1000+10000}}}
handlers[63](63,player,9004)
assert(#sent==2 and #timers==2,'another quest cannot borrow the acquisition receipt')
handlers[63](63,player,9003)
timers[3]()
assert(sent[3].body.kind=='quest.accepted' and sent[3].body.payload.quest_id==9003)
assert(sent[3].body.payload.execution_lease_id=='22222222-2222-4222-8222-222222222222')
assert(AI_MMO.continuous_quest_execution.active[101],'acceptance is not completion')
io.open=originalOpen
print('Continuous-life native quest event delivery contract PASS')
