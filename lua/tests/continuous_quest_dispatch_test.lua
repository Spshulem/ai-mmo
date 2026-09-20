-- The strategy toggle used to erase the adjacent quest action in Engine::Init.
-- Verify real executor dispatch is one command and never replays a lease.
local oldEnv,oldTime=os.getenv,os.time
os.getenv=function(k) if k=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED' then return '1' end return oldEnv(k) end
local now=1000
os.time=function()return now end
local timers,commands={},{}
local player={}
function player:GetGUIDLow()return 101 end
function player:IsInWorld()return true end
function player:IsInCombat()return false end
function player:IsAlive()return true end
function player:InBattleground()return false end
function player:GetGroup()return nil end
function player:GetMap()return {IsDungeon=function()return false end} end
function player:Whisper(text,_,receiver)assert(receiver==self);commands[#commands+1]=text end
function GetPlayersInWorld()return {player} end
function CreateLuaEvent(fn)timers[#timers+1]=fn end
local boot='00000000-0000-4000-8000-000000000001'
local lease='00000000-0000-4000-8000-000000000002'
AI_MMO={
  native_sessions={ready=true,boot_id=boot},
  chat_runtime={actor_kind=function()return 'playerbot' end,generation=function()return 7 end,
    capture=function(p)return p end,resolve=function(p)return p end},
  is_playerbot_session=function()return true end,cached_playerbot_soul=function()return 42 end,
  production_decode=function(v)return v end,
  sidecar_request_async=function(_,_,_,_,done)
    done(200,{boot_id=boot,candidates={{soul_id=42,character_guid=101,actor_generation=7}},bootstrap_candidates={}})
    return true
  end,
  sidecar_post_async=function(path,_,_,done)
    assert(path=='/soul/life/quest-executions/claim')
    done(200,{lease_id=lease,activity_id=boot,activity_version=1,adapter='quest',target_id=348,expires_at_ms=1300000})
    return true
  end,
}
dofile('lua/scripts/13_continuous_quest_execution.lua')
timers[1]()
assert(#commands==2 and commands[1]=='rpg do quest fence','fence must share the native quest trigger')
assert(commands[2]=='rpg do quest activity '..lease..' 348 0 1300000','quest must be the sole admission command')
now=1006;timers[1]()
assert(#commands==2,'an already attempted lease was dispatched again')
for _,command in ipairs(commands) do assert(not command:match('^nc '),'strategy reset can erase pending admission') end
os.getenv,os.time=oldEnv,oldTime
print('Atomic quest dispatch and one-shot delivery PASS')
