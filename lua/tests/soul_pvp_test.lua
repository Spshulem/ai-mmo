local p,timers={guid=9,ready=true,session=1},{}
local response,delayed,claimResponse,reconcileResponse='accept',nil,200,409
local idleResponse,idleDelayed=200,nil
local queued,claimed,reported=0,0,0
local activeProgress=nil
local claimDelayed,receiptDelayed,progressDelayed=nil,nil,nil
local now=100
os.time=function()return now end
os.getenv=function()return nil end
function CreateLuaEvent(fn)timers[#timers+1]=fn end
function p:GetGUIDLow()return self.guid end
function p:ReadSoulWarsongIdle()return not self.packetPending and not activeProgress and ('generation:'..self.session) or nil end
function p:ReadSoulWarsongOpportunity()return self.ready and self:ReadSoulWarsongIdle() or nil end
function p:QueueSoulWarsong(_,snapshot)
    assert(snapshot=='generation:'..self.session);queued=queued+1;return true
end
function p:ReadSoulWarsongProgress()return activeProgress end
AI_MMO={native_sessions={ready=true,boot_id='11111111-1111-4111-8111-111111111111'},chat_runtime={MAX_PLAYERS=3200,SCAN_WINDOW=1200,
    capture=function()return {guid=p.guid,session=p.session}end,
    resolve=function(ref)return ref.session==p.session and p or nil end},
    json_get_string=function(body,key)return type(body)=='table' and body[key] end}
AI_MMO.sidecar_post_async=function(path,body,_,callback)
    if path:match('/pvp%-idle$') then
        assert(body.source=='native_warsong_idle' and body.boot_id==AI_MMO.native_sessions.boot_id)
        if idleDelayed then idleDelayed.callback=callback;return end
        callback(idleResponse,{reconciled=1,completion_certified=false})
    elseif path:match('/decide$') then
        assert(body.channel=='activity' and body.player_guid==body.character_guid)
        assert(body.options[1].action=='queue_warsong')
        assert(body.options[1].description:match('level 10%-19 bracket'), 'consent must describe the approved native bracket')
        assert(not body.options[1].description:match('50%-59'), 'old bracket cannot be silently substituted')
        if delayed then delayed.callback=callback;return end
        callback(response=='error' and 503 or 200,{choice=response,action=response=='accept' and 'queue_warsong' or nil})
    elseif path:match('/claim$') then
        claimed=claimed+1
        if claimDelayed then claimDelayed.callback=callback;return end
        callback(claimResponse,{action='queue_warsong'})
    elseif path:match('/receipt$') then
        reported=reported+1
        if receiptDelayed then receiptDelayed.callback=callback;return end
        callback(200,{recorded=true})
    else
        assert(path:match('/pvp%-progress$'))
        assert(body.instance_id==17)
        if progressDelayed then progressDelayed.callback=callback;return end
        if body.source=='native_pvpstats' then callback(reconcileResponse,{recorded=reconcileResponse==200})
        else assert(body.source=='native_bg_snapshot');callback(200,{recorded=true}) end
    end
end
local function fresh()
    assert(loadfile('lua/scripts/07_soul_pvp.lua'))()
    p.ready=true;p.packetPending=false;response='accept';delayed=nil;claimResponse=200;reconcileResponse=409;activeProgress=nil;now=100
    idleResponse=200;idleDelayed=nil;claimDelayed=nil;receiptDelayed=nil;progressDelayed=nil;AI_MMO.native_sessions.ready=true
    return AI_MMO.soul_pvp
end
for _,choice in ipairs({'decline','clarify','continue','error'}) do
    local P=fresh();response=choice;assert(P.request(p,100))
    assert(queued==0 and claimed==0 and P.pending==0)
    assert(not P.request(p,101),'refusal/error backoff')
end
local P=fresh();p.ready=false;assert(P.request(p,100));assert(queued==0 and claimed==0 and P.pending==0)
P=fresh();delayed={};P.request(p,100)
local callback=delayed.callback;p.ready=false;callback(200,{choice='accept',action='queue_warsong'})
assert(queued==0 and claimed==0,'changed native eligibility cannot queue')
P=fresh();delayed={};P.request(p,100);callback=delayed.callback;p.session=2
callback(200,{choice='accept',action='queue_warsong'});assert(queued==0 and claimed==0)
P=fresh();claimResponse=409;P.request(p,100);assert(queued==0)
P=fresh();delayed={};P.request(p,100);callback=delayed.callback
callback(200,{choice='accept',action='queue_warsong'})
callback(200,{choice='accept',action='queue_warsong'})
assert(queued==1 and reported==1 and P.pending==0,'duplicate response cannot repeat queue')
assert(P.active[9]);idleResponse=409;now=2000;assert(P.request(p,2000))
assert(P.active[9] and queued==1,'rejected idle proof cannot repeat queue')
P.observe(9,P.active[9]);assert(P.active[9],'no match evidence is not a completion')
activeProgress={phase='entered',instance_id=17};P.observe(9,P.active[9]);assert(P.active[9].entered)
activeProgress=nil;P.observe(9,P.active[9]);assert(P.active[9],'missing durable match receipt stays unresolved')
now=2031;reconcileResponse=200;P.observe(9,P.active[9]);assert(not P.active[9])
delayed=nil;idleResponse=200;now=4000;assert(P.request(p,4000));assert(queued==2,'new completed cycle needs a fresh model choice')
P=fresh();delayed={};P.request(p,100);callback=delayed.callback
timers[#timers]();callback(200,{choice='accept',action='queue_warsong'})
assert(queued==2 and P.pending==0,'timeout fences late acceptance')
P=fresh();p.packetPending=true;assert(not P.request(p,100));assert(queued==2,'pending native packets cannot be reconciled')
P=fresh();AI_MMO.native_sessions.ready=false;assert(not P.request(p,100))
P=fresh();idleDelayed={};P.request(p,100);callback=idleDelayed.callback
p.session=p.session+1;callback(200,{});assert(queued==2 and P.pending==0,'idle proof cannot cross native session change')
P=fresh();idleDelayed={};P.request(p,100);callback=idleDelayed.callback
timers[#timers]();callback(200,{});assert(queued==2 and P.pending==0,'late idle callback cannot dispatch')
P=fresh();P.active[9]={id='old-attempt',actor={guid=9,session=p.session},snapshot='old',outcome='unknown'}
response='decline';assert(P.request(p,100));assert(not P.active[9] and queued==2,'idle reconciliation retires uncertainty but does not grant consent')
P=fresh();idleDelayed={};P.request(p,100);callback=idleDelayed.callback
callback(200,{});callback(200,{});assert(queued==3,'duplicate idle response cannot duplicate consent or dispatch')
print('Soul PvP choice, refusal, stale/session, timeout, duplicate and observed cycle regressions PASS')

-- Eluna may accept timers without running them under population load. Drive
-- only world updates here; neither poll nor timeout timer is ever invoked.
local worldUpdate,worldReads=nil,0
local p2=setmetatable({guid=10,session=1},{__index=p})
function p:GetTeam()return 0 end
function RegisterServerEvent(event,fn)assert(event==13);worldUpdate=fn end
function GetPlayersInWorld()worldReads=worldReads+1;return {p,p2} end
os.getenv=function(key)if key=='AI_MMO_SOUL_PVP_ALLIANCE_GUIDS' then return '9,10' end end
AI_MMO.is_playerbot_session=function()return true end
AI_MMO.chat_runtime.capture=function(player)return {guid=player.guid,session=player.session} end
AI_MMO.chat_runtime.resolve=function(ref)
    local player=ref.guid==9 and p or ref.guid==10 and p2
    return player and ref.session==player.session and player or nil
end
P=fresh();idleDelayed={};local beforeQueue=queued;local pollTimer=timers[#timers]
worldUpdate();assert(worldReads==1 and P.pending==2,'world updates scan a capped cohort without timer delivery')
local oldIdle=idleDelayed.callback
worldUpdate();now=114;worldUpdate();pollTimer()
assert(worldReads==1,'world updates share the timer cadence, not one scan per frame')
now=160;worldUpdate()
assert(worldReads==2 and P.pending==2 and P.jobs[9].deadline==220,'both lost jobs expire and slots become available')
oldIdle(200,{})
assert(queued==beforeQueue and P.pending==2,'expired callback cannot disturb replacement jobs')
idleDelayed=nil;response='decline';now=220;worldUpdate()
assert(P.pending==0 and queued==beforeQueue,'recovered slots require fresh independent model choices')
local reads=worldReads;pollTimer()
worldUpdate();assert(worldReads==reads,'same-cadence update does not scan again')

-- Deadline checks are enforced even if no timeout driver ran before a late
-- acceptance or claim. No native packet may be issued from an expired job.
P=fresh();delayed={};P.request(p,now);callback=delayed.callback
now=160;callback(200,{choice='accept',action='queue_warsong'})
assert(P.pending==0 and queued==beforeQueue,'absolute deadline rejects late acceptance without timers')
P=fresh();claimDelayed={};P.request(p,now);callback=claimDelayed.callback
now=160;callback(200,{action='queue_warsong'})
assert(P.pending==0 and queued==beforeQueue,'absolute deadline rejects late claim without timers')

-- Lost evidence callbacks recover too. Replays can acknowledge evidence only;
-- tokens prevent old callbacks from clearing a newer report or its active job.
P=fresh();receiptDelayed={};P.request(p,now)
local job=P.active[9];local oldReceipt=receiptDelayed.callback
assert(job and job.receiptPending and job.reporting and queued==beforeQueue+1)
now=159;P.observe(9,job);assert(receiptDelayed.callback==oldReceipt)
now=160;P.observe(9,job);local newReceipt=receiptDelayed.callback
local token=job.reporting;oldReceipt(200,{})
assert(job.reporting==token and job.receiptPending,'old receipt cannot settle its replacement')
newReceipt(200,{});assert(not job.reporting and not job.receiptPending)
progressDelayed={};activeProgress={phase='entered',instance_id=17};P.observe(9,job)
local oldProgress=progressDelayed.callback
now=220;P.observe(9,job);local newProgress=progressDelayed.callback
token=job.reporting;oldProgress(200,{})
assert(job.reporting==token and not job.entered,'late entry evidence cannot mutate replacement report')
newProgress(200,{});assert(job.entered and job.instanceId==17)
activeProgress={phase='completed',instance_id=17};P.observe(9,job)
oldProgress=progressDelayed.callback;now=280;P.observe(9,job)
newProgress=progressDelayed.callback;oldProgress(200,{})
assert(P.active[9]==job,'late completion cannot retire an active evidence retry')
newProgress(200,{});assert(not P.active[9] and queued==beforeQueue+1,'evidence recovery never replays queue packets')
print('Soul PvP world-update recovery, absolute deadlines and evidence retry fencing PASS')

-- Native score evidence is separate from queue/entry and carries the original
-- body epoch and boot. No extra model call or native dispatch is introduced.
local previousPost=AI_MMO.sidecar_post_async
local witnessBody
AI_MMO.chat_runtime.generation=function(player)return player.session end
AI_MMO.sidecar_post_async=function(path,body,headers,cb)
    if path:match('/pvp%-progress$') then witnessBody=body end
    return previousPost(path,body,headers,cb)
end
P=fresh();P.request(p,now);job=P.active[9]
activeProgress={phase='entered',instance_id=17,native_score={format='native-warsong-score-v1',
    phase='entered',character_guid=9,instance_id=17,damage_done=10}}
P.observe(9,job)
assert(witnessBody.native_witness.boot_id==AI_MMO.native_sessions.boot_id)
assert(witnessBody.native_witness.actor_generation==p.session)
assert(activeProgress.native_score.boot_id==nil,'never mutate cached native evidence')
activeProgress={phase='completed',instance_id=17,native_score={format='native-warsong-score-v1',
    phase='completed',character_guid=9,instance_id=17,winner_pvp_team_id=1,damage_done=500}}
AI_MMO.native_sessions.boot_id='22222222-2222-4222-8222-222222222222'
P.observe(9,job);assert(witnessBody.native_witness==nil,'old boot cannot acquire a new witness binding')
print('Soul PvP native score provenance and no cached-evidence mutation PASS')
