-- Private native session observations. No model calls or game mutations.
local N={enabled=false,ready=false,pending={},known={},epochs={},sequence=0,waiting={},order=0,acknowledged={}}
AI_MMO.native_sessions=N
if os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1' then return end
local cohort,count={},0
for token in (os.getenv('LIVING_WORLD_COHORT') or ''):gmatch('[^,]+') do
    local id=tonumber(token)
    if not id or id<=0 or id%1~=0 then return end
    if not cohort[id] then cohort[id]=true;count=count+1 end
end
if count<1 or count>50 then return end
local boot,startedOverride
local overrideFile=io.open('/azerothcore/env/dist/logs/ai-mmo-boot-override.txt','r')
if overrideFile then
    local raw=overrideFile:read('*l');overrideFile:close()
    local b,s
    if raw then b,s=raw:match('^([0-9a-f%-]+):(%d+)$') end
    if b and #b==36 and s then
        boot=b;startedOverride=tonumber(s);N.sequence=os.time()*10;N.ready=true
        N.epochs[100029]=1;N.epochs[100042]=1
    end
end
if not boot then
    local uuidFile=io.open('/proc/sys/kernel/random/uuid','r')
    if not uuidFile then return end
    boot=uuidFile:read('*l');uuidFile:close()
end
if not boot or #boot~=36 or boot:find('[^0-9a-f%-]') then return end
N.enabled=true;N.boot_id=boot
-- A fresh ALE boot immediately fences predecessor duel motors, before the
-- sidecar can retire their plans. This binding never dispatches gameplay.
if type(BindSoulDuelBoot)=='function' then
    local ok,bound=pcall(BindSoulDuelBoot,boot)
    if not ok or not bound then N.enabled=false;return end
end
function N.enrolled(soul)return cohort[soul]==true end
local started=startedOverride or os.time()*1000
local active,activeSince,activeFinish,nextTry,retries,lastScan=false,0,nil,0,0,0
local lookupCursor,scanCursor,lookups=0,0,0
local targets,manifestPending,manifestAttempts,nextManifest,manifestAt=nil,false,0,0,0
local targetState,targetOrder,targetCursor,targetRefreshAt={}, {},0,0
local sends,accepted,failed,tickErrors,lastStatus=0,0,0,0,0
local backpressure,timeouts,transportErrors=0,0,0
local function warmTargets()
    local stale=targets and os.time()-manifestAt>=60
    if (targets and not stale) or manifestPending or os.time()<nextManifest or type(AI_MMO.sidecar_request_async)~='function' then return end
    -- A transient startup outage must not disable cohort hints for the entire
    -- process. Three failed attempts enter a minute cooldown before a new batch.
    if manifestAttempts>=3 then manifestAttempts=0 end
    manifestPending=true;manifestAttempts=manifestAttempts+1;local finished=false
    local function finish(status,body)
        if finished then return end;finished=true;manifestPending=false
        nextManifest=os.time()+(manifestAttempts>=3 and 60 or 10)
        if status~=200 or type(body)~='string' or body:match('"boot_id"%s*:%s*"([^"]+)"')~=boot then return end
        local found,ordered,seenSouls,n={},{},{},0
        for item in body:gmatch('{([^{}]+)}') do
            local soul=tonumber(item:match('"soul_id"%s*:%s*(%d+)'))
            local guid=tonumber(item:match('"character_guid"%s*:%s*(%d+)'))
            if soul or guid then
                if not soul or not cohort[soul] or not guid or guid<=0 or found[guid] or seenSouls[soul] then return end
                found[guid]=soul;seenSouls[soul]=true;ordered[#ordered+1]=guid;n=n+1;if n>50 then return end
            end
        end
        -- Partial manifests cannot authorize a subset of an enrolled cohort.
        if n==count then
            local nextState={}
            for _,guid in ipairs(ordered) do
                local prior=targetState[guid]
                nextState[guid]={expected_soul=found[guid],verified=false,pending=false,
                    attempts=0,next_try=0,last_error=nil}
                if prior and prior.expected_soul==found[guid] and prior.verified then
                    nextState[guid].verified=true
                end
            end
            targets=found;targetOrder=ordered;targetState=nextState;targetCursor=0
            targetRefreshAt=0;manifestAt=os.time()
        end
    end
    local ok,queued=pcall(AI_MMO.sidecar_request_async,'GET','/living-world/native/cohort?boot_id='..boot,nil,nil,finish)
    if not ok or not queued then finish(0,nil) end
    CreateLuaEvent(function()finish(0,nil)end,10000,1)
end
local function warmMappings()
    if type(AI_MMO.find_playerbot_soul_async)~='function' or lookups>=2 then return end
    if targets then
        local due=false
        for _,state in pairs(targetState) do
            if not state.verified and not state.pending and os.time()>=state.next_try then due=true;break end
        end
        if not due then return end
        local started=0
        for _=1,#targetOrder do
            targetCursor=targetCursor%#targetOrder+1
            local guid=targetOrder[targetCursor];local state=targetState[guid]
            -- Resolve manifest identities before looking for bodies. The
            -- resolver is authoritative for mapping only; mapped() separately
            -- requires a fresh in-world Playerbot before it can register.
            if state and not state.verified and not state.pending and os.time()>=state.next_try then
                state.pending=true;state.attempts=state.attempts+1;lookups=lookups+1;started=started+1
                local finished=false
                local function finish(resolved,errorName)
                    if finished then return end;finished=true;lookups=math.max(0,lookups-1);state.pending=false
                    if resolved==state.expected_soul then
                        state.verified=true;state.attempts=0;state.next_try=0;state.last_error=nil;targetRefreshAt=0
                    else
                        state.verified=false
                        state.last_error=resolved and 'identity_mismatch' or (errorName or 'not_found')
                        state.next_try=os.time()+math.min(2^math.min(state.attempts,6),60)
                    end
                end
                local ok,queued=pcall(AI_MMO.find_playerbot_soul_async,guid,finish)
                if not ok or not queued then finish(nil,'lookup_not_queued') end
                CreateLuaEvent(function()finish(nil,'lookup_timeout')end,10000,1)
                if lookups>=2 or started>=2 then break end
            end
        end
        return
    end
    local players=GetPlayersInWorld() or {};local total=math.min(#players,AI_MMO.chat_runtime.MAX_PLAYERS)
    if total==0 then return end
    local started=0
    for _=1,math.min(total,targets and AI_MMO.chat_runtime.MAX_PLAYERS or 32) do
        lookupCursor=lookupCursor%total+1
        local p=players[lookupCursor]
        if (not targets or targets[p:GetGUIDLow()]) and p:IsInWorld() and AI_MMO.chat_runtime.actor_kind(p)=='playerbot' and not AI_MMO.cached_playerbot_soul(p) then
            -- The shared resolver coalesces requests and populates its cache.
            -- Retain a numeric GUID only; normal session scans revalidate the
            -- current body, ownership and generation before granting authority.
            local guid=p:GetGUIDLow();local finished=false
            lookups=lookups+1;started=started+1
            local function finish()if finished then return end;finished=true;lookups=math.max(0,lookups-1)end
            local ok,queued=pcall(AI_MMO.find_playerbot_soul_async,guid,finish)
            if not ok or not queued then finish() end
            CreateLuaEvent(finish,10000,1)
            if lookups>=2 or started>=2 then break end
        end
    end
end
local function enqueue(soul,guid,online)
    N.sequence=N.sequence+1
    if not N.waiting[soul] then N.order=N.order+1;N.waiting[soul]=N.order end
    N.pending[soul]={boot_id=boot,soul_id=soul,character_guid=guid,
        generation=N.epochs[guid] or 0,sequence_number=N.sequence,
        online=online,is_bot=true,observed_ms=os.time()*1000}
end
local function mapped(p)
    if AI_MMO.chat_runtime.actor_kind(p)~='playerbot' then return nil end
    local guid=p:GetGUIDLow();local soul=AI_MMO.cached_playerbot_soul(guid)
    if not soul or not cohort[soul] then return nil end
    if targets then
        local state=targetState[guid]
        if not state or not state.verified or state.expected_soul~=soul then return nil end
    end
    return soul
end
local function playerByGuid(guid)
    if type(GetPlayerByGUID)=='function' then
        local ok,player=pcall(GetPlayerByGUID,guid)
        if ok and player and player:GetGUIDLow()==guid then return player end
    end
end
local function lifecycle(_,p,online)
    local guid=p:GetGUIDLow()
    local soul=mapped(p) or N.known[guid]
    if not soul then return end
    N.epochs[guid]=(N.epochs[guid] or 0)+1;N.known[guid]=soul
    -- A human can log into a formerly bot-controlled body. Retire its bot
    -- session; a remembered mapping must never promote that human to a bot.
    enqueue(soul,guid,online and AI_MMO.chat_runtime.actor_kind(p)=='playerbot')
end
RegisterPlayerEvent(3,function(e,p)lifecycle(e,p,true)end)
RegisterPlayerEvent(4,function(e,p)lifecycle(e,p,false)end)
function N.generation(p)return N.epochs[p:GetGUIDLow()] or 0 end
function N.confirmed(p)
    local soul=mapped(p);local ack=soul and N.acknowledged[soul]
    return N.ready and ack~=nil and ack.online and ack.character_guid==p:GetGUIDLow()
        and ack.generation==N.generation(p) and p:IsInWorld()
        and os.time()*1000-ack.observed_ms<=30000
end
local function send(path,body,done)
    sends=sends+1
    active=true;activeSince=os.time()
    local finished=false
    local function finish(status,headers)
        if finished then return end
        finished=true;active=false;activeSince=0;activeFinish=nil
        status=type(status)=='number' and status or 0;lastStatus=status
        if status==0 then
            local reason=type(headers)=='table' and headers.error
            if reason=='local_backpressure' then backpressure=backpressure+1
            elseif reason=='timeout' then timeouts=timeouts+1
            else transportErrors=transportErrors+1 end
        end
        if status>=200 and status<300 then accepted=accepted+1 else failed=failed+1 end
        if status>=200 and status<300 then retries=0;nextTry=0;done(true)
        else retries=math.min(retries+1,6);nextTry=os.time()+math.min(2^retries,60);done(false) end
    end
    local ok,queued=pcall(AI_MMO.sidecar_post_async,path,body,nil,function(status,_,headers)finish(status,headers)end)
    if not ok or not queued then finish(0) end
    -- A queued transport without either callback or timer would hold the
    -- single native-session lane forever. Fail this attempt closed when the
    -- watchdog itself cannot be installed so targeted heartbeats can retry.
    activeFinish=function()finish(0,{error='timeout'})end
    local timed,watchdog=pcall(CreateLuaEvent,activeFinish,10000,1)
    if not timed or not watchdog then finish(0,{error='timeout'}) end
end
local function tick()
    local now=os.time()
    -- The repeating controller is the final watchdog. A timer can be accepted
    -- yet starved under full event pressure; expire that exact request before
    -- admitting a retry, and make any late callback a no-op through `finished`.
    if active and activeSince>0 and now-activeSince>=15 then
        local timeout=activeFinish
        if timeout then timeout() else active=false;activeSince=0 end
    end
    if N.ready then warmTargets();warmMappings() end
    if active or now<nextTry then return end
    if not N.ready then send('/living-world/native/boot',{boot_id=boot,started_ms=started},function(ok)N.ready=ok end);return end
    -- Verified manifest targets receive their own five-second refresh. This is
    -- independent of the population cursor and keeps all participants fresh
    -- concurrently under a noisy 1,000-body world.
    if targets and now>=targetRefreshAt then
        targetRefreshAt=now+5
        for _,guid in ipairs(targetOrder) do
            local p=playerByGuid(guid)
            if not p then
                -- Compatibility fallback for Eluna builds without direct GUID lookup.
                for _,candidate in ipairs(GetPlayersInWorld() or {}) do
                    if candidate:GetGUIDLow()==guid then p=candidate;break end
                end
            end
            if p then
                local ok,soul=pcall(mapped,p)
                if ok and soul and p:IsInWorld() then
                    N.known[guid]=soul;enqueue(soul,guid,true)
                end
            end
        end
    elseif not targets and now-lastScan>=10 then
        lastScan=now
        local players=GetPlayersInWorld() or {}
        local total=math.min(#players,AI_MMO.chat_runtime.MAX_PLAYERS)
        for _=1,math.min(total,AI_MMO.chat_runtime.SCAN_WINDOW) do
            scanCursor=scanCursor%total+1
            local p=players[scanCursor]
            local ok,soul=pcall(mapped,p)
            if ok and soul and p:IsInWorld() then
                local guid=p:GetGUIDLow();N.known[guid]=soul;enqueue(soul,guid,true)
            end
        end
    end
    -- Oldest pending actor first, not fixed numeric ID order. A new heartbeat
    -- supersedes queued data but never a newer generation with an older one.
    local selected
    for soul,e in pairs(N.pending) do
        if not selected or N.waiting[soul]<N.waiting[selected] then selected=soul end
    end
    if not selected then return end
    local event=N.pending[selected]
    if now*1000-event.observed_ms>25000 then N.pending[selected]=nil;N.waiting[selected]=nil;return end
    send('/living-world/native/session',event,function(ok)
        if ok then N.acknowledged[selected]=event end
        if ok and N.pending[selected]==event then N.pending[selected]=nil;N.waiting[selected]=nil end
        if not ok and N.pending[selected]==event then
            N.order=N.order+1;N.waiting[selected]=N.order
        end
    end)
end
-- The meeting coordinator may call the same serialized, bounded tick when the
-- dedicated periodic event is starved by a full-population Lua queue.
N.tick=tick
local nextMeetingTick=0
local function driveMeetingScheduler(now)
    if now<nextMeetingTick then return end
    nextMeetingTick=now+2
    local scheduler=AI_MMO.meeting_scheduler
    if scheduler and type(scheduler.tick)=='function' then pcall(scheduler.tick) end
end
CreateLuaEvent(function()
    local ok=pcall(tick)
    if not ok then tickErrors=tickErrors+1 end
    -- This controller is registered before population-heavy scripts. Drive the
    -- later meeting scheduler from the same reliable event lane when its own
    -- periodic slot is starved, while retaining the scheduler's two-second cap.
    driveMeetingScheduler(os.time())
end,250,0)
-- ALE's world update hook bypasses the generic Lua timer queue, which can be
-- delayed for longer than a 60-second plan lease while 1,000 Playerbots are
-- initializing. It runs after map workers and retains the same bounded ticks.
if type(RegisterServerEvent)=='function'then
    local nextNativeUpdate=0
    RegisterServerEvent(13,function()
        local now=os.time()
        if now>=nextNativeUpdate then
            nextNativeUpdate=now+1
            local ok=pcall(tick)
            if not ok then tickErrors=tickErrors+1 end
        end
        driveMeetingScheduler(now)
    end)
end
function N.status()
    local pending,acknowledged,targetCount=0,0,0
    for _ in pairs(N.pending)do pending=pending+1 end
    for soul,ack in pairs(N.acknowledged)do
        local targetCurrent=true
        if targets then
            local state=targetState[ack.character_guid]
            targetCurrent=targets[ack.character_guid]==soul and state and state.verified
        end
        if targetCurrent and ack.online and os.time()*1000-ack.observed_ms<=30000 then acknowledged=acknowledged+1 end
    end
    local verifiedTargets=0
    for guid in pairs(targets or {})do
        targetCount=targetCount+1
        if targetState[guid] and targetState[guid].verified then verifiedTargets=verifiedTargets+1 end
    end
    return {enabled=N.enabled,ready=N.ready,active=active,pending=pending,fresh_acknowledged=acknowledged,
        targets=targetCount,verified_targets=verifiedTargets,cohort_size=count,manifest_attempts=manifestAttempts,lookups=lookups,retries=retries,
        sends=sends,accepted=accepted,failed=failed,tick_errors=tickErrors,last_status=lastStatus,
        backpressure=backpressure,timeouts=timeouts,transport_errors=transportErrors}
end
CreateLuaEvent(function()
    local s=N.status()
    print(string.format('[ai-mmo] native_sessions ready=%s active=%s pending=%d acknowledged=%d targets=%d verified_targets=%d manifest_attempts=%d lookups=%d retries=%d sends=%d accepted=%d failed=%d tick_errors=%d last_status=%d backpressure=%d timeouts=%d transport_errors=%d',
        tostring(s.ready),tostring(s.active),s.pending,s.fresh_acknowledged,s.targets,s.verified_targets,s.manifest_attempts,s.lookups,s.retries,
        s.sends,s.accepted,s.failed,s.tick_errors,s.last_status,s.backpressure,s.timeouts,s.transport_errors))
end,60000,0)
