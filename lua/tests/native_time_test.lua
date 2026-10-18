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
os.getenv,os.time=actualEnv,actualTime
