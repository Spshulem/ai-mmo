local timers,valid,claimed,invites={},true,false,0
os.getenv=function()return nil end
function CreateLuaEvent(fn,ms,n)timers[#timers+1]={fn=fn,n=n}end
local a,b={},{}
local candidate={a=1,b=2,quest_id=10}
AI_MMO={quest_pairing={revalidate=function()return valid and candidate end},chat_runtime={resolve=function(id)return id==1 and a or b end,near=function()return true end}}
local group={GetMembersCount=function()return 2 end,IsLeader=function()return true end}
function a:GetGUID()return 1 end
function a:GetGUIDLow()return 1 end
function b:GetGUIDLow()return 2 end
function a:GetGroup()return self.group end
function b:GetGroup()return self.group end
function a:GetQuestStatus()return self.status or 3 end
function b:GetQuestStatus()return self.status or 3 end
function a:GetQuestRewardStatus()return self.rewarded or false end
function b:GetQuestRewardStatus()return self.rewarded or false end
function a:GroupInvite()invites=invites+1;return true end
assert(loadfile('lua/scripts/03_quest_pair_trial.lua'))()
local T=AI_MMO.quest_pair_trial
local function claim()if claimed then return false end;claimed=true;return true end
valid=false;assert(not T.invite(candidate,claim) and not claimed and invites==0)
valid=true;assert(T.invite(candidate,claim) and invites==1)
assert(not T.invite(candidate,claim) and invites==1)
a.group=group;b.group=group
for i=1,6 do timers[1].fn() end
assert(timers[1].n==180,'continue observing after admission; admission is not task completion')
local outcomes={}
local originalPrint=print
print=function(line)outcomes[#outcomes+1]=line end
a.status=1;timers[1].fn()
assert(#outcomes==0,'one member completing does not prove shared completion')
a.status=0;a.rewarded=true -- first member already turned in before the other finishes
b.status=1;timers[1].fn()
assert(outcomes[1]:find('shared_quest_complete_observed'))
timers[1].fn();assert(#outcomes==1,'completion must be emitted once')
print=originalPrint
-- Simulated process restart: persisted claim prohibits another invitation.
assert(loadfile('lua/scripts/03_quest_pair_trial.lua'))()
assert(not AI_MMO.quest_pair_trial.invite(candidate,claim) and invites==1)
-- Rejected/indeterminate dispatch is not retried.
assert(loadfile('lua/scripts/03_quest_pair_trial.lua'))()
function a:GroupInvite()invites=invites+1;error('native dispatch uncertain')end
assert(not AI_MMO.quest_pair_trial.invite(candidate,function()return true end))
assert(not AI_MMO.quest_pair_trial.invite(candidate,function()return true end) and invites==2)
-- Operator IDs must not become shell/path input. Existing marker failures never
-- fall through to an invite; a new process alone never grants another attempt.
local open,execute=io.open,os.execute
local executed={}
os.execute=function(command)executed[#executed+1]=command;return false end
for _,id in ipairs({'../escape','bad;command','x'..string.rep('a',64)}) do
    io.open=function()return {read=function()return id end,close=function()end}end
    assert(loadfile('lua/scripts/03_quest_pair_trial.lua'))()
    assert(not AI_MMO.quest_pair_trial.invite(candidate))
end
assert(#executed==0 and invites==2)
io.open=function()return {read=function()return 'quest-20260906-two\n' end,close=function()end}end
assert(loadfile('lua/scripts/03_quest_pair_trial.lua'))()
assert(not AI_MMO.quest_pair_trial.invite(candidate))
assert(#executed==1 and executed[1]:find('ai%-mmo%-quest%-pair%-quest%-20260906%-two%.once'))
io.open,os.execute=open,execute
-- Receipt creation failure consumes the claim but must prohibit dispatch.
assert(loadfile('lua/scripts/03_quest_pair_trial.lua'))()
T=AI_MMO.quest_pair_trial
local before=invites
io.open=function()return nil end
os.execute=function()return true end
assert(not T.invite(candidate) and invites==before)
assert(not T.invite(candidate) and invites==before)
-- A native rejection is persisted after the prepared event; no retry occurs.
assert(loadfile('lua/scripts/03_quest_pair_trial.lua'))()
T=AI_MMO.quest_pair_trial
local receipts={}
io.open=function(path,mode)
    if mode=='r' then return nil end
    assert(path:find('/ai%-mmo%-quest%-pair%-trial.once/outcomes.jsonl$'))
    return {write=function(_,line)receipts[#receipts+1]=line;return true end,close=function()return true end}
end
assert(not T.invite(candidate) and invites==before+1)
assert(#receipts==2 and receipts[1]:find('"outcome":"prepared"')
    and receipts[1]:find('"quest":10') and receipts[2]:find('native_rejected_or_indeterminate'))
assert(not T.invite(candidate) and #receipts==2)
io.open,os.execute=open,execute
print('quest pairing one-shot trial tests: PASS')
