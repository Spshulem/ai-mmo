local p,timers={guid=9,ready=true,session=1},{}
local response,delayed,claimResponse,reconcileResponse='accept',nil,200,409
local queued,claimed,reported=0,0,0
local activeProgress=nil
local now=100
os.time=function()return now end
os.getenv=function()return nil end
function CreateLuaEvent(fn)timers[#timers+1]=fn end
function p:GetGUIDLow()return self.guid end
function p:ReadSoulWarsongOpportunity()return self.ready and ('generation:'..self.session) or nil end
function p:QueueSoulWarsong(_,snapshot)
    assert(snapshot=='generation:'..self.session);queued=queued+1;return true
end
function p:ReadSoulWarsongProgress()return activeProgress end
AI_MMO={chat_runtime={MAX_PLAYERS=3200,SCAN_WINDOW=1200,
    capture=function()return {guid=p.guid,session=p.session}end,
    resolve=function(ref)return ref.session==p.session and p or nil end},
    json_get_string=function(body,key)return type(body)=='table' and body[key] end}
AI_MMO.sidecar_post_async=function(path,body,_,callback)
    if path:match('/decide$') then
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
    p.ready=true;response='accept';delayed=nil;claimResponse=200;reconcileResponse=409;activeProgress=nil;now=100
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
assert(P.active[9]);assert(not P.request(p,2000),'unresolved queue stays active even after cooldown')
P.observe(9,P.active[9]);assert(P.active[9],'no match evidence is not a completion')
activeProgress={phase='entered',instance_id=17};P.observe(9,P.active[9]);assert(P.active[9].entered)
activeProgress=nil;P.observe(9,P.active[9]);assert(P.active[9],'missing durable match receipt stays unresolved')
now=131;reconcileResponse=200;P.observe(9,P.active[9]);assert(not P.active[9])
delayed=nil;assert(P.request(p,2000));assert(queued==2,'new completed cycle needs a fresh model choice')
P=fresh();delayed={};P.request(p,100);callback=delayed.callback
timers[#timers]();callback(200,{choice='accept',action='queue_warsong'})
assert(queued==2 and P.pending==0,'timeout fences late acceptance')
print('Soul PvP choice, refusal, stale/session, timeout, duplicate and observed cycle regressions PASS')
