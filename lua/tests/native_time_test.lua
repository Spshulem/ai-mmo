local actualEnv,actualTime=os.getenv,os.time
local now=1000;os.time=function()return now end
local bodies={};for i=1,100 do bodies[#bodies+1]=tostring(i) end
os.getenv=function(key)if key=='AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS' then return table.concat(bodies,',') end return actualEnv(key) end
local sends,gameplay,timers=0,0,{}
CreateLuaEvent=function(f)timers[#timers+1]=f end
local row={boot_id='boot',native_generation=3,character_guid=1,start_ms=120000}
local p={ReadSoulNativeTime=function()return {row}end}
GetPlayerByGUID=function(guid)if guid==1 then return p end end
AI_MMO={chat_runtime={generation=function()return 4 end},native_sessions={boot_id='boot'},
    cached_playerbot_soul=function()return 9 end,production_decode=function(raw)return raw end}
local callback
AI_MMO.sidecar_post_async=function(path,data,_,done)
    assert(path=='/soul/life/native-time' and data.soul_id==9 and data.actor_generation==4)
    sends=sends+1;callback=done;return true
end
dofile('lua/scripts/13_native_time.lua')
local function tick()now=now+1;AI_MMO.native_time.tick()end
tick();assert(sends==1)
AI_MMO.native_time.tick();assert(sends==1) -- same-second fanout is bounded
callback(202,{recorded=true});callback(202,{recorded=true});assert(AI_MMO.native_time.accepted==1)
for _=1,25 do tick() end;assert(sends==1) -- immutable retry ACK
row={boot_id='boot',native_generation=3,character_guid=1,start_ms=180000}
for _=1,25 do tick() end;assert(sends==2)
callback(500,{});assert(AI_MMO.native_time.failures==1)
for _=1,25 do tick() end;assert(sends==3) -- only receipt retries
assert(gameplay==0);print('native time export bounds, replay and error cases passed')

-- Full-cohort export must not depend on incidental chat/life cache warming or
-- the generic timer queue. Do not fire any timer callbacks in this scenario.
local world,cache,lookupCallbacks,posts={}, {},{},{}
local lookups,maxLookups=0,0
RegisterServerEvent=function(event,f)assert(event==13);world[#world+1]=f end
CreateLuaEvent=function()return 1 end
GetPlayerByGUID=function(guid)
    assert(guid>=1 and guid<=100)
    return {GetGUIDLow=function()return guid end,ReadSoulNativeTime=function()
        return {{boot_id='boot',native_generation=3,character_guid=guid,start_ms=120000}}
    end}
end
AI_MMO={chat_runtime={generation=function()return 4 end},native_sessions={boot_id='boot'},
    cached_playerbot_soul=function(p)return cache[p:GetGUIDLow()]end}
dofile('lua/scripts/25_production_json.lua')
AI_MMO.find_playerbot_soul_async=function(guid,done)
    lookups=lookups+1;maxLookups=math.max(maxLookups,lookups)
    lookupCallbacks[#lookupCallbacks+1]=function()
        cache[guid]=guid;lookups=lookups-1;done(guid,nil)
    end
    return true
end
local stalled,late,acceptedSouls=0,nil,{}
AI_MMO.sidecar_post_async=function(path,data,_,done)
    assert(path=='/soul/life/native-time')
    assert(data.character_guid==data.soul_id and data.actor_generation==4)
    posts[#posts+1]=data.character_guid
    if data.character_guid==1 and stalled==0 then stalled=1;late=done;return true end
    acceptedSouls[data.soul_id]=true;done(202,'{"recorded":true}');return true
end
dofile('lua/scripts/13_native_time.lua')
assert(#world==1,'native time needs the bounded world-update recovery lane')
local duplicateBounded=true
for _=1,150 do
    now=now+1;world[1]()
    local calls=#posts;world[1]();duplicateBounded=duplicateBounded and #posts==calls
    local pending=lookupCallbacks;lookupCallbacks={}
    for _,f in ipairs(pending)do f()end
end
local total=0;for _ in pairs(acceptedSouls)do total=total+1 end
assert(total==100,'cold mappings and starved timers must still export all100')
assert(maxLookups<=2 and duplicateBounded,'world and timer lanes share bounds')
assert(AI_MMO.native_time.failures==1,'tick watchdog retires lost receipt response')
local accepted=AI_MMO.native_time.accepted
late(202,'{"recorded":true}')
assert(AI_MMO.native_time.accepted==accepted,'late response cannot acknowledge a replaced attempt')
assert(gameplay==0)
print('native time full100 cold-cache, starved-timer, bounded lookup and lost-response recovery passed')

-- Failed native reads and dependency/boot waits must be observable without
-- logging payloads or changing admission, retries, or gameplay.
local actualPrint,logs=print,{}
print=function(message)logs[#logs+1]=message end
world={};local mode='empty'
GetPlayerByGUID=function(guid)
    return {GetGUIDLow=function()return guid end,ReadSoulNativeTime=function()
        if mode=='error' then error('private payload must never be logged') end
        if mode=='empty' then return {} end
        return {{boot_id='wrong-private-boot',native_generation=3,character_guid=guid,start_ms=120000}}
    end}
end
AI_MMO={chat_runtime={generation=function()return 4 end},native_sessions={boot_id='boot'},
    cached_playerbot_soul=function()return 9 end,
    sidecar_post_async=function()error('no invalid receipt may be posted')end}
dofile('lua/scripts/13_native_time.lua')
local observer=AI_MMO.native_time
local function drive()now=now+1;world[1]()end
drive();assert(observer.empty_reads==4 and observer.native_rows==0)
mode='error';drive();assert(observer.read_errors==4)
mode='mismatch';drive();assert(observer.boot_mismatches==4 and observer.native_rows==4)
AI_MMO.native_sessions=nil;drive();assert(observer.dependency_waits==1)
AI_MMO.native_sessions={boot_id='boot'}
AI_MMO.cached_playerbot_soul=function()error('private mapping failure')end
drive();assert(observer.tick_errors==1)
now=now+60;world[1]();world[1]();assert(#logs==1,'one aggregate per minute across both callback lanes')
assert(logs[1]:find('empty_reads=4',1,true) and logs[1]:find('read_errors=4',1,true))
assert(logs[1]:find('boot_mismatches=4',1,true) and logs[1]:find('dependency_waits=1',1,true))
assert(not logs[1]:find('private',1,true) and not logs[1]:find('character_guid',1,true))
assert(observer.accepted==0 and observer.failures==0 and gameplay==0)
print=actualPrint
print('native time aggregate diagnostics preserve privacy, callback bounds and no gameplay authority')
os.getenv,os.time=actualEnv,actualTime
