local hooks={}
function RegisterPlayerEvent(id,fn)hooks[id]=fn end
AI_MMO={is_playerbot_session=function(p)return not p.human end,cached_playerbot_soul=function()return 1 end,
    chat_runtime={MAX_PLAYERS=3000,attending=function(p)return p.attention end}}
local function bot(id)
    local p={level=10,xp=0,moving=true}
    function p:GetGUIDLow()return id end
    function p:GetLevel()return self.level end
    function p:GetXP()return self.xp end
    function p:IsAlive()return not self.dead end
    function p:IsInCombat()return self.combat end
    function p:GetGroup()return self.group end
    function p:InBattlegroundQueue()return self.queue end
    function p:GetMap()return {IsDungeon=function()return p.instance end}end
    return p
end
assert(loadfile('lua/scripts/07_soul_progress.lua'))()
local R=AI_MMO.soul_progress
local p=bot(1)
assert(R.describe(p):find('no confirmed measurable goal'))
R.acknowledge(p,'level_up',0)
assert(R.describe(p):find('level 11') and R.describe(p):find('0 XP'))
assert(not R.sample(p,899));assert(R.sample(p,901),'circling must not defeat progress timeout')
assert(R.tasks[1].state=='replan_pending' and not R.sample(p,1000),'do not duplicate pending replans')
R.failed(p);assert(R.describe(p):find('replan failed'))
assert(not R.sample(p,2000),'backoff survives failure')
assert(R.describe(p):find('replan failed'),'failed status survives a later sample')
p.xp=50;R.sample(p,2001);assert(R.describe(p):find('50 XP') and R.tasks[1].state=='active')
hooks[54](54,p,99);hooks[54](54,p,99);R.sample(p,2002)
assert(R.rewards[1]==1 and R.describe(p):find('1 quest completions'),'deduplicate native completion callback')
p.level=11;p.xp=0;R.sample(p,2003);assert(R.tasks[1].target==12)
for _,flag in ipairs({'combat','dead','group','queue','instance','attention'})do
    local b=bot(2);b[flag]=true;R.acknowledge(b,'level_up',0)
    assert(not R.sample(b,4000),'never replan over protected native activity: '..flag)
end
local maxed=bot(3);maxed.level=80;R.acknowledge(maxed,'explore',0)
assert(not R.sample(maxed,10000) and R.describe(maxed):find('no confirmed measurable goal'))
R.window=10000;R.replans=0;R.nextReplan=0
for i=10,15 do local b=bot(i);R.acknowledge(b,'level_up',0);assert(R.sample(b,10000+i*61))end
local b=bot(16);R.acknowledge(b,'level_up',0);assert(not R.sample(b,11000),'six/hour global replan cap')
local pending=bot(15);R.sample(pending,11100)
assert(R.tasks[15].state=='replan_failed','lost callback must time out, not hang forever')
hooks[4](4,p);assert(not R.tasks[1] and not R.rewards[1])
print('soul progress: circling, truthful goals, completion, failure/backoff, protections and budget bounds PASS')

-- Scale capacity without letting a fast timer bypass an older eligible actor.
assert(loadfile('lua/scripts/07_soul_progress.lua'))()
R=AI_MMO.soul_progress
local population={}
local savedPrint=print;print=function()end
for id=1,1000 do population[id]=bot(id);R.acknowledge(population[id],'level_up',0) end
print=savedPrint
assert(R.metrics(901).hourly_limit==120)
assert(R.sample(population[1],901))
assert(not R.sample(population[2],902))
assert(not R.sample(population[3],932),'newer timer cannot overtake queued bot')
assert(R.sample(population[2],932))
assert(not R.sample(population[3],963),'two inflight requests cap')
R.failed(population[1]);assert(R.sample(population[3],964))
assert(not R.sample(population[4],965));population[4].combat=true
assert(not R.sample(population[4],966) and not R.waiting[4],'protected actor releases queue position')
R.failed(population[2]);assert(R.sample(population[5],995))
assert(not R.sample(population[6],996));hooks[4](4,population[6])
R.failed(population[3]);assert(R.sample(population[7],1026),'logout cannot block queue')
assert(not R.sample(population[8],1027))
population[8].xp=1;R.sample(population[8],1028)
assert(not R.waiting[8],'actual progress removes obsolete work')
assert(not R.sample(population[9],1029))
assert(R.sample(population[10],1210),'stale head expires and timed-out work releases concurrency')
R.replans=120
assert(not R.sample(population[11],1250),'bounded hourly admission even at 1000')
assert(R.metrics(1250).queued==1 and R.metrics(1250).oldest_wait_seconds==0)
-- Replacement plans invalidate the old queue task identity.
R.acknowledge(population[11],'level_up',1251)
assert(not R.waiting[11])
assert(not R.sample(population[12],1252));R.acknowledge(population[12],'explore',1253)
assert(not R.waiting[12])
print('fair recovery: population scaling, FIFO, concurrency, expiry, progress and protections PASS')
