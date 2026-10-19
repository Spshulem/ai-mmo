local now=1000
os.time=function()return now end
local original=os.getenv
os.getenv=function(k)if k=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED'then return '1'end;return original(k)end
function CreateLuaEvent()return 1 end
function RegisterServerEvent()end
function RegisterPlayerEvent()end
local id='11111111-1111-4111-8111-111111111111'
local boot='22222222-2222-4222-8222-222222222222'
AI_MMO={chat_runtime={generation=function()return 7 end},native_sessions={boot_id=boot}}
dofile('lua/scripts/13_continuous_quest_execution.lua')
local E=AI_MMO.continuous_quest_execution
local phase,completed,rewarded='admitted',999500,true
local p={GetGUIDLow=function()return 101 end,Whisper=function()end,
    GetQuestRewardStatus=function()return rewarded end,
    ReadOwnedQuestExecution=function(_,command)
        assert(command=='activity '..id..' 44 0 1010000');return phase,'none',0,nil,completed
    end}
local function run(change)
    now=1000;phase='admitted';completed=999500;rewarded=true
    E.active[101]={lease_id=id,activity_id=boot,activity_version=1,target_id=44,generation=7,
        expires_at_ms=1010000,accept_quest=false,soul_id=42}
    if change then change()end
    local payload={level=12,xp=500}
    assert(E.decorate_completion(p,44,payload))
    assert(E.active[101]==nil,'witness never extends the original lease')
    return payload
end
local w=run().native_quest_witness
assert(w.character_guid==101 and w.actor_generation==7 and w.boot_id==boot and w.lease_id==id)
assert(w.objective_complete_at_ms==999500 and w.reward_observed_at_ms==1000000 and w.rewarded)
assert(w.level==12 and w.xp==500)
for _,change in ipairs({function()phase='unobserved'end,function()phase='revoked'end,function()phase='retired'end,
    function()completed=0 end,function()completed=1001000 end,function()completed='999500'end,
    function()rewarded=false end,function()now=1010 end,function()now=1009.5 end})do
    assert(run(change).native_quest_witness==nil,'unbound/missing/expired reward must stay uncertified')
end
assert(run(function()phase='retired'end).native_quest_witness==nil,'historical completion is not current reward authority')
print('Quest reward witness exact body, original lease, native completion and boundary checks PASS')
