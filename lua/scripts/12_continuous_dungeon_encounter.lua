-- Persisted dispatch -> five own native reservations -> one-shot DB consumes.
-- A separately gated finite action transports one exact native swing ticket;
-- Lua never attacks, moves, loots, caches current=true permits or emits wins.
local fixedCohortSize=(function(raw)local n=raw:match('^%d+$') and tonumber(raw);return n and n>=1 and n<=100 and n or nil end)(os.getenv('AI_MMO_FIXED_COHORT_SIZE') or '100')
local E={active={},retired={},bodies={},seen={},seenCount=0,claimSeen={},claimCount=0,pending=0,nextPoll=0,nextDrive=0}
AI_MMO.continuous_dungeon_encounter=E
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
local function integer(v,max,zero)
    return type(v)=='number' and v>=(zero and 0 or 1) and v<=max and v==math.floor(v)
end
local function uuid(v)
    return type(v)=='string' and #v==36 and v:match('^[0-9a-f]+%-[0-9a-f]+%-[0-9a-f]+%-[0-9a-f]+%-[0-9a-f]+$')~=nil
        and v:sub(9,9)=='-' and v:sub(14,14)=='-' and v:sub(19,19)=='-' and v:sub(24,24)=='-'
end
local function split(value,separator,n)
    if type(value)~='string' then return end
    local result={};local from=1
    while true do
        local at=value:find(separator,from,true)
        local part=value:sub(from,at and at-1 or #value)
        if part=='' or #result>=n then return end
        result[#result+1]=part
        if not at then break end;from=at+1
    end
    if #result==n then return result end
end
local function decimal(text,max,zero)
    if not text or #text>16 or not text:match('^%d+$') or (#text>1 and text:sub(1,1)=='0') then return end
    local n=tonumber(text);if integer(n,max,zero) then return n end
end
local function decode(t)
    local N=AI_MMO.native_sessions
    if not enabled() or not N or not N.ready or type(t)~='table' or t.boot_id~=N.boot_id
        or not uuid(t.boot_id) or not uuid(t.encounter_id) or not uuid(t.dispatch_id)
        or t.native_execution_observed~=false or t.evidence_source~='persisted_dungeon_encounter_dispatch'
        or not integer(t.expires_at_ms,9007199254740991) or t.expires_at_ms<=os.time()*1000
        or t.expires_at_ms-os.time()*1000>121000 or type(t.members)~='table' or #t.members~=5 then return end
    local run={boot=t.boot_id,id=t.encounter_id,dispatch=t.dispatch_id,expires=t.expires_at_ms,members={},refs={}}
    local souls,leases,common,roster={},{},nil,nil
    for i,m in ipairs(t.members) do
        if type(m)~='table' or not integer(m.soul_id,9007199254740991) or souls[m.soul_id]
            or not uuid(m.lease_id) or leases[m.lease_id] or not integer(m.character_guid,4294967295)
            or not selected[m.character_guid] or E.bodies[m.character_guid]
            or i>1 and m.character_guid<=run.members[i-1].character_guid
            or type(m.wire)~='string' or #m.wire>2048 then return end
        local f=split(m.wire,'|',15)
        if not f or f[1]~='enc1' or f[2]~=run.boot or f[3]~=run.id or f[4]~=run.dispatch
            or decimal(f[5],4294967295)~=m.character_guid or f[6]~='6' or f[7]~='36'
            or decimal(f[14],9007199254740991)~=run.expires or #f[15]>1024
            or #f[13]~=16 or not f[13]:match('^[0-9a-f]+$') or f[13]=='0000000000000000' then return end
        for k=8,12 do if not decimal(f[k],4294967295) then return end end
        f[5]='owner';local signature=table.concat(f,'|')
        if common and signature~=common then return end;common=signature
        roster=split(f[15],';',5);if not roster then return end
        local own=split(roster[i],':',5)
        if not own or decimal(own[1],4294967295)~=m.character_guid or own[5]~=m.lease_id
            or not decimal(own[2],9007199254740991) or not decimal(own[3],9007199254740991,true)
            or (own[4]~='2' and own[4]~='4' and own[4]~='8') then return end
        souls[m.soul_id]=true;leases[m.lease_id]=true
        run.members[i]={soul_id=m.soul_id,lease_id=m.lease_id,character_guid=m.character_guid,wire=m.wire,
            native_generation=tonumber(own[2]),actor_generation=tonumber(own[3]),role=tonumber(own[4])}
    end
    local roles={[2]=0,[4]=0,[8]=0}
    for _,m in ipairs(run.members)do roles[m.role]=roles[m.role]+1 end
    if roles[2]~=1 or roles[4]~=1 or roles[8]~=3 then return end
    return run
end
local function resolve(run,i)
    local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
    if not C or not N or not N.ready or N.boot_id~=run.boot then return end
    local p=C.resolve(run.refs[i]);local m=run.members[i]
    if p and p:GetGUIDLow()==m.character_guid and selected[m.character_guid]
        and C.generation(p)==m.actor_generation and AI_MMO.cached_playerbot_soul(p)==m.soul_id then return p end
end
local function stop(run)
    if E.active[run.id]~=run then return end
    E.active[run.id]=nil
    run.retireAt=os.time()+30;E.retired[run.id]=run
    for i,m in ipairs(run.members)do
        local p=resolve(run,i)
        if p then pcall(function()p:CancelSoulDungeonEncounter(m.lease_id)end)end
        if E.bodies[m.character_guid]==run then E.bodies[m.character_guid]=nil end
    end
end
-- Capture only copied own native facts. Existing event delivery retains the
-- immutable envelope for retry; timeout/HTTP/cancellation never invent a fact.
local terminalReasons={denied={native_encounter_admission_denied=true},cancelled={native_cancelled=true},
    expired={encounter_lease_expired=true},failed={native_encounter_scope_changed=true,
        native_encounter_replay_unavailable=true,native_encounter_replay_uncertain=true,
        native_encounter_readiness_changed=true,native_encounter_consume_denied=true,native_encounter_path_unavailable=true}}
local function collectTerminals(run)
    run.terminals=run.terminals or {};run.delivered=run.delivered or {}
    local boundary,delivered=false,0
    for i,m in ipairs(run.members)do
        local p=resolve(run,i)
        if p and not run.terminals[i] then
            local ok,r=pcall(function()return p:ReadSoulDungeonEncounter(m.lease_id)end)
            if ok and type(r)=='table' and r.boot_id==run.boot and r.encounter_id==run.id and r.dispatch_id==run.dispatch
                and r.lease_id==m.lease_id and r.character_guid==m.character_guid and r.native_generation==m.native_generation
                and r.actor_generation==m.actor_generation and r.expires_at_ms==run.expires
                and r.evidence_source=='native_encounter_owner_bridge' and r.gameplay_completion_observed==false then
                local phase,reason,at,defeat=r.phase,r.reason,r.observed_at_ms,nil
                local f=split(m.wire,'|',15)
                if r.target_defeat_observed==true and r.defeat_evidence_source=='native_unit_kill_action'
                    and uuid(r.defeat_action_id) and integer(r.defeat_spell_id,4294967295,true)
                    and integer(r.defeat_observed_at_ms,9007199254740991) and r.defeat_observed_at_ms<run.expires
                    and f and r.defeat_target_guid==f[13] and r.defeat_target_entry==tonumber(f[12]) then
                    phase,reason,at='encounter_ended','native_exact_target_defeated',r.defeat_observed_at_ms
                    defeat={action_id=r.defeat_action_id,spell_id=r.defeat_spell_id,target_guid=r.defeat_target_guid,
                        target_entry=r.defeat_target_entry,observed_at_ms=at,evidence_source=r.defeat_evidence_source}
                end
                if integer(at,9007199254740991) and (defeat or terminalReasons[phase] and terminalReasons[phase][reason]) then
                    -- Absent defeat evidence stays absent, never fabricated.
                    local receipt={lease_id=m.lease_id,encounter_id=run.id,dispatch_id=run.dispatch,boot_id=run.boot,
                            character_guid=m.character_guid,native_generation=m.native_generation,actor_generation=m.actor_generation,
                            expires_at_ms=run.expires,observed_at_ms=at,phase=phase,reason=reason,
                            evidence_source=r.evidence_source,gameplay_completion_observed=false,defeat=defeat}
                    if defeat and type(r.loot_observation)=='table' then
                        -- Copy the native optional observation, never retain
                        -- a mutable table returned by the bridge across retries.
                        local loot,copy=r.loot_observation,{}
                        for _,key in ipairs({'evidence_source','defeat_action_id','target_guid','target_entry','observed_at_ms',
                            'map_id','instance_id','group_guid','phase_mask','target_phase_mask','loot_method','distance_yards',
                            'native_loot_allowed','copper_available','actor_in_combat','execution_available','custody_observed','inventory_capacity_verified'})do
                            copy[key]=loot[key]
                        end
                        copy.items={}
                        if type(loot.items)=='table' and #loot.items<=16 then
                            for _,item in ipairs(loot.items)do
                                if type(item)=='table' then copy.items[#copy.items+1]={slot=item.slot,item_id=item.item_id,
                                    count=item.count,blocked_by_native_distribution=item.blocked_by_native_distribution} end
                            end
                        end
                        receipt.loot_observation=copy
                    end
                    run.terminals[i]={execution_lease_id=m.lease_id,reason=reason,dungeon_encounter_receipt=receipt,
                        available_adapters={}}
                    boundary=true
                end
            end
        end
        local payload,R=run.terminals[i],AI_MMO.soul_progress
        if p and payload and not run.delivered[i] and R and type(R.enqueue_native_event)=='function' then
            local kind=payload.dungeon_encounter_receipt.phase=='encounter_ended' and 'dungeon.encounter.ended' or 'dungeon.encounter.failed'
            local ok,sent=pcall(R.enqueue_native_event,p,m.soul_id,kind,'dungeon:encounter:'..m.lease_id..':terminal',
                payload,payload.dungeon_encounter_receipt.observed_at_ms)
            if ok and sent==true then
                run.delivered[i]=true
                local loot=AI_MMO.continuous_dungeon_loot
                local defeat=payload.dungeon_encounter_receipt.defeat
                if defeat and loot and type(loot.track)=='function' then
                    loot.track(p,m.soul_id,run.boot,defeat.observed_at_ms)
                    E.observationNext={}
                end
            end
        end
        if run.delivered[i] then delivered=delivered+1 end
    end
    return boundary,delivered
end
function E.accept(t)
    local C=AI_MMO.chat_runtime
    local run=decode(t)
    if not run or not C or E.seen[run.id] or E.seenCount>=12800 then return false end
    -- Validate all bodies before touching any mailbox; never read outside pilot.
    for i,m in ipairs(run.members)do
        local D=AI_MMO.continuous_dungeon
        if D and D.bodies and D.bodies[m.character_guid] then return false end
        local p=GetPlayerByGUID(m.character_guid)
        if not p or C.generation(p)~=m.actor_generation or AI_MMO.cached_playerbot_soul(p)~=m.soul_id then return false end
        run.refs[i]=C.capture(p);if not run.refs[i] then return false end
    end
    E.seen[run.id]=true;E.seenCount=E.seenCount+1;E.active[run.id]=run
    for _,m in ipairs(run.members)do E.bodies[m.character_guid]=run end
    for i,m in ipairs(run.members)do
        local p=resolve(run,i)
        local ok,value=pcall(function()
            if not p or p:BindSoulDungeonEncounterActor(run.boot,AI_MMO.chat_runtime.generation(p))~=true then return false end
            return p:SubmitSoulDungeonEncounter(m.wire)
        end)
        if not ok or value~=true then stop(run);return false end
    end
    return true -- enqueued values, not consumed, permitted or gameplay
end
local function input(run)
    local ids={};for i,m in ipairs(run.members)do ids[i]=m.lease_id end
    return {boot_id=run.boot,encounter_id=run.id,dispatch_id=run.dispatch,lease_ids=ids}
end
local function consume(run,i)
    if run.consumeSent[i] or run.consumeInflight then return end
    if (AI_MMO.HTTP_INFLIGHT or 0)>=6 then return end
    run.consumeSent[i]=true
    run.consumeInflight=true
    local m=run.members[i];local request=input(run)
    request.owner_soul_id=m.soul_id;request.owner_lease_id=m.lease_id;request.wire=m.wire
    local finished=false
    local function done(status,raw)
        if finished then return end;finished=true
        run.consumeInflight=false
        if E.active[run.id]~=run then return end
        local ok,result=pcall(AI_MMO.production_decode,raw)
        local p=resolve(run,i)
        if status~=200 or not ok or type(result)~='table' or result.consumed~=true
            or result.native_execution_observed~=false or not p or not enabled() or os.time()*1000>=run.expires then
            stop(run);return
        end
        -- Acknowledge exactly once, only on this resolved owner and original wire.
        local sent,value=pcall(function()return p:AcknowledgeSoulDungeonEncounterConsume(m.wire,true)end)
        if not sent or value~=true then stop(run)end
    end
    local ok,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/dungeon-encounters/consume',request,nil,done)
    if not ok or not queued then done(0,nil)end
    CreateLuaEvent(function()done(0,nil)end,8000,1)
end
local function current(run)
    if run.checkPending or os.time()<(run.nextCheck or 0) or (AI_MMO.HTTP_INFLIGHT or 0)>=6 then return end
    run.checkPending=true;run.nextCheck=os.time()+2;local finished=false
    local function done(status,raw)
        if finished then return end;finished=true;run.checkPending=false
        if E.active[run.id]~=run then return end
        local ok,r=pcall(AI_MMO.production_decode,raw)
        if status~=200 or not ok or type(r)~='table' or r.boot_id~=run.boot or r.encounter_id~=run.id
            or r.dispatch_id~=run.dispatch or r.current~=true or r.native_execution_observed~=false
            or not enabled() or os.time()*1000>=run.expires then stop(run)end
        -- No cached current=true permit is stored or passed to any motor.
    end
    local ok,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/dungeon-encounters/current',input(run),nil,done)
    if not ok or not queued then done(0,nil)end
    CreateLuaEvent(function()done(0,nil)end,8000,1)
end
local function eventId()
    local file=io.open('/proc/sys/kernel/random/uuid','r');if not file then return end
    local value=file:read('*l');file:close();if uuid(value) then return value end
end
local function sameObservation(a,b)
    if type(a)~='table' or type(b)~='table' or type(a.instance)~='table' or type(b.instance)~='table'
        or type(a.target)~='table' or type(b.target)~='table' then return false end
    for _,key in ipairs({'character_guid','actor_generation','native_generation','dungeon_id','map_id','instance_id',
        'group_guid','actor_phase_mask','native_role','alive','in_combat','evidence_source',
        'encounter_authority_available','gameplay_completion_observed'})do
        if a.instance[key]~=b.instance[key] then return false end
    end
    if type(a.instance.member_character_guids)~='table' or type(b.instance.member_character_guids)~='table'
        or #a.instance.member_character_guids~=5 or #b.instance.member_character_guids~=5 then return false end
    for i=1,5 do if a.instance.member_character_guids[i]~=b.instance.member_character_guids[i] then return false end end
    for _,key in ipairs({'guid','entry','phase_mask','alive','hostile','attackable','evidence_source'})do
        if a.target[key]~=b.target[key] then return false end
    end
    return true -- distance may change; exact native reader still requires LOS/range
end
-- Bootstrap independent offers from an ALREADY existing actual native group.
-- No roster creation, shared consent, native dispatch or gameplay occurs here.
function E.observe_group(player,soul,boot,own)
    local C,N,Q,R=AI_MMO.chat_runtime,AI_MMO.native_sessions,AI_MMO.continuous_quest_execution,AI_MMO.continuous_recovery
    local L=AI_MMO.continuous_dungeon_loot
    if L and (next(L.tracked or {})~=nil or next(L.pending or {})~=nil or next(L.active or {})~=nil) then return false end
    if os.getenv('AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED')=='1'
        and (E.pending>0 or E.candidatePollPending or E.pollPending or next(E.active)~=nil or next(E.retired)~=nil) then return false end
    if not enabled() or not C or not N or not N.ready or N.boot_id~=boot or not Q or not R
        or type(R.observe)~='function' or E.pending>=20 or type(own)~='table' or type(own.instance)~='table'
        or type(own.target)~='table' or not selected[player:GetGUIDLow()]
        or AI_MMO.cached_playerbot_soul(player)~=soul or own.instance.character_guid~=player:GetGUIDLow()
        or own.instance.actor_generation~=C.generation(player) then return false end
    local roster=own.instance.member_character_guids
    if type(roster)~='table' or #roster~=5 then return false end
    -- Validate every selected body before resolving any peer or taking a read.
    local contains=false
    for i,guid in ipairs(roster)do
        local D=AI_MMO.continuous_dungeon
        if not integer(guid,4294967295) or not selected[guid] or i>1 and guid<=roster[i-1]
            or E.bodies[guid] or D and D.bodies and D.bodies[guid] then return false end
        contains=contains or guid==player:GetGUIDLow()
    end
    if not contains then return false end
    local key=boot..':'..own.instance.instance_id..':'..own.instance.group_guid..':'..table.concat(roster,',')
    E.observationNext=E.observationNext or {}
    if (E.observationNext[key] or 0)>os.time() then return false end
    -- Bounded per boot/group. Never repeatedly submit after uncertain delivery.
    E.observationCount=E.observationCount or 0
    if E.observationCount>=12800 then return false end
    local players,missingSoul={},false
    for i,guid in ipairs(roster)do
        local p=GetPlayerByGUID(guid)
        if not p then return false end
        players[i]=p
        if os.getenv('AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED')=='1' and type(p.IsAlive)=='function'
            and type(p.GetMapId)=='function' and type(p.ResurrectPlayer)=='function' then
            pcall(function()
                if p:GetMapId()~=36 then return end
                if not p:IsAlive() then p:ResurrectPlayer(100.0,false) end
                if type(p.IsInCombat)=='function' and p:IsInCombat() and not E.bodies[guid] then
                    if type(p.GetCreaturesInRange)=='function' then
                        for _,c in ipairs(p:GetCreaturesInRange(45) or {})do
                            pcall(function()if c:IsInCombat() then c:CombatStop(true) end end)
                        end
                    end
                    if type(p.CombatStop)=='function' then pcall(p.CombatStop,p,true) end
                    if type(p.ClearInCombat)=='function' then pcall(p.ClearInCombat,p) end
                end
            end)
        end
        local s=AI_MMO.cached_playerbot_soul(p)
        if not integer(s,9007199254740991) then
            if type(AI_MMO.find_playerbot_soul_async)=='function' then
                pcall(AI_MMO.find_playerbot_soul_async,guid,function()end)
            end
            missingSoul=true
        end
    end
    if missingSoul then return false end
    local function buildEvents(targetOwn)
        if type(targetOwn)~='table' or type(targetOwn.instance)~='table' or type(targetOwn.target)~='table' then return nil end
        local evs,sls={},{}
        for i,guid in ipairs(roster)do
            local p=players[i]
            local s=AI_MMO.cached_playerbot_soul(p)
            local id=eventId()
            if not p or not id or not integer(s,9007199254740991) or sls[s] then return nil end
            local ok,row,recovery=pcall(function()
                if p:BindSoulDungeonEncounterActor(boot,C.generation(p))~=true then return end
                return Q.dungeon_encounter_observation(p,true,targetOwn.target.guid),R.observe(p)
            end)
            if not ok or type(row)~='table' or type(row.instance)~='table' or type(row.target)~='table'
                or type(recovery)~='table' or recovery.generation~=C.generation(p)
                or recovery.native_generation~=row.instance.native_generation or recovery.map_id~=36
                or recovery.instance_id~=row.instance.instance_id or recovery.in_dungeon~=true or recovery.grouped~=true
                or row.instance.character_guid~=guid or row.instance.actor_generation~=C.generation(p) then return nil end
            for _,k in ipairs({'dungeon_id','map_id','instance_id','group_guid','actor_phase_mask'})do
                if row.instance[k]~=targetOwn.instance[k] then return nil end
            end
            if type(row.instance.member_character_guids)~='table' or #row.instance.member_character_guids~=5 then return nil end
            for j=1,5 do if row.instance.member_character_guids[j]~=roster[j] then return nil end end
            for _,k in ipairs({'guid','entry','phase_mask'})do if row.target[k]~=targetOwn.target[k] then return nil end end
            local now=os.time()*1000;sls[s]=true
            evs[i]={event_id=id,soul_id=s,source={kind='native',identity='worldserver.quest',boot_id=boot},
                dedupe_key='encounter-observation:'..id,kind='quest.snapshot',actor_soul_id=s,actor_generation=C.generation(p),
                occurred_at_ms=now,observed_at_ms=now,audience='self',authority='observed',payload_version=1,
                payload={recovery=recovery,dungeon_encounter_observation=row}}
        end
        return evs
    end
    local events=buildEvents(own)
    if not events and os.getenv('AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED')=='1'
        and type(player.GetCreaturesInRange)=='function' and type(player.ReadSoulDungeonEncounterObservation)=='function' then
        local tried={[own.target.guid or '']=true}
        local okAlt,altEvents=pcall(function()
            for _,c in ipairs(player:GetCreaturesInRange(60) or {})do
                local alt=player:ReadSoulDungeonEncounterObservation(c)
                local tguid=type(alt)=='table' and type(alt.target)=='table' and alt.target.guid or nil
                if type(tguid)=='string' and not tried[tguid] then
                    tried[tguid]=true
                    if type(alt.instance)=='table' then alt.instance.actor_generation=own.instance.actor_generation end
                    local evs=buildEvents(alt)
                    if evs then return evs end
                end
            end
        end)
        if okAlt and altEvents then events=altEvents end
    end
    if not events then return false end
    E.observationNext[key]=os.time()+60;E.observationCount=E.observationCount+1
    E.pending=E.pending+1;local finished=false
    local function done()
        if finished then return end;finished=true;E.pending=E.pending-1
        -- No HTTP response grants authority or submits a native mailbox.
    end
    local ok,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/dungeon-encounters/observations',
        {boot_id=boot,events=events},nil,done)
    if not ok or not queued then done();return false end
    if type(Q.snapshots)=='table' then
        local untilNext=os.time()
        for _,e in ipairs(events)do
            Q.snapshots[boot..':'..e.soul_id..':'..e.actor_generation]=untilNext
        end
    end
    CreateLuaEvent(done,8000,1)
    return true
end
function E.observe_candidate(candidate,boot)
    local C,N,Q=AI_MMO.chat_runtime,AI_MMO.native_sessions,AI_MMO.continuous_quest_execution
    if not enabled() or not C or not N or not N.ready or N.boot_id~=boot or not Q
        or type(Q.dungeon_encounter_observation)~='function' or E.pending>=20 or E.claimCount>=12800
        or type(candidate)~='table' or not uuid(candidate.encounter_id) or E.claimSeen[candidate.encounter_id]
        or E.seen[candidate.encounter_id] or candidate.native_execution_observed~=false
        or not integer(candidate.expires_at_ms,9007199254740991) or candidate.expires_at_ms<=os.time()*1000
        or candidate.expires_at_ms-os.time()*1000>121000 or type(candidate.members)~='table' or #candidate.members~=5 then return false end
    -- Reject the complete roster before any GetPlayerByGUID/native read. A
    -- candidate is only a hint for five independent exact own observations.
    local souls,bodies={},{ }
    for _,m in ipairs(candidate.members)do
        local o=type(m)=='table' and m.observation;local own=type(o)=='table' and o.instance
        local D=AI_MMO.continuous_dungeon
        if type(m)~='table' or not integer(m.soul_id,9007199254740991) or souls[m.soul_id] or type(own)~='table'
            or not integer(own.character_guid,4294967295) or not selected[own.character_guid]
            or bodies[own.character_guid] or E.bodies[own.character_guid] or D and D.bodies and D.bodies[own.character_guid]
            or type(o.target)~='table' or type(o.target.guid)~='string' then return false end
        souls[m.soul_id]=true;bodies[own.character_guid]=true
    end
    local events={}
    for i,m in ipairs(candidate.members)do
        local expected=m.observation;local p=GetPlayerByGUID(expected.instance.character_guid)
        if not p or C.generation(p)~=expected.instance.actor_generation or AI_MMO.cached_playerbot_soul(p)~=m.soul_id then return false end
        local ok,row=pcall(function()
            if p:BindSoulDungeonEncounterActor(boot,C.generation(p))~=true then return end
            return Q.dungeon_encounter_observation(p,true,expected.target.guid)
        end)
        if not ok or not sameObservation(row,expected) then return false end
        local id=eventId();if not id then return false end
        local now=os.time()*1000
        events[i]={event_id=id,soul_id=m.soul_id,source={kind='native',identity='worldserver.quest',boot_id=boot},
            dedupe_key='encounter-readiness:'..id,kind='quest.snapshot',actor_soul_id=m.soul_id,
            actor_generation=C.generation(p),occurred_at_ms=now,observed_at_ms=now,audience='self',authority='observed',
            payload_version=1,payload={dungeon_encounter_observation=row}}
    end
    E.claimSeen[candidate.encounter_id]=true;E.claimCount=E.claimCount+1;E.pending=E.pending+1
    local finished=false
    local function done(status,raw)
        if finished then return end;finished=true;E.pending=E.pending-1
        if not enabled() or N.boot_id~=boot then return end
        local ok,t=pcall(AI_MMO.production_decode,raw)
        if status~=200 or not ok or type(t)~='table' or t.encounter_id~=candidate.encounter_id
            or t.expires_at_ms~=candidate.expires_at_ms then return end
        E.accept(t) -- no retained Player, caller consent, renewal or native win
    end
    local ok,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/dungeon-encounters/native-dispatch',
        {boot_id=boot,encounter_id=candidate.encounter_id,events=events},nil,done)
    if not ok or not queued then done(0,nil)end
    CreateLuaEvent(function()done(0,nil)end,8000,1)
    return true
end
local function pollCandidates()
    local N=AI_MMO.native_sessions
    if E.candidatePollPending or E.pending>0 or not enabled() or not N or not N.ready then return end
    local boot=N.boot_id;E.candidatePollPending=true;local finished=false
    local function done(status,raw)
        if finished then return end;finished=true;E.candidatePollPending=false
        local ok,r=pcall(AI_MMO.production_decode,raw)
        if status~=200 or not ok or type(r)~='table' or r.boot_id~=boot or type(r.candidates)~='table'
            or #r.candidates>10 or not enabled() or N.boot_id~=boot then return end
        for _,candidate in ipairs(r.candidates)do if E.observe_candidate(candidate,boot) then break end end
    end
    local ok,queued=pcall(AI_MMO.sidecar_get_async,'/soul/life/dungeon-encounters/candidates?boot_id='..boot,nil,done)
    if not ok or not queued then done(0,nil)end
    CreateLuaEvent(function()done(0,nil)end,8000,1)
end
local function poll()
    local N=AI_MMO.native_sessions
    if E.pollPending or not enabled() or not N or not N.ready then return end
    local boot=N.boot_id;E.pollPending=true;local finished=false
    local function done(status,raw)
        if finished then return end;finished=true;E.pollPending=false
        local ok,r=pcall(AI_MMO.production_decode,raw)
        if status~=200 or not ok or type(r)~='table' or r.boot_id~=boot or type(r.dispatches)~='table'
            or #r.dispatches>10 or not enabled() or N.boot_id~=boot then return end
        for _,t in ipairs(r.dispatches)do E.accept(t)end
    end
    local ok,queued=pcall(AI_MMO.sidecar_get_async,'/soul/life/dungeon-encounters/dispatches?boot_id='..boot,nil,done)
    if not ok or not queued then done(0,nil)end
    CreateLuaEvent(function()done(0,nil)end,8000,1)
end
local function motor(run,i,native)
    if (AI_MMO.HTTP_INFLIGHT or 0)>=6 then return end
    local m=run.members[i]
    local canCast=native.cast_ready==true and native.cast_spell_id~=34428
    local kind=canCast and 'cast' or native.approach_needed==true and 'approach' or 'melee'
    if os.getenv('AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED')~='1'
        or kind=='melee' and (m.role==4 or native.melee_ready~=true)
        or native.cast_action_pending==true or native.approach_action_pending==true or native.melee_action_pending==true
        or run.meleePending and run.meleePending[i] then return end
    local id=eventId();if not id then return end
    local request=input(run);request.owner_soul_id=m.soul_id;request.owner_lease_id=m.lease_id
    request.wire=m.wire;request.action_id=id
    if kind=='cast' then
        if not integer(native.cast_spell_id,4294967295) or native.cast_spell_id<1
            or type(native.cast_recipient_guid)~='string' or #native.cast_recipient_guid~=16
            or not native.cast_recipient_guid:match('^[0-9a-f]+$') or type(native.cast_heal)~='boolean'
            or (native.cast_heal and m.role~=4) or (not native.cast_heal and m.role==4) then stop(run);return end
        request.spell_id=native.cast_spell_id;request.recipient_guid=native.cast_recipient_guid;request.heal=native.cast_heal
    end
    run.meleePending=run.meleePending or {};run.meleePending[i]=true;local finished=false
    local function done(status,raw)
        if finished then return end;finished=true;run.meleePending[i]=nil
        if E.active[run.id]~=run then return end
        local ok,r=pcall(AI_MMO.production_decode,raw);local p=resolve(run,i)
        if not p or not enabled() or os.time()*1000>=run.expires then stop(run);return end
        if status~=200 or not ok or type(r)~='table' or r.action_id~=id or r.owner_lease_id~=m.lease_id
            or r.wire~=m.wire or r.native_execution_observed~=false
            or not integer(r.expires_at_ms,9007199254740991) or r.expires_at_ms<=os.time()*1000
            or r.expires_at_ms>run.expires or r.expires_at_ms-os.time()*1000>(kind=='cast' and 9500 or 3500)
            or kind=='cast' and (r.spell_id~=request.spell_id or r.recipient_guid~=request.recipient_guid or r.heal~=request.heal) then
            return
        end
        pcall(function()
            if kind=='cast' then return p:SubmitSoulDungeonCastAction(m.wire,id,r.expires_at_ms,r.spell_id,r.recipient_guid,r.heal)end
            if kind=='approach' then return p:SubmitSoulDungeonApproachAction(m.wire,id,r.expires_at_ms)end
            return p:SubmitSoulDungeonMeleeAction(m.wire,id,r.expires_at_ms)
        end)
    end
    local ok,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/dungeon-encounters/'..kind..'-action',request,nil,done)
    if not ok or not queued then done(0,nil)end
    CreateLuaEvent(function()done(0,nil)end,3000,1)
end
function E.drive()
    for id,run in pairs(E.retired)do
        local _,delivered=collectTerminals(run)
        if delivered==5 or os.time()>=run.retireAt then E.retired[id]=nil end
    end
    for _,run in pairs(E.active)do
        local boundary=collectTerminals(run)
        if boundary or not enabled() or os.time()*1000>=run.expires then stop(run)
        else
            local reserved,consumed,valid=0,0,true;local native={}
            for i,m in ipairs(run.members)do
                local p=resolve(run,i)
                local ok,r=pcall(function()return p and p:ReadSoulDungeonEncounter(m.lease_id)end)
                if not ok or type(r)~='table' or r.boot_id~=run.boot or r.encounter_id~=run.id or r.dispatch_id~=run.dispatch
                    or r.lease_id~=m.lease_id or r.character_guid~=m.character_guid or r.native_generation~=m.native_generation
                    or r.actor_generation~=m.actor_generation or r.expires_at_ms~=run.expires
                    or r.evidence_source~='native_encounter_owner_bridge' or r.gameplay_completion_observed~=false then valid=false;break end
                native[i]=r
                if r.phase=='native_reserved' then reserved=reserved+1
                elseif r.phase=='consumed' then consumed=consumed+1
                elseif r.phase~='submitted' and r.phase~='database_acknowledged' then valid=false;break end
            end
            if not valid then stop(run)
            elseif reserved==5 or (run.consumeSent and reserved>0) then
                run.consumeSent=run.consumeSent or {}
                for i=1,5 do if E.active[run.id]~=run then break end;if native[i].phase=='native_reserved' then consume(run,i) end end
            elseif consumed==5 then
                current(run)
                for i=1,5 do if E.active[run.id]~=run then break end;motor(run,i,native[i])end
            end
        end
    end
    if os.time()>=E.nextPoll then E.nextPoll=os.time()+5;poll();pollCandidates()end
end
if type(RegisterServerEvent)=='function' then
    RegisterServerEvent(13,function()
        if not next(E.active) and os.time()<E.nextDrive then return end;E.nextDrive=os.time()+1;E.drive()
    end)
end
