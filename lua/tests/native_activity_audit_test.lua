local timer,logs
AI_MMO={chat_runtime={SCAN_WINDOW=1200,MAX_PLAYERS=3200,
    actor_kind=function(p)return p.kind or 'playerbot' end},
    cached_playerbot_soul=function(p)return p.soul end}
function CreateLuaEvent(fn,ms,repeats)assert(ms==60000 and repeats==0);timer=fn end
local function bot(soul,fields)
    local p=fields or {};p.soul=soul
    function p:IsInWorld()return true end
    function p:IsAlive()return not self.dead end
    function p:IsMoving()return self.moving end
    function p:IsInCombat()return self.combat end
    function p:GetGroup()return self.group end
    function p:IsUsingLfg()return self.lfg end
    function p:InBattlegroundQueue()return self.queue end
    function p:GetMapId()return self.map or 0 end
    function p:GetBattlegroundId()return self.bg or 0 end
    function p:GetBattlegroundTypeId()return self.bgtype or 0 end
    function p:GetTeam()return self.team or 0 end
    function p:GetLevel()return self.level or 55 end
    return p
end
assert(loadfile('lua/scripts/06_native_activity_audit.lua'))()
local A=AI_MMO.native_activity_audit
local c=A.sample({bot(1,{queue=true,moving=true}),
    bot(2,{map=489,bg=4,bgtype=2,combat=true,group={}}),
    bot(3,{map=489,bg=4,bgtype=2,team=1}),bot(nil),{kind='human'},{kind='unknown'}})
assert(c.souls==3 and c.queued==1 and c.in_pvp==2 and c.ws_instances==1)
assert(c.ws_alliance==1 and c.ws_horde==1 and c.grouped==1)
assert(c.humans==1 and c.unknown==1 and c.bots_uncached==1)
assert(c.bracket_alliance==2 and c.bracket_horde==1)
c=A.sample({bot(1,{bg=4,bgtype=2}),bot(2,{map=489}),bot(3,{map=559,bg=5,bgtype=6})})
assert(c.in_pvp==1 and c.ws_instances==0,'queued/assigned identifiers alone do not prove map entry')
local broken=bot(4);broken.GetMapId=function()error('stale')end
c=A.sample({broken});assert(c.read_errors==1 and c.souls==1)
local many={};for i=1,1201 do many[i]=bot(i)end
c=A.sample(many);assert(c.sampled==1200 and c.truncated==1)
-- A stable 3,000-player roster is covered incrementally, never synchronously.
local seen={}
local roster={}
for i=1,3000 do roster[i]=bot(i) end
local originalKind=AI_MMO.chat_runtime.actor_kind
AI_MMO.chat_runtime.actor_kind=function(p)
    seen[p.soul]=true
    return originalKind(p)
end
A.cursor=0
for _=1,3 do
    c=A.sample(roster)
    assert(c.sampled==1200 and c.truncated==1)
end
local unique=0;for _ in pairs(seen) do unique=unique+1 end
assert(unique==3000,'rotation must not repeatedly inspect only the first window')
c=A.sample({roster[1]})
assert(c.sampled==1,'population shrink must normalize the cursor')
c=A.sample({})
assert(c.sampled==0,'empty roster must avoid modulo by zero')
AI_MMO.chat_runtime.actor_kind=originalKind
local originalPrint=print
print=function(line)logs=line end
function GetPlayersInWorld()return {}end
timer();assert(logs:find('native_activity_sample') and logs:find('sampled=0'))
function GetPlayersInWorld()error('private native error')end
timer();assert(logs=='[ai-mmo] native_activity_sample sample_failed=1','never print private exceptions')
print=originalPrint
print('native activity audit bounds and PvP evidence tests: PASS')
