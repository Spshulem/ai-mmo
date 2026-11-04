-- Read-only fixed100 native time export. No models, gameplay, budget or consent.
local fixedCohortSize=(function(raw)local n=raw:match('^%d+$') and tonumber(raw);return n and n>=1 and n<=100 and n or nil end)(os.getenv('AI_MMO_FIXED_COHORT_SIZE') or '100')
local T={pending={},ack={},failures=0,accepted=0,cursor=0,lookup_pending={},lookup_next={},lookups=0,
    ticks=0,bodies_found=0,unmapped=0,read_errors=0,empty_reads=0,native_rows=0,boot_mismatches=0,
    dependency_waits=0,tick_errors=0,last_http=0}
AI_MMO.native_time=T
local nextTick=0
local bodies,seen={},{}
for token in (os.getenv('AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS') or ''):gmatch('[^,]+') do
    local id=token:match('^%d+$') and tonumber(token)
    if not id or id<1 or id>4294967295 or seen[id] then return end
    bodies[#bodies+1]=id;seen[id]=true
end
if fixedCohortSize==nil or #bodies~=fixedCohortSize then return end
local function warmMapping(guid,now)
    if T.lookups>=2 or T.lookup_pending[guid] or now<(T.lookup_next[guid] or 0) or
        type(AI_MMO.find_playerbot_soul_async)~='function' then return end
    local job={deadline=now+10};T.lookup_pending[guid]=job;T.lookups=T.lookups+1
    local function finish(soul)
        if T.lookup_pending[guid]~=job then return end
        T.lookup_pending[guid]=nil;T.lookups=math.max(0,T.lookups-1)
        T.lookup_next[guid]=os.time()+(soul and 0 or 10)
        -- The shared authoritative resolver populates its own cache. Never
        -- infer a soul identity here or retain a Player across an async call.
    end
    job.finish=finish
    local ok,queued=pcall(AI_MMO.find_playerbot_soul_async,guid,finish)
    if not ok or not queued then finish(nil) end
end
function T.tick()
    local now=os.time()
    if now<nextTick then return end
    nextTick=now+1 -- timer and world-update lanes share one four-body budget
    T.ticks=T.ticks+1
    local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
    if not C or not N or not N.boot_id or not AI_MMO.sidecar_post_async then
        T.dependency_waits=T.dependency_waits+1;return
    end
    -- A stalled generic timer must not leave telemetry permanently in-flight.
    -- These watchdogs retire evidence requests only; they never replay gameplay.
    for _,job in pairs(T.pending)do if now>=job.deadline then job.finish(0,nil) end end
    for _,job in pairs(T.lookup_pending)do if now>=job.deadline then job.finish(nil) end end
    for _=1,4 do
        T.cursor=T.cursor%#bodies+1;local guid=bodies[T.cursor]
        local found,p=pcall(GetPlayerByGUID,guid)
        if not found then p=nil end
        if p and not T.pending[guid] then
            T.bodies_found=T.bodies_found+1
            local soul=AI_MMO.cached_playerbot_soul(p)
            if not soul then T.unmapped=T.unmapped+1;warmMapping(guid,now) end
            local ok,rows=false,nil
            if soul then ok,rows=pcall(function()return p:ReadSoulNativeTime()end) end
            if soul and (not ok or type(rows)~='table') then T.read_errors=T.read_errors+1 end
            if soul and ok and type(rows)=='table' then
                if #rows==0 then T.empty_reads=T.empty_reads+1 end
                for _,row in ipairs(rows) do
                    T.native_rows=T.native_rows+1
                    if row.boot_id~=N.boot_id then T.boot_mismatches=T.boot_mismatches+1 end
                    local key=tostring(row.boot_id)..':'..tostring(row.native_generation)
                    local ack=T.ack[guid]
                    if row.boot_id==N.boot_id and row.character_guid==guid and type(row.start_ms)=='number' and
                        (not ack or ack.key~=key or ack.start<row.start_ms) then
                        row.soul_id=soul;row.actor_generation=C.generation(p)
                        local job={deadline=now+8};T.pending[guid]=job;local finished=false
                        local function done(status,raw)
                            if finished or T.pending[guid]~=job then return end
                            finished=true;T.pending[guid]=nil
                            T.last_http=type(status)=='number' and status or 0
                            local parsed,result=pcall(AI_MMO.production_decode,raw)
                            if status==202 and parsed and type(result)=='table' and result.recorded==true then
                                T.ack[guid]={key=key,start=row.start_ms};T.accepted=T.accepted+1
                            else T.failures=T.failures+1 end
                        end
                        job.finish=done
                        local queued,sent=pcall(AI_MMO.sidecar_post_async,'/soul/life/native-time',row,nil,done)
                        if not queued or not sent then done(0,nil) end
                        CreateLuaEvent(function()done(0,nil)end,8000,1)
                        break -- one immutable receipt per actor; retries never replay activity
                    end
                end
            end
        end
    end
end
-- Aggregate diagnostics make a stopped pipeline distinguishable from an idle
-- soul. Never log a native payload, identity, chat, credentials or error text.
local nextReport=os.time()+60
local function drive()
    if not pcall(T.tick) then T.tick_errors=T.tick_errors+1 end
    local now=os.time()
    if now<nextReport then return end
    nextReport=now+60
    print(string.format('[ai-mmo] native_time ticks=%d bodies_found=%d unmapped=%d read_errors=%d empty_reads=%d native_rows=%d boot_mismatches=%d dependency_waits=%d tick_errors=%d accepted=%d failures=%d last_http=%d',
        T.ticks,T.bodies_found,T.unmapped,T.read_errors,T.empty_reads,T.native_rows,T.boot_mismatches,
        T.dependency_waits,T.tick_errors,T.accepted,T.failures,T.last_http))
end
if type(CreateLuaEvent)=='function' then CreateLuaEvent(drive,1000,0) end
-- The owning world-update hook remains available when the generic timer queue
-- is delayed by population startup. It grants no action authority and retains
-- the same rate, fixed100 scope, immutable receipts and bounded async lookups.
if type(RegisterServerEvent)=='function' then RegisterServerEvent(13,drive) end
