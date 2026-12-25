-- Persisted independent consent -> value mailbox -> native owner update.
-- Preparation/queue phases never certify dungeon entry, bosses, loot or a win.
local fixedCohortSize=(function(raw)local n=raw:match('^%d+$') and tonumber(raw);return n and n>=1 and n<=100 and n or nil end)(os.getenv('AI_MMO_FIXED_COHORT_SIZE') or '100')
local D={active={},bodies={},pending=0,seen={},seenCount=0,nextDrive=0,nextPoll=0}
AI_MMO.continuous_dungeon=D
local selected,count={},0
for token in (os.getenv('AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS') or ''):gmatch('[^,]+') do
    local id=tonumber(token)
    if not id or id<1 or id>4294967295 or id~=math.floor(id) or selected[id] then count=-1000;break end
    selected[id]=true;count=count+1
end
local function enabled()
    return fixedCohortSize~=nil and count==fixedCohortSize and os.getenv('AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED')=='1'
        and os.getenv('AI_MMO_SOUL_DUNGEON_ENABLED')=='1'
end
local function integer(v,max)return type(v)=='number' and v>0 and v<=max and v==math.floor(v)end
local function uuid(v)return type(v)=='string' and v:match('^[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]%-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]%-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]%-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]%-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]$')~=nil end
local masks={tank=2,healer=4,damage=8}
local fields={'lease_id','soul_id','activity_id','activity_version','character_guid','actor_generation','native_generation','expires_at_ms','native_role'}
local function resolve(run,i)
    local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
    if not C or not N or N.boot_id~=run.boot then return end
    local p=C.resolve(run.refs[i]);local b=run.members[i]
    if p and p:GetGUIDLow()==b.character_guid and selected[b.character_guid]
        and C.generation(p)==b.actor_generation and AI_MMO.cached_playerbot_soul(p)==b.soul_id then return p end
end
local function forget(run)
    for _,b in ipairs(run.members) do
        if D.bodies[b.character_guid]==run then D.bodies[b.character_guid]=nil end
    end
    if run.id then D.active[run.id]=nil end
end
local function cancel(run)
    if run.stopping then return end
    run.stopping=os.time()+30
    for i,b in ipairs(run.members) do
        local p=resolve(run,i)
        if p then pcall(function()p:CancelSoulDungeonAuthority(b.lease_id,b.native_generation)end) end
    end
    -- Retain dispatched runs briefly for actual owner-thread terminal receipts.
    -- Missing receipts remain unknown; callbacks/timeouts never synthesize them.
    if not run.dispatch or D.active[run.id]~=run then forget(run) end
end
local function claimedRun(raw,boot)
    local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
    if not C or not N or N.boot_id~=boot or type(raw)~='table' or raw.execution_available~=false
        or type(raw.run_constraint)~='string' or raw.run_constraint:sub(1,12)~='dungeon_run:'
        or not uuid(raw.run_constraint:sub(13)) or (raw.team_id~=0 and raw.team_id~=1)
        or type(raw.bindings)~='table' or #raw.bindings~=5 then return end
    local run={boot=boot,id=raw.run_constraint:sub(13),constraint=raw.run_constraint,team=raw.team_id,members={},refs={}}
    local ids,souls,leases,activities,roles={},{},{},{},{tank=0,healer=0,damage=0}
    for _,b in ipairs(raw.bindings) do
        if type(b)~='table' or not integer(b.character_guid,4294967295) or not selected[b.character_guid]
            or D.bodies[b.character_guid] or ids[b.character_guid] or not integer(b.soul_id,9007199254740991) or souls[b.soul_id]
            or not uuid(b.lease_id) or leases[b.lease_id] or not uuid(b.activity_id) or activities[b.activity_id]
            or not integer(b.activity_version,9007199254740991) or not integer(b.actor_generation,9007199254740991)
            or not integer(b.native_generation,9007199254740991) or not masks[b.native_role]
            or not integer(b.expires_at_ms,9007199254740991) or b.expires_at_ms<=os.time()*1000
            or b.expires_at_ms-os.time()*1000>300000 or run.expires and run.expires~=b.expires_at_ms then return end
        run.expires=b.expires_at_ms
        ids[b.character_guid]=true;souls[b.soul_id]=true;leases[b.lease_id]=true;activities[b.activity_id]=true
        roles[b.native_role]=roles[b.native_role]+1
        local copy={};for _,key in ipairs(fields) do copy[key]=b[key] end;run.members[#run.members+1]=copy
    end
    if roles.tank~=1 or roles.healer~=1 or roles.damage~=3 then return end
    table.sort(run.members,function(a,b)return a.character_guid<b.character_guid end)
    for i,b in ipairs(run.members) do
        local p=GetPlayerByGUID(b.character_guid)
        if not p or C.generation(p)~=b.actor_generation or AI_MMO.cached_playerbot_soul(p)~=b.soul_id then return end
        run.refs[i]=C.capture(p);if not run.refs[i] then return end
    end
    return run
end
local function bindTransport(run,t)
    if type(t)~='table' or t.run_id~=run.id or not uuid(t.dispatch_id) or t.boot_id~=run.boot
        or t.dungeon_id~=6 or t.dungeon_map_id~=36 or t.team_id~=run.team or t.expires_at_ms~=run.expires
        or t.evidence_source~='persisted_dungeon_preparation' or t.native_execution_observed~=false
        or type(t.members)~='table' or #t.members~=5 then return false end
    local encoded={}
    for i,b in ipairs(run.members) do
        local m=t.members[i];if type(m)~='table' or m.role_mask~=masks[b.native_role] then return false end
        for _,key in ipairs(fields) do if m[key]~=b[key] then return false end end
        encoded[i]=string.format('%.0f:%.0f:%d:%s',b.character_guid,b.native_generation,m.role_mask,b.lease_id)
    end
    if t.roster_encoding~=table.concat(encoded,';') then return false end
    run.dispatch=t.dispatch_id;run.roster=t.roster_encoding;return true
end
local function revalidate(run)
    if run.stopping or run.checkPending or os.time()<(run.nextCheck or 0) then return end
    run.checkPending=true;run.nextCheck=os.time()+2
    local finished=false
    local function checked(status,raw)
        if finished then return end;finished=true;run.checkPending=false
        if D.active[run.id]~=run or run.stopping then return end
        local ok,result=pcall(AI_MMO.production_decode,raw)
        if status~=200 or not ok or type(result)~='table' or result.boot_id~=run.boot
            or result.run_id~=run.id or result.dispatch_id~=run.dispatch or result.current~=true or not enabled()
            or os.time()*1000>=run.expires then cancel(run);return end
        if not run.commandsSent and run.readyForCommands then
            run.commandsSent=true
            for i,b in ipairs(run.members) do
                local p=resolve(run,i)
                local accepted,value=pcall(function()return p:DispatchSoulDungeonAuthority(b.lease_id,b.native_generation)end)
                if not accepted or value~=true then cancel(run);return end
            end
        end
    end
    local ids={};for i,b in ipairs(run.members)do ids[i]=b.lease_id end
    local ok,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/dungeon-preparations/current',
        {boot_id=run.boot,run_id=run.id,dispatch_id=run.dispatch,lease_ids=ids},nil,checked)
    if not ok or not queued then checked(0,nil) end
    CreateLuaEvent(function()checked(0,nil)end,8000,1)
end
function D.request(input,nativeEvents)
    local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
    if not enabled() or not C or not N or not N.ready or D.pending>=20 or type(input)~='table'
        or input.boot_id~=N.boot_id or not uuid(input.boot_id) or type(input.fresh_event_ids)~='table'
        or #input.fresh_event_ids~=5 then return false end
    local ids,unique={},{}
    for i,id in ipairs(input.fresh_event_ids) do if not uuid(id) or unique[id] then return false end;ids[i]=id;unique[id]=true end
    local request={boot_id=input.boot_id,fresh_event_ids=ids};D.pending=D.pending+1
    if nativeEvents and (type(nativeEvents)~='table' or #nativeEvents~=5 or type(input.run_constraint)~='string') then
        D.pending=D.pending-1;return false
    end
    local finished=false
    local function claimed(status,raw)
        if finished then return end;finished=true;D.pending=D.pending-1
        if not enabled() or N.boot_id~=request.boot_id then return end
        local ok,value=pcall(AI_MMO.production_decode,raw)
        local run=status==200 and ok and claimedRun(value,request.boot_id) or nil
        if not run or nativeEvents and run.constraint~=input.run_constraint or D.seen[run.id] or D.seenCount>=12800 then return end
        -- Burn the run before the irreversible database dispatch request. A
        -- timeout/lost acknowledgment is not permission to retry native work.
        D.seen[run.id]=true;D.seenCount=D.seenCount+1
        for _,b in ipairs(run.members) do D.bodies[b.character_guid]=run end
        local dispatched=false
        local function authorized(code,body)
            if dispatched then return end;dispatched=true
            local decoded,t=pcall(AI_MMO.production_decode,body)
            if code~=200 or not decoded or not enabled() or N.boot_id~=run.boot or not bindTransport(run,t)
                or os.time()*1000>=run.expires then cancel(run);return end
            for i=1,5 do if not resolve(run,i) then cancel(run);return end end
            D.active[run.id]=run
            for i=1,5 do
                local p=resolve(run,i)
                local accepted,result=pcall(function()return p:SubmitSoulDungeonAuthority(run.id,run.dispatch,
                    run.boot,run.expires,run.team,run.roster)end)
                if not accepted or result~=true then cancel(run);return end
            end
        end
        local sent,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/dungeon-preparations/dispatch',
            {boot_id=run.boot,fresh_event_ids=ids,run_constraint=run.constraint},nil,authorized)
        if not sent or not queued then authorized(0,nil) end
        CreateLuaEvent(function()authorized(0,nil)end,8000,1)
    end
    local path='/soul/life/dungeon-preparations/claim'
    if nativeEvents then path='/soul/life/dungeon-preparations/native-claim';request={boot_id=request.boot_id,
        run_constraint=input.run_constraint,events=nativeEvents} end
    local sent,queued=pcall(AI_MMO.sidecar_post_async,path,request,nil,claimed)
    if not sent or not queued then claimed(0,nil) end
    CreateLuaEvent(function()claimed(0,nil)end,8000,1)
    return true
end
local observationFields={'character_guid','native_generation','actor_generation','dungeon_id','dungeon_map_id',
    'level','minimum_level','maximum_level','team_id','talent_points','native_role','level_in_catalog_range',
    'native_lock_present','idle_for_lfg','execution_available','evidence_source'}
local function eventId()
    local file=io.open('/proc/sys/kernel/random/uuid','r');if not file then return end
    local value=file:read('*l');file:close();if uuid(value) then return value end
end
function D.observe_candidate(candidate,boot)
    local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
    if not enabled() or not C or not N or not N.ready or N.boot_id~=boot or type(candidate)~='table'
        or not uuid(candidate.run_id) or D.seen[candidate.run_id] or type(candidate.members)~='table'
        or #candidate.members~=5 or candidate.native_execution_observed~=false
        or not integer(candidate.expires_at_ms,9007199254740991) or candidate.expires_at_ms<=os.time()*1000
        or candidate.expires_at_ms>os.time()*1000+300000 then return false end
    local souls,bodies,events,ids={},{},{},{}
    for i,m in ipairs(candidate.members) do
        if type(m)~='table' then return false end
        local expected=type(m)=='table' and m.observation
        if not integer(m and m.soul_id,9007199254740991) or souls[m.soul_id] or type(expected)~='table'
            or not integer(expected.character_guid,4294967295) or bodies[expected.character_guid]
            or not selected[expected.character_guid] or D.bodies[expected.character_guid] then return false end
        souls[m.soul_id]=true;bodies[expected.character_guid]=true
        -- Never look up/read an outside-cohort actor, retain Player across
        -- callbacks, or infer a peer's approval from native readiness.
        local p=GetPlayerByGUID(expected.character_guid)
        if not p or C.generation(p)~=expected.actor_generation or AI_MMO.cached_playerbot_soul(p)~=m.soul_id then return false end
        local ok,row=pcall(function()return p:ReadSoulDungeonObservation()end)
        if not ok or type(row)~='table' then return false end
        row.actor_generation=C.generation(p)
        for _,key in ipairs(observationFields) do if row[key]~=expected[key] then return false end end
        local id=eventId();if not id then return false end;ids[i]=id
        local now=os.time()*1000
        events[i]={event_id=id,soul_id=m.soul_id,source={kind='native',identity='worldserver.quest',boot_id=boot},
            dedupe_key='dungeon-readiness:'..id,kind='dungeon.preparation.snapshot',actor_soul_id=m.soul_id,
            actor_generation=row.actor_generation,occurred_at_ms=now,observed_at_ms=now,audience='self',authority='observed',
            payload_version=1,payload={dungeon_observation=row}}
    end
    return D.request({boot_id=boot,fresh_event_ids=ids,run_constraint='dungeon_run:'..candidate.run_id},events)
end
local function poll()
    local N=AI_MMO.native_sessions
    if D.pollPending or D.pending>0 or not enabled() or not N or not N.ready
        or type(AI_MMO.sidecar_get_async)~='function' then return end
    local boot=N.boot_id;D.pollPending=true;local finished=false
    local function done(status,raw)
        if finished then return end;finished=true;D.pollPending=false
        local ok,result=pcall(AI_MMO.production_decode,raw)
        if status~=200 or not ok or not enabled() or N.boot_id~=boot or type(result)~='table'
            or result.boot_id~=boot or type(result.candidates)~='table' or #result.candidates>10 then return end
        for _,candidate in ipairs(result.candidates) do if D.observe_candidate(candidate,boot) then break end end
    end
    local ok,queued=pcall(AI_MMO.sidecar_get_async,'/soul/life/dungeon-preparations/candidates?boot_id='..boot,nil,done)
    if not ok or not queued then done(0,nil) end
    CreateLuaEvent(function()done(0,nil)end,8000,1)
end
function D.drive()
    for _,run in pairs(D.active) do
        if not enabled() or os.time()*1000>=run.expires then cancel(run) end
        do
            local admitted,ended,valid=0,0,true
            run.terminals=run.terminals or {};run.delivered=run.delivered or {}
            for i,b in ipairs(run.members) do
                local p=resolve(run,i)
                local ok,r=pcall(function()return p and p:ReadSoulDungeonAuthority(b.lease_id)end)
                if not ok or type(r)~='table' or r.run_id~=run.id or r.dispatch_id~=run.dispatch or r.boot_id~=run.boot
                    or r.lease_id~=b.lease_id or r.character_guid~=b.character_guid or r.native_generation~=b.native_generation
                    or r.expires_at_ms~=run.expires or r.evidence_source~='native_dungeon_preparation'
                    or r.gameplay_completion_observed~=false then valid=false
                else
                if r.phase=='admitted' then admitted=admitted+1
                elseif r.phase=='preparation_ended' or r.phase=='denied' or r.phase=='cancelled'
                    or r.phase=='expired' or r.phase=='failed' then
                    if r.phase~='preparation_ended' then valid=false end
                    local reasons={preparation_ended={formed_group_or_instance_observed=true},
                        denied={native_preparation_admission_denied=true},cancelled={native_cancelled=true},
                        expired={preparation_lease_expired=true},failed={native_owner_or_boot_changed=true,
                            native_dungeon_disabled=true,native_preparation_readiness_changed=true,
                            native_dungeon_queue_denied=true,native_dungeon_reservation_unavailable=true,
                            native_dungeon_packet_queued_authority_withdrawn=true}}
                    if reasons[r.phase][r.reason] and integer(r.observed_at_ms,9007199254740991)
                        and type(r.queued_at_ms)=='number' and r.queued_at_ms>=0
                        and r.queued_at_ms==math.floor(r.queued_at_ms) and r.queued_at_ms<=r.observed_at_ms
                        and (r.phase~='preparation_ended' or r.queued_at_ms>0) then
                        if not run.terminals[i] then
                            local copy={};for _,key in ipairs({'lease_id','run_id','dispatch_id','boot_id',
                                'character_guid','native_generation','expires_at_ms','observed_at_ms','queued_at_ms',
                                'phase','reason','evidence_source','gameplay_completion_observed'}) do copy[key]=r[key] end
                            run.terminals[i]={execution_lease_id=b.lease_id,activity_id=b.activity_id,
                                activity_version=b.activity_version,dungeon_id=6,reason=r.reason,
                                dungeon_preparation_receipt=copy,available_adapters={}}
                        end
                        local payload=run.terminals[i];local R=AI_MMO.soul_progress
                        if not run.delivered[i] and R and type(R.enqueue_native_event)=='function' then
                            local kind=payload.dungeon_preparation_receipt.phase=='preparation_ended'
                                and 'dungeon.preparation.ended' or 'dungeon.preparation.failed'
                            local sent,value=pcall(R.enqueue_native_event,p,b.soul_id,kind,
                                'dungeon:preparation:'..b.lease_id..':terminal',payload,
                                payload.dungeon_preparation_receipt.observed_at_ms)
                            if sent and value==true then run.delivered[i]=true end
                        end
                    end
                elseif r.phase~='submitted' and r.phase~='queued' then valid=false;break end
                end
                if run.delivered[i] then ended=ended+1 end
            end
            if ended==5 then forget(run)
            elseif run.stopping and os.time()>=run.stopping then forget(run)
            elseif not valid then cancel(run)
            else
                run.readyForCommands=admitted==5
                revalidate(run) -- Current persisted consent before dispatch; failures cancel, never renew.
            end
        end
    end
    if os.time()>=D.nextPoll then D.nextPoll=os.time()+2;poll() end
end
if type(RegisterServerEvent)=='function' then
    RegisterServerEvent(13,function()
        local now=os.time();if now<D.nextDrive then return end;D.nextDrive=now+1;D.drive()
    end)
end
