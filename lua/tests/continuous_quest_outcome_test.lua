-- A dispatch is not native admission; preserve exact evidence on outbox retry.
local now=1000
os.time=function()return now end
os.getenv=function(k)if k=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED'then return '1'end end
local drive,phase,queued,throws,reads,generation,events,commands
local id='11111111-1111-4111-8111-111111111111'
local activity='22222222-2222-4222-8222-222222222222'
local p={}
function p:GetGUIDLow()return 1 end
function p:IsInWorld()return true end
function p:Whisper(command)commands[#commands+1]=command end
function p:ReadOwnedQuestExecution(command)
    reads=reads+1
    assert(command=='acquire '..id..' 44 0 999000')
    if throws then error('unavailable')end
    return phase
end
function GetPlayersInWorld()return {p}end
function CreateLuaEvent(fn)drive=fn end
AI_MMO={native_sessions={ready=false},chat_runtime={generation=function()return generation end},
    soul_progress={enqueue_native_event=function(_,soul,kind,key,payload)
        assert(soul==8 and kind=='quest.execution.failed' and key=='quest:execution:'..id..':failed')
        events[#events+1]=payload
        return queued
    end}}
dofile('lua/scripts/13_continuous_quest_execution.lua')
local E=AI_MMO.continuous_quest_execution
local function reset(value)
    phase,queued,throws,reads,generation,events,commands=value,true,false,0,7,{},{}
    E.active[1]={lease_id=id,activity_id=activity,activity_version=3,target_id=44,
        expires_at_ms=999000,soul_id=8,generation=7,accept_quest=true}
end
for _,case in ipairs({{'unobserved','native_admission_unobserved'},
    {'retired','native_lease_retired'},{'admitted','lease_expired'},{'unexpected','lease_expired'}}) do
    reset(case[1]);drive()
    assert(reads==1 and #events==1 and E.active[1]==nil)
    assert(events[1].reason==case[2] and events[1].execution_lease_id==id)
    assert(events[1].activity_id==activity and events[1].activity_version==3 and events[1].quest_id==44)
    assert(commands[1]=='rpg do quest fence','deadline still fences native execution')
end
reset('admitted');throws=true;drive()
assert(events[1].reason=='lease_expired' and events[1].native_admission_status=='unknown')
reset('unobserved');generation=8;drive()
assert(reads==0 and #events==0,'new login cannot supply evidence for a prior body')
reset('admitted');queued=false;drive()
assert(E.active[1] and #events==1,'outbox rejection must not drop the only terminal receipt')
phase='retired';queued=true;drive()
assert(not E.active[1] and #events==2)
assert(events[2].native_admission_status=='admitted','fencing cannot rewrite frozen evidence')
assert(events[1].reason==events[2].reason)
drive();assert(#events==2,'accepted receipt is delivered once without command replay')
print('Quest native admission outcomes and outbox retry PASS')
