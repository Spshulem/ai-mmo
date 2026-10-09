local boot='11111111-1111-4111-8111-111111111111'
local lease='22222222-2222-4222-8222-222222222222'
local activity='33333333-3333-4333-8333-333333333333'
local timers,commands,requests,events={},{},{},{}
local now,candidateMode,currentGeneration,firstCombat,dropNextGet=1000,'execute',7,false,false
os.time=function()return now end
os.getenv=function(key)if key=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED'then return '1'end end
local player={}
function player:GetGUIDLow()return 101 end
function player:IsInWorld()return true end
function player:IsInCombat()return firstCombat end
function player:IsAlive()return true end
function player:InBattleground()return false end
function player:GetMap()return {IsDungeon=function()return false end}end
function player:GetGroup()return nil end
function player:Whisper(text)commands[#commands+1]=text end
local players={player}
function GetPlayersInWorld()return players end
function CreateLuaEvent(fn,delay,repeats)timers[#timers+1]={fn=fn,delay=delay,repeats=repeats};return #timers end

AI_MMO={
    native_sessions={ready=true,boot_id=boot,generation=function()return 99 end},
    chat_runtime={actor_kind=function()return 'playerbot'end,capture=function(p)return p end,resolve=function(p)return p end,
        generation=function()return currentGeneration end},
    cached_playerbot_soul=function(p)return (type(p)=='table' and p:GetGUIDLow() or p)==102 and 43 or 42 end,
    is_playerbot_session=function()return true end,
    production_decode=function(raw)
        if raw=='candidates' then
            if candidateMode=='deadline' then return {boot_id=boot,candidates={
                {soul_id=42,character_guid=101,actor_generation=8,expires_at_ms=now*1000+300000},
                {soul_id=43,character_guid=102,actor_generation=8,adapter='leave_party',expires_at_ms=now*1000+3000}},
                bootstrap_candidates={}} end
            if candidateMode=='bootstrap' then return {boot_id=boot,candidates={},bootstrap_candidates={{soul_id=42,character_guid=101}}} end
            if candidateMode=='rotate' then return {boot_id=boot,candidates={
                {soul_id=42,character_guid=101,actor_generation=8},
                {soul_id=43,character_guid=102,actor_generation=8}},bootstrap_candidates={}} end
            return {boot_id=boot,candidates={{soul_id=42,character_guid=101,actor_generation=7}},bootstrap_candidates={}}
        end
        if raw=='lease' then return {lease_id=lease,activity_id=activity,activity_version=1,
            adapter='quest',target_id=9001,expires_at_ms=os.time()*1000+300000} end
        error('unexpected response')
    end,
    sidecar_request_async=function(method,path,body,headers,callback)
        requests[#requests+1]={method=method,path=path,body=body}
        if method=='GET' and dropNextGet then dropNextGet=false;return true end
        if method=='GET' then callback(200,'candidates') else callback(200,'lease') end
        return true
    end,
    sidecar_post_async=function(path,body,headers,callback)
        return AI_MMO.sidecar_request_async('POST',path,body,headers,callback)
    end,
    soul_progress={enqueue_native_event=function(_,soul,kind,dedupe,payload)
        events[#events+1]={soul=soul,kind=kind,dedupe=dedupe,payload=payload};return true
    end},
}

dofile('lua/scripts/13_continuous_quest_execution.lua')
assert(#timers==1 and timers[1].delay==1000 and timers[1].repeats==0)
timers[1].fn()
assert(#requests==2 and requests[1].method=='GET')
assert(requests[2].path=='/soul/life/quest-executions/claim')
assert(requests[2].body.soul_id==42 and requests[2].body.character_guid==101 and requests[2].body.actor_generation==7)
assert(#commands==2 and commands[1]=='rpg do quest fence')
assert(commands[2]=='rpg do quest activity '..lease..' 9001 0 '..(os.time()*1000+300000))
local payload={quest_id=9001}
assert(AI_MMO.continuous_quest_execution.decorate_completion(player,9001,payload))
assert(payload.execution_lease_id==lease and payload.activity_id==activity and payload.activity_version==1)
assert(#commands==3 and commands[3]=='rpg do quest fence','completion restores soul-owned idle authority')
assert(not AI_MMO.continuous_quest_execution.decorate_completion(player,9001,{}),'completion consumes the local lease once')
timers[1].fn()
assert(#commands==3,'an already-attempted lease never replays native commands')
-- A plan observed for a prior login is never claimed. The current body emits
-- a fresh snapshot so the old plan can be retired and appraised again.
currentGeneration=8;now=now+5;timers[1].fn()
assert(#requests==3,'generation mismatch does not claim the stale candidate')
assert(events[1].kind=='quest.snapshot' and events[1].soul==42,'generation mismatch stimulates a fresh soul decision')
AI_MMO.continuous_quest_execution.active[101]={lease_id=lease,activity_id=activity,activity_version=1,
    target_id=9001,expires_at_ms=os.time()*1000+300000,soul_id=42,generation=7}
assert(not AI_MMO.continuous_quest_execution.decorate_completion(player,9001,{}),'a new body cannot complete an old-body lease')
AI_MMO.continuous_quest_execution.active[101]=nil
candidateMode='bootstrap';now=now+601;timers[1].fn()
assert(events[2].kind=='quest.snapshot' and events[2].soul==42,'current-boot native state stimulates a soul decision')
-- A fresh lease that never finishes stops Playerbot autonomy and returns a
-- native failure to the soul inbox for reassessment.
AI_MMO.continuous_quest_execution.attempted[lease]=nil
AI_MMO.continuous_quest_execution.active[101]={lease_id=lease,activity_id=activity,activity_version=1,
    target_id=9001,expires_at_ms=os.time()*1000-1,soul_id=42,generation=8}
AI_MMO.continuous_quest_execution.fenced[101]=nil
timers[1].fn()
assert(events[3].kind=='quest.execution.failed' and events[3].payload.reason=='lease_expired')
assert(commands[#commands]=='rpg do quest fence')
-- One protected oldest plan cannot monopolize the executor. The rotating
-- candidate scan admits another independently eligible soul in the same poll.
local second={}
function second:GetGUIDLow()return 102 end
function second:IsInWorld()return true end
function second:IsInCombat()return false end
function second:IsAlive()return true end
function second:InBattleground()return false end
function second:GetMap()return {IsDungeon=function()return false end}end
function second:GetGroup()return nil end
function second:Whisper(text)commands[#commands+1]=text end
players={player,second};firstCombat=true;candidateMode='rotate';now=now+5
AI_MMO.continuous_quest_execution.attempted[lease]=nil
timers[1].fn()
assert(requests[#requests].body.soul_id==43 and requests[#requests].body.character_guid==102,
    'a protected candidate does not starve the next soul-owned plan')
-- Full-population Lua pressure can starve an accepted HTTP callback and its
-- ordinary timer. The world-update drive must release that poll and retry.
players={player};firstCombat=false;candidateMode='bootstrap';dropNextGet=true;now=now+5
local before=#requests;timers[1].fn()
assert(AI_MMO.continuous_quest_execution.pending,'the dropped callback leaves one bounded pending poll')
now=now+16;timers[1].fn()
assert(not AI_MMO.continuous_quest_execution.pending and #requests>=before+2,
    'the world-update watchdog releases and retries a starved poll')
-- Cursor rotation must not spend a short independent approval's final poll on
-- a longer quest. Only scheduling is stubbed; this test proves no gameplay.
players={player,second};candidateMode='deadline';now=now+5
local departures=0
AI_MMO.continuous_party_departure={drive=function()end,claim=function(actor,soul,b)
    assert(actor==second and soul==43 and b==boot)
    departures=departures+1;return true
end}
AI_MMO.continuous_quest_execution.candidateCursor=2
before=#requests;timers[1].fn()
assert(departures==1 and #requests==before+1,'nearest deadline precedes the rotated longer quest')
-- An urgent but protected/unready actor cannot monopolize a poll. Existing
-- generation and exact claim gates still decide whether another plan can run.
AI_MMO.continuous_party_departure.claim=function()return false end
AI_MMO.continuous_quest_execution.candidateCursor=2
now=now+5;before=#requests;timers[1].fn()
assert(#requests==before+2 and requests[#requests].body.soul_id==42,
    'unready earliest deadline yields to independently eligible later candidates')
print('continuous soul quest lease dispatch: PASS')
