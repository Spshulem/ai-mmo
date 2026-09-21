local p,timers={guid=9,ready=true,session=1},{}
local response,delayed,claimResponse,reconcileResponse='accept',nil,200,409
local idleResponse,idleDelayed=200,nil
local queued,claimed,reported=0,0,0
local activeProgress=nil
local now=100
os.time=function()return now end
os.getenv=function()return nil end
function CreateLuaEvent(fn)timers[#timers+1]=fn end
function p:GetGUIDLow()return self.guid end
function p:ReadSoulWarsongOpportunity()return self.ready and not self.packetPending and not activeProgress and ('generation:'..self.session) or nil end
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
        if delayed then delayed.callback=callback;return end
        callback(response=='error' and 503 or 200,{choice=response,action=response=='accept' and 'queue_warsong' or nil})
    elseif path:match('/claim$') then
        claimed=claimed+1;callback(claimResponse,{action='queue_warsong'})
    elseif path:match('/receipt$') then
        reported=reported+1;callback(200,{recorded=true})
    else
        assert(path:match('/pvp%-progress$'))
        assert(body.instance_id==17)
        if body.source=='native_pvpstats' then callback(reconcileResponse,{recorded=reconcileResponse==200})
        else assert(body.source=='native_bg_snapshot');callback(200,{recorded=true}) end
    end
end
local function fresh()
    assert(loadfile('lua/scripts/07_soul_pvp.lua'))()
    p.ready=true;p.packetPending=false;response='accept';delayed=nil;claimResponse=200;reconcileResponse=409;activeProgress=nil;now=100
    idleResponse=200;idleDelayed=nil;AI_MMO.native_sessions.ready=true
    return AI_MMO.soul_pvp
end
for _,choice in ipairs({'decline','clarify','continue','error'}) do
    local P=fresh();response=choice;assert(P.request(p,100))
    assert(queued==0 and claimed==0 and P.pending==0)
    assert(not P.request(p,101),'refusal/error backoff')
end
local P=fresh();p.ready=false;assert(not P.request(p,100));assert(queued==0)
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
