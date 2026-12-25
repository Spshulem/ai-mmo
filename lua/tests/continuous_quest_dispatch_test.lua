-- The strategy toggle used to erase the adjacent quest action in Engine::Init.
-- Verify real executor dispatch is one command and never replays a lease.
local oldEnv,oldTime=os.getenv,os.time
os.getenv=function(k) if k=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED' then return '1' end return oldEnv(k) end
local now=1000
os.time=function()return now end
local timers,commands={},{}
local mapping,lookups,claims=nil,{},0
local snapshots=0
local dueReview=false
local snapshotIds={}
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
    capture=function()return {guid=101} end,resolve=function()return player end},
  is_playerbot_session=function()return true end,cached_playerbot_soul=function()return mapping end,
  find_playerbot_soul_async=function(_,done)lookups[#lookups+1]=done;return true end,
  sidecar_request_async=function(_,_,_,_,done)
    done(200,'{"boot_id":"'..boot..'","candidates":[{"soul_id":42,"character_guid":101,"actor_generation":7}],"bootstrap_candidates":[{"soul_id":42,"character_guid":101,"due_cohort_review":'..tostring(dueReview)..'}]}')
    return true
  end,
  sidecar_post_async=function(path,_,_,done)
    assert(path=='/soul/life/quest-executions/claim')
    claims=claims+1
    done(200,'{"lease_id":"'..lease..'","activity_id":"'..boot..'","activity_version":1,"adapter":"quest","target_id":348,"expires_at_ms":'..(now*1000+300000)..'}')
    return true
  end,
  soul_progress={enqueue_native_event=function(_,soul,kind,id)
    assert(not snapshotIds[id],'fresh review must have a distinct durable dedupe key');snapshotIds[id]=true
    assert(soul==42 and kind=='quest.snapshot');snapshots=snapshots+1;return true
  end},
}
dofile('lua/scripts/25_production_json.lua')
dofile('lua/scripts/13_continuous_quest_execution.lua')
timers[1]()
assert(claims==0 and #commands==0,'cold identity cache must hydrate before consuming a durable lease')
mapping=42
for _,done in ipairs(lookups)do done(mapping)end
assert(claims==1,'the hydrated actor may claim once')
for _,done in ipairs(lookups)do done(mapping)end
assert(claims==1,'duplicate lookup callbacks cannot replay the claim')
assert(#commands==2 and commands[1]=='rpg do quest fence','fence must share the native quest trigger')
assert(commands[2]=='rpg do quest activity '..lease..' 348 0 1300000','quest must be the sole admission command')
now=1006;timers[1]()
assert(#commands==2,'an already attempted lease was dispatched again')
local previous=claims;mapping=99;now=1012;timers[1]()
assert(claims==previous,'a mismatched identity must not consume a lease')
for _,command in ipairs(commands) do assert(not command:match('^nc '),'strategy reset can erase pending admission') end
-- Cold mapping lookup above is asynchronous. Test a fresh successful claim
-- synchronously, which previously returned before the bootstrap slot.
mapping=42;now=1700
AI_MMO.continuous_quest_execution.active={}
AI_MMO.continuous_quest_execution.attempted={}
AI_MMO.continuous_quest_execution.snapshots={}
local priorSnapshots=snapshots
timers[1]()
assert(snapshots==priorSnapshots+1,'successful execution claims must not starve due-review observations')
now=1706;timers[1]()
assert(snapshots==priorSnapshots+1,'independent snapshot slot retains its rate limit')
now=1760;timers[1]()
assert(snapshots==priorSnapshots+1,'wider population retains the 600-second throttle')
dueReview=true;now=1766;timers[1]()
assert(snapshots==priorSnapshots+2,'server-selected due cohort review refreshes after 60 seconds')
now=1825;timers[1]()
assert(snapshots==priorSnapshots+2,'due review cannot bypass the 60-second throttle')
now=1830;timers[1]()
assert(snapshots==priorSnapshots+3,'successive due reviews use fresh dedupe slots')
dueReview=false;now=1890;timers[1]()
assert(snapshots==priorSnapshots+3,'returning to wider cadence does not reset observation throttle')
assert(#commands==4,'observation reviews cannot replay an attempted native lease')
os.getenv,os.time=oldEnv,oldTime
print('Atomic quest dispatch and one-shot delivery PASS')
