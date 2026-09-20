local boot='11111111-1111-4111-8111-111111111111'
local lease='22222222-2222-4222-8222-222222222222'
local activity='33333333-3333-4333-8333-333333333333'
local timers,commands,requests={},{},{}
local player={}
function player:GetGUIDLow()return 101 end
function player:IsInWorld()return true end
function player:IsInCombat()return false end
function player:IsAlive()return true end
function player:InBattleground()return false end
function player:GetMap()return {IsDungeon=function()return false end}end
function player:Whisper(text)commands[#commands+1]=text end
function GetPlayersInWorld()return {player}end
function CreateLuaEvent(fn,delay,repeats)timers[#timers+1]={fn=fn,delay=delay,repeats=repeats};return #timers end

AI_MMO={
    native_sessions={ready=true,boot_id=boot,generation=function()return 7 end},
    chat_runtime={actor_kind=function()return 'playerbot'end},
    cached_playerbot_soul=function()return 42 end,
    is_playerbot_session=function()return true end,
    production_decode=function(raw)
        if raw=='candidates' then return {boot_id=boot,candidates={{soul_id=42}}} end
        if raw=='lease' then return {lease_id=lease,activity_id=activity,activity_version=1,
            adapter='quest',target_id=9001,expires_at_ms=os.time()*1000+300000} end
        error('unexpected response')
    end,
    sidecar_request_async=function(method,path,body,headers,callback)
        requests[#requests+1]={method=method,path=path,body=body}
        if method=='GET' then callback(200,'candidates') else callback(200,'lease') end
        return true
    end,
    sidecar_post_async=function(path,body,headers,callback)
        return AI_MMO.sidecar_request_async('POST',path,body,headers,callback)
    end,
}

dofile('lua/scripts/13_continuous_quest_execution.lua')
assert(#timers==1 and timers[1].delay==5000 and timers[1].repeats==0)
timers[1].fn()
assert(#requests==2 and requests[1].method=='GET')
assert(requests[2].path=='/soul/life/quest-executions/claim')
assert(requests[2].body.soul_id==42 and requests[2].body.character_guid==101 and requests[2].body.actor_generation==7)
assert(#commands==2 and commands[1]=='nc +new rpg')
assert(commands[2]=='rpg do quest 9001 @'..lease)
local payload={quest_id=9001}
assert(AI_MMO.continuous_quest_execution.decorate_completion(101,9001,payload))
assert(payload.execution_lease_id==lease and payload.activity_id==activity and payload.activity_version==1)
assert(not AI_MMO.continuous_quest_execution.decorate_completion(101,9001,{}),'completion consumes the local lease once')
timers[1].fn()
assert(#commands==2,'an already-attempted lease never replays native commands')
print('continuous soul quest lease dispatch: PASS')
