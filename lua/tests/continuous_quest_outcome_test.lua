-- A dispatch is not native admission; preserve exact evidence on outbox retry.
local now=1000
os.time=function()return now end
os.getenv=function(k)if k=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED'then return '1'end end
local drive,phase,queued,throws,reads,generation,events,commands
local retirementDetail,clearAt,acquisition
local id='11111111-1111-4111-8111-111111111111'
local activity='22222222-2222-4222-8222-222222222222'
local p={}
function p:GetGUIDLow()return 1 end
function p:IsInWorld()return true end
function p:Whisper(command)commands[#commands+1]=command end
function p:ReadOwnedQuestExecution(command)
    reads=reads+1
    assert(command=='acquire '..id..' 44 0 999000' or command=='activity '..id..' 44 0 999000')
    if throws then error('unavailable')end
    return phase,retirementDetail,clearAt,acquisition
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
    retirementDetail,clearAt,acquisition=nil,nil,nil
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
assert(reads==0 and #events==0 and #commands==0,'new login cannot supply evidence or be fenced for a prior body')
reset('admitted');queued=false;drive()
assert(E.active[1] and #events==1,'outbox rejection must not drop the only terminal receipt')
phase='retired';queued=true;drive()
assert(not E.active[1] and #events==2)
assert(events[2].native_admission_status=='admitted','fencing cannot rewrite frozen evidence')
assert(events[1].reason==events[2].reason)
drive();assert(#events==2,'accepted receipt is delivered once without command replay')
print('Quest native admission outcomes and outbox retry PASS')

-- Native retirement is final before the deadline; unknown admission is not.
now=998
for _,value in ipairs({'admitted','unobserved','unexpected'}) do
    reset(value);drive()
    assert(reads==1 and #events==0 and E.active[1] and #commands==0)
end
reset('retired');drive()
assert(reads==1 and #events==1 and not E.active[1])
assert(events[1].reason=='native_lease_retired' and events[1].evidence_source=='native_execution_retirement')
reset('retired');queued=false;drive()
assert(E.active[1] and #events==1)
phase='admitted';queued=true;drive()
assert(not E.active[1] and #events==2 and events[2].native_admission_status=='retired')
assert(events[2].evidence_source=='native_execution_retirement')
reset('retired');generation=8;drive()
assert(reads==0 and #events==0 and E.active[1],'changed body cannot report early retirement')
reset('retired');throws=true;drive()
assert(reads==1 and #events==0 and E.active[1],'failed status read is not native retirement')
for _,detail in ipairs({'clock_regressed','lease_expired','quest_changed','group_changed','owner_changed','native_ineligible',
    'objective_spawn_unavailable','objective_poi_unavailable','reward_poi_unavailable','objective_visit_no_progress',
    'reward_visit_no_progress','quest_status_ended','ai_full_reset'}) do
    reset('retired');retirementDetail=detail;clearAt=997500;queued=false;drive()
    assert(events[1].native_retirement_reason==detail and E.active[1])
    assert(events[1].native_objective_clear_observed_at_ms==997500)
    clearAt=998000
    retirementDetail='owner_changed';phase='admitted';queued=true;drive()
    assert(events[2].native_retirement_reason==detail,'retry cannot rewrite exact native retirement evidence')
    assert(events[2].native_objective_clear_observed_at_ms==997500,'retry cannot rewrite native clear time')
end
for _,badTime in ipairs({0,-1,999000,997500.5,9007199254740992,'997500',false,{}}) do
    reset('retired');retirementDetail='ai_full_reset';clearAt=badTime;drive()
    assert(events[1].native_objective_clear_observed_at_ms==nil,'invalid native time is never invented')
end
clearAt=nil
for _,detail in ipairs({'unknown','none','revoked','private text',false,123,{}}) do
    reset('retired');retirementDetail=detail;drive()
    assert(events[1].native_retirement_reason==nil,'unknown or malformed details are not invented causes')
end
reset('admitted');now=1000;retirementDetail='native_ineligible';drive()
assert(events[1].native_retirement_reason==nil,'detail without native retirement phase is not evidence')
now=998
-- Fairness is independent of table iteration; one read per tick, no replay.
local function trace()
    return {lease_id=id,quest_id=44,expires_at_ms=999000,observed_at_ms=997500,stage='giver_unavailable',
        giver_guid=0,giver_entry=0,distance_milliyards=-1,counts={1,2,2,0,0,0,0,0},private_text='not copied'}
end
reset('retired');acquisition=trace();queued=false;drive()
assert(events[1].native_acquisition_trace.stage=='giver_unavailable')
assert(events[1].native_acquisition_trace.private_text==nil and E.active[1])
acquisition.stage='action_entered';acquisition.counts[2]=8;queued=true;drive()
assert(events[2].native_acquisition_trace.stage=='giver_unavailable' and events[2].native_acquisition_trace.counts[2]==2,
    'outbox retry cannot overwrite or alias native acquisition facts')
for _,fault in ipairs({'lease','quest','expiry','future','stage','counter','giver','acceptance','unobserved','held'}) do
    reset('retired');acquisition=trace()
    if fault=='lease'then acquisition.lease_id=activity end
    if fault=='quest'then acquisition.quest_id=45 end
    if fault=='expiry'then acquisition.expires_at_ms=999001 end
    if fault=='future'then acquisition.observed_at_ms=999000 end
    if fault=='stage'then acquisition.stage='invented' end
    if fault=='counter'then acquisition.counts[2]=65536 end
    if fault=='giver'then acquisition.giver_guid=7 end
    if fault=='acceptance'then acquisition.counts[8]=1 end
    if fault=='unobserved'then phase='unobserved';now=1000 end
    if fault=='held'then E.active[1].accept_quest=false end
    drive();assert(events[1].native_acquisition_trace==nil,'invalid acquisition trace must not be exposed')
    now=998
end
print('Exact acquisition diagnostic binding, bounded fields and durable retry PASS')
reset('admitted')
local p2=setmetatable({},{__index=p});function p2:GetGUIDLow()return 2 end
local p3=setmetatable({},{__index=p});function p3:GetGUIDLow()return 3 end
function GetPlayersInWorld()return {p,p2,p3}end
local visited={}
for _,actor in ipairs({p,p2,p3}) do
    function actor:ReadOwnedQuestExecution()reads=reads+1;visited[#visited+1]=self:GetGUIDLow();return 'admitted'end
    E.active[actor:GetGUIDLow()]={lease_id=id,activity_id=activity,activity_version=3,target_id=44,
        expires_at_ms=999000,soul_id=8,generation=7,accept_quest=true}
end
E.statusCursor=0
for _=1,3 do drive()end
assert(reads==3 and visited[1]==1 and visited[2]==2 and visited[3]==3 and #events==0)
E.active={};function GetPlayersInWorld()return {p}end
now=1000
print('Bounded early native retirement, fair reads, exact body and durable outbox PASS')

-- Revocation is a native operation on an exact lease, not another model choice
-- or a generic reset. A successful receipt never means quest completion.
local revokedCalls=0
function p:RevokeOwnedQuestExecution(command)
    revokedCalls=revokedCalls+1
    assert(command=='acquire '..id..' 44 0 1200000')
    return not throws
end
AI_MMO.chat_runtime.actor_kind=function()return 'playerbot'end
AI_MMO.is_playerbot_session=function()return true end
AI_MMO.chat_runtime.capture=function()return {generation=generation}end
AI_MMO.chat_runtime.resolve=function(ref)return ref.generation==generation and p or nil end
AI_MMO.soul_progress.enqueue_native_event=function(_,soul,kind,key,payload)
    assert(soul==8 and kind=='quest.execution.failed' and key=='quest:execution:'..id..':revoked')
    assert(payload.reason=='soul_plan_revoked' and payload.native_admission_status=='revoked')
    events[#events+1]=payload;return queued
end
local row={lease_id=id,activity_id=activity,activity_version=3,target_id=44,character_guid=1,
    soul_id=8,actor_generation=7,expires_at_ms=1200000,accept_quest=true}
reset('admitted');generation=8
assert(not E.apply_revocation(row) and revokedCalls==0,'stale body cannot be revoked')
generation=7;throws=true
assert(not E.apply_revocation(row) and E.active[1],'failed native stop is not a terminal outcome')
throws=false;queued=false
E.active[1].lease_id='33333333-3333-4333-8333-333333333333'
E.active[1].expires_at_ms=1200000
assert(E.apply_revocation(row) and E.active[1],'late revocation cannot clear a newer Lua owner')
local attempts=revokedCalls
assert(not E.apply_revocation(row) and revokedCalls==attempts,'native stop is not replayed')
drive();assert(E.revokedOutbox[id] and #events==1,'failed outbox keeps exact native receipt')
queued=true;drive();assert(not E.revokedOutbox[id] and #events==2 and revokedCalls==attempts)
assert(events[1].activity_id==activity and events[1].execution_lease_id==id)
drive();assert(#events==2,'revocation receipt is not a fabricated quest completion or retry')
print('Exact native quest revocation and terminal evidence retry PASS')
