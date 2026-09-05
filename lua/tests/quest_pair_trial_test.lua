local timers,valid,claimed,invites={},true,false,0
os.getenv=function()return nil end
function CreateLuaEvent(fn,ms,n)timers[#timers+1]={fn=fn,n=n}end
local a,b={},{}
local candidate={a=1,b=2}
AI_MMO={quest_pairing={revalidate=function()return valid and candidate end},chat_runtime={resolve=function(id)return id==1 and a or b end}}
local group={GetMembersCount=function()return 2 end,IsLeader=function()return true end}
function a:GetGUID()return 1 end
function a:GetGroup()return self.group end
function b:GetGroup()return self.group end
function a:GroupInvite()invites=invites+1;return true end
assert(loadfile('lua/scripts/03_quest_pair_trial.lua'))()
local T=AI_MMO.quest_pair_trial
local function claim()if claimed then return false end;claimed=true;return true end
valid=false;assert(not T.invite(candidate,claim) and not claimed and invites==0)
valid=true;assert(T.invite(candidate,claim) and invites==1)
assert(not T.invite(candidate,claim) and invites==1)
a.group=group;b.group=group
for i=1,6 do timers[1].fn() end
-- Simulated process restart: persisted claim prohibits another invitation.
assert(loadfile('lua/scripts/03_quest_pair_trial.lua'))()
assert(not AI_MMO.quest_pair_trial.invite(candidate,claim) and invites==1)
-- Rejected/indeterminate dispatch is not retried.
assert(loadfile('lua/scripts/03_quest_pair_trial.lua'))()
function a:GroupInvite()invites=invites+1;error('native dispatch uncertain')end
assert(not AI_MMO.quest_pair_trial.invite(candidate,function()return true end))
assert(not AI_MMO.quest_pair_trial.invite(candidate,function()return true end) and invites==2)
print('quest pairing one-shot trial tests: PASS')
