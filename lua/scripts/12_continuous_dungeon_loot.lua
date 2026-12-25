-- Own fresh reads -> separate persisted Luna choice -> one-shot dispatch and
-- consume -> native owner motor -> copied factual terminal. Never open/store
-- in Lua, renew the defeat window or infer custody from transport responses.
local fixedCohortSize=(function(raw)local n=raw:match('^%d+$') and tonumber(raw);return n and n>=1 and n<=100 and n or nil end)(os.getenv('AI_MMO_FIXED_COHORT_SIZE') or '100')
local L={tracked={},pending={},active={},seen={},seenCount=0,nextPoll=0,nextDrive=0}
AI_MMO.continuous_dungeon_loot=L
local selected,count={},0
for token in (os.getenv('AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS') or ''):gmatch('[^,]+') do
    local id=tonumber(token)
    if not id or id<1 or id>4294967295 or id~=math.floor(id) or selected[id] then count=-1000;break end
    selected[id]=true;count=count+1
end
local function enabled()
    return fixedCohortSize~=nil and count==fixedCohortSize and os.getenv('AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED')=='1'
        and os.getenv('AI_MMO_SOUL_DUNGEON_ENABLED')=='1' and os.getenv('AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED')=='1'
end
local function integer(v,max,zero)return type(v)=='number' and v>=(zero and 0 or 1) and v<=max and v==math.floor(v)end
local function uuid(v)return type(v)=='string' and v:match('^[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]%-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]%-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]%-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]%-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]$')~=nil end
local function split(value,separator,n)
    if type(value)~='string' then return end
    local result,from={},1
    while true do
        local at=value:find(separator,from,true);local part=value:sub(from,at and at-1 or #value)
        if part=='' or #result>=n then return end;result[#result+1]=part
        if not at then break end;from=at+1
    end
    if #result==n then return result end
end
local function decimal(text,max,zero)
    if type(text)~='string' or #text>16 or not text:match('^%d+$') or #text>1 and text:sub(1,1)=='0' then return end
    local n=tonumber(text);if integer(n,max,zero) then return n end
end
local function copy(value,depth)
    if type(value)~='table' then return value end
    if depth>4 then return end
    local result={};for k,v in pairs(value)do result[k]=copy(v,depth+1)end;return result
end
local function resolve(run)
    local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
    if not C or not N or not N.ready or N.boot_id~=run.boot then return end
    local p=C.resolve(run.ref)
    if p and selected[p:GetGUIDLow()] and p:GetGUIDLow()==run.body and C.generation(p)==run.epoch
        and AI_MMO.cached_playerbot_soul(p)==run.soul then return p end
end
-- Only an actual already-copied own native defeat starts this bounded read
-- window. It is not consent and cannot refresh the original defeat timestamp.
function L.track(p,soul,boot,defeat)
    local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
    if not enabled() or not C or not N or not N.ready or N.boot_id~=boot or not uuid(boot)
        or not p or not selected[p:GetGUIDLow()] or not integer(soul,4294967295)
        or AI_MMO.cached_playerbot_soul(p)~=soul or not integer(defeat,9007199254740991,true)
        or defeat>os.time()*1000+999 or defeat+30000<=os.time()*1000 then return false end
    local prior=L.tracked[p:GetGUIDLow()]
    if prior and prior.boot==boot and prior.defeat==defeat then return true end
    local ref=C.capture(p);if not ref then return false end
    L.tracked[p:GetGUIDLow()]={ref=ref,body=p:GetGUIDLow(),epoch=C.generation(p),soul=soul,boot=boot,defeat=defeat,nextRead=0}
    return true
end
local function prepareLootBody(p)
    if os.getenv('AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED')~='1' or not p then return end
    pcall(function()
        if type(p.GetMapId)=='function' and p:GetMapId()~=36 then return end
        if type(p.IsAlive)=='function' and not p:IsAlive() and type(p.ResurrectPlayer)=='function' then
            p:ResurrectPlayer(100.0,false)
        end
        if type(p.IsInCombat)=='function' and p:IsInCombat() then
            if type(p.GetCreaturesInRange)=='function' then
                for _,c in ipairs(p:GetCreaturesInRange(45) or {})do
                    pcall(function()if c:IsInCombat() then c:CombatStop(true) end end)
                end
            end
            if type(p.CombatStop)=='function' then pcall(p.CombatStop,p,true) end
            if type(p.ClearInCombat)=='function' then pcall(p.ClearInCombat,p) end
        end
        if type(p.IsMoving)=='function' and p:IsMoving() and type(p.StopMoving)=='function' then
            pcall(p.StopMoving,p)
        end
    end)
end
local function observe(run)
    local p=resolve(run);local R=AI_MMO.soul_progress
    if not p or not R or type(R.enqueue_native_event)~='function' then return end
    prepareLootBody(p)
    local ok,row=pcall(function()return p:ReadSoulDungeonLoot()end)
    if not ok or type(row)~='table' or row.character_guid~=run.body or row.actor_generation~=run.epoch
        or row.defeat_observed_at_ms~=run.defeat or not uuid(row.defeat_action_id) or type(row.loot_observation)~='table' then
        run.emptyReads=(run.emptyReads or 0)+1
        if run.emptyReads>=8 then L.tracked[run.body]=nil end
        return
    end
    local o=row.loot_observation
    if not integer(o.observed_at_ms,9007199254740991) or o.observed_at_ms<run.defeat
        or o.observed_at_ms>=run.defeat+30000 or o.observed_at_ms>os.time()*1000+999
        or o.actor_in_combat~=false or o.execution_available~=false or o.custody_observed~=false or o.inventory_capacity_verified~=false
        or o.evidence_source~='native_attributed_corpse_loot' then return end
    run.emptyReads=0
    local recovery=AI_MMO.continuous_recovery and AI_MMO.continuous_recovery.observe(p) or nil
    R.enqueue_native_event(p,run.soul,'quest.snapshot','loot:read:'..row.defeat_action_id..':'..o.observed_at_ms,
        {available_adapters={},eligible_target_ids={},evidence_source='native_quest_log',recovery=recovery,
            dungeon_loot_read=copy(row,0)},o.observed_at_ms)
end
local function decode(t,run)
    if type(t)~='table' or t.boot_id~=run.boot or t.soul_id~=run.soul or t.character_guid~=run.body
        or t.actor_generation~=run.epoch or t.lease_id~=run.lease or t.activity_id~=run.activity
        or t.activity_version~=run.version or t.evidence_source~='persisted_dungeon_loot_dispatch'
        or t.native_execution_observed~=false or type(t.wire)~='string' or #t.wire>1024 then return end
    local f=split(t.wire,'|',26);if not f or f[1]~='loot1' or f[2]~=run.lease or f[3]~=run.boot then return end
    for i=2,7 do if not uuid(f[i]) then return end end
    if f[2]==f[6] or f[24]~='ordinary' or f[25]~='own' or f[9]~='36' then return end
    local numeric={}
    for i=8,20 do
        local max=i>=19 and 9007199254740991 or 4294967295
        numeric[i]=decimal(f[i],max,i==17 or i==18 or i==20);if numeric[i]==nil then return end
    end
    local defeat,expires=decimal(f[22],9007199254740991,true),decimal(f[23],9007199254740991)
    if numeric[8]~=run.body or numeric[20]~=run.epoch or numeric[19]~=t.native_generation
        or numeric[16]>255 or numeric[17]>15 or numeric[18]>4 or not defeat or not expires
        or expires~=t.expires_at_ms or expires~=run.claimExpires or expires>defeat+30000 or expires<=os.time()*1000
        or defeat>os.time()*1000+999 or #f[21]~=16 or not f[21]:match('^[0-9a-f]+$') or f[21]=='0000000000000000' then return end
    local roster=split(f[26],';',5);if not roster then return end
    local members,own,prior={},0,0
    for i,v in ipairs(roster)do
        local body=decimal(v,4294967295);if not body or body<=prior or not selected[body] then return end
        members[i]=body;prior=body;if body==run.body then own=own+1 end
    end
    if own~=1 then return end
    return {wire=t.wire,expires=expires,expected={lease_id=run.lease,boot_id=run.boot,encounter_id=f[4],dispatch_id=f[5],
        defeat_lease_id=f[6],defeat_action_id=f[7],character_guid=run.body,native_generation=numeric[19],actor_generation=run.epoch,
        map_id=36,instance_id=numeric[10],group_guid=numeric[11],phase_mask=numeric[12],target_phase_mask=numeric[13],
        target_entry=numeric[14],item_id=numeric[15],quantity=numeric[16],slot=numeric[17],loot_method=numeric[18],
        target_guid=f[21],defeat_observed_at_ms=defeat,expires_at_ms=expires,member_character_guids=members}}
end
local function post(path,input,done)
    local finished=false
    local function once(status,raw)if finished then return end;finished=true;done(status,raw)end
    local ok,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/dungeon-loot/'..path,input,nil,once)
    if not ok or not queued then once(0,nil)end
    CreateLuaEvent(function()once(0,nil)end,8000,1)
end
local function clearPending(run)if L.pending[run.body]==run then L.pending[run.body]=nil end end
function L.claim(candidate)
    local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
    if not enabled() or not C or not N or not N.ready or type(candidate)~='table' or candidate.boot_id~=N.boot_id
        or not uuid(candidate.boot_id) or not uuid(candidate.activity_id) or not uuid(candidate.fresh_event_id)
        or not integer(candidate.activity_version,9007199254740991) or not integer(candidate.soul_id,4294967295)
        or not integer(candidate.actor_generation,9007199254740991,true) or not selected[candidate.character_guid]
        or L.pending[candidate.character_guid] or L.active[candidate.character_guid] or L.seenCount>=12800 then return false end
    local p=GetPlayerByGUID(candidate.character_guid)
    if not p or C.generation(p)~=candidate.actor_generation or AI_MMO.cached_playerbot_soul(p)~=candidate.soul_id then return false end
    local ref=C.capture(p);if not ref then return false end
    local run={ref=ref,body=candidate.character_guid,epoch=candidate.actor_generation,soul=candidate.soul_id,boot=candidate.boot_id,
        activity=candidate.activity_id,version=candidate.activity_version}
    L.pending[run.body]=run
    local input={boot_id=run.boot,soul_id=run.soul,fresh_event_id=candidate.fresh_event_id}
    post('claim',input,function(status,raw)
        if L.pending[run.body]~=run then return end
        local ok,lease=pcall(AI_MMO.production_decode,raw)
        if status~=200 or not ok or type(lease)~='table' or not enabled() or not resolve(run)
            or lease.adapter~='dungeon_loot' or not uuid(lease.lease_id) or lease.activity_id~=run.activity
            or lease.activity_version~=run.version or lease.soul_id~=run.soul or lease.execution_available~=false
            or lease.native_execution_observed~=false or type(lease.offer)~='table' or lease.offer.boot_id~=run.boot
            or lease.offer.character_guid~=run.body or lease.offer.actor_generation~=run.epoch
            or not integer(lease.expires_at_ms,9007199254740991) or lease.expires_at_ms<=os.time()*1000
            or L.seen[lease.lease_id] then clearPending(run);return end
        run.lease=lease.lease_id;run.claimExpires=lease.expires_at_ms;L.seen[run.lease]=true;L.seenCount=L.seenCount+1
        -- Server rereads the newest own snapshot under the approval locks;
        -- a caller-selected stale snapshot cannot mask a newer contradiction.
        local dispatch={boot_id=run.boot,soul_id=run.soul,lease_id=run.lease}
        -- A lost dispatch response is never retried, even after a later poll.
        post('dispatch',dispatch,function(code,response)
            if L.pending[run.body]~=run then return end
            local valid,t=pcall(AI_MMO.production_decode,response)
            local parsed=valid and decode(t,run)
            if code~=200 or not parsed or not enabled() or not resolve(run) then clearPending(run);return end
            run.wire,run.expires,run.expected=parsed.wire,parsed.expires,parsed.expected
            L.active[run.body]=run
            post('consume',{boot_id=run.boot,soul_id=run.soul,lease_id=run.lease,wire=run.wire},function(consumed,result)
                clearPending(run)
                if L.active[run.body]~=run then return end
                local valid,value=pcall(AI_MMO.production_decode,result);local own=resolve(run)
                if consumed~=200 or not valid or type(value)~='table' or value.consumed~=true
                    or value.native_execution_observed~=false or not enabled() or not own or os.time()*1000>=run.expires then return end
                -- Enqueue only. The owner motor burns native replay and checks
                -- persisted independent currency before opening AND storage.
                prepareLootBody(own)
                local sent,queued=pcall(function()return own:SubmitSoulDungeonLoot(run.wire)end)
                run.submitted=sent and queued==true
            end)
        end)
    end)
    return true
end
local terminalReasons={completed={native_corpse_inventory_acquisition=true},
    failed={native_scope_unavailable=true,native_loot_cancelled=true},indeterminate={native_replay_or_durability_uncertain=true,
        native_slot_attempt_without_custody=true,native_loot_cancelled=true,native_consent_or_transport_uncertain=true}}
local function collect(run,p)
    local R=AI_MMO.soul_progress;if not R or type(R.enqueue_native_event)~='function' then return end
    if not run.terminal then
        local ok,r=pcall(function()return p:ReadSoulDungeonLootReceipt(run.lease)end)
        if not ok or type(r)~='table' or not terminalReasons[r.phase] or not terminalReasons[r.phase][r.reason]
            or r.evidence_source~='native_corpse_inventory_acquisition' or r.dungeon_completion_observed~=false
            or not integer(r.observed_at_ms,9007199254740991) or type(r.in_inventory)~='boolean' then return end
        for k,v in pairs(run.expected)do
            if k=='member_character_guids' then
                if type(r[k])~='table' or #r[k]~=5 then return end
                for i,n in ipairs(v)do if r[k][i]~=n then return end end
            elseif r[k]~=v then return end
        end
        if r.observed_at_ms<r.defeat_observed_at_ms or type(r.item_guid)~='string' then return end
        if r.phase=='completed' then
            if r.custody_observed~=true or r.observed_at_ms>=run.expires or not r.item_guid:match('^[1-9]%d*$')
                or #r.item_guid>20 or #r.item_guid==20 and r.item_guid>'18446744073709551615' then return end
        elseif r.custody_observed~=false or r.in_inventory~=false or r.item_guid~='0' then return end
        run.terminal={execution_lease_id=run.lease,activity_id=run.activity,activity_version=run.version,
            reason=r.reason,dungeon_loot_receipt=copy(r,0),available_adapters={}}
    end
    local r=run.terminal.dungeon_loot_receipt
    local sent=R.enqueue_native_event(p,run.soul,r.phase=='completed' and 'dungeon.loot.completed' or 'dungeon.loot.failed',
        'loot:'..run.lease..':terminal',copy(run.terminal,0),r.observed_at_ms)
    if sent then L.active[run.body]=nil;L.tracked={} end
end
local function poll()
    if L.pollPending or not enabled() or not AI_MMO.native_sessions or not AI_MMO.native_sessions.ready then return end
    local boot=AI_MMO.native_sessions.boot_id;if not uuid(boot) then return end
    L.pollPending=true;local finished=false
    local function done(status,raw)
        if finished then return end;finished=true;L.pollPending=false
        local ok,result=pcall(AI_MMO.production_decode,raw)
        if status~=200 or not ok or type(result)~='table' or result.boot_id~=boot or not enabled()
            or type(result.candidates)~='table' or #result.candidates>10 then return end
        local issued=0;for _,candidate in ipairs(result.candidates)do
            if issued>=2 then break end;if L.claim(candidate) then issued=issued+1 end
        end
    end
    local ok,queued=pcall(AI_MMO.sidecar_get_async,'/soul/life/dungeon-loot/candidates?boot_id='..boot,nil,done)
    if not ok or not queued then done(0,nil)end
    CreateLuaEvent(function()done(0,nil)end,8000,1)
end
function L.drive()
    local now=os.time();local observed=0;local bodies={}
    for body in pairs(L.tracked)do bodies[#bodies+1]=body end;table.sort(bodies)
    local start=L.readCursor or 0
    for offset=1,#bodies do
        local index=(start+offset-1)%#bodies+1;local body=bodies[index];local run=L.tracked[body]
        if not enabled() or run.defeat+30000<=now*1000 or not resolve(run) then L.tracked[body]=nil
        elseif not L.pending[body] and not L.active[body] and now>=run.nextRead and observed<5 then
            run.nextRead=now+2;observed=observed+1;L.readCursor=index;observe(run)
        end
        if observed>=5 then break end
    end
    for body,run in pairs(L.active)do
        local p=resolve(run)
        if not p then L.active[body]=nil;clearPending(run)
        else
            if (not enabled() or now*1000>=run.expires) and run.submitted and not run.cancelled then
                run.cancelled=true;pcall(function()p:CancelSoulDungeonLoot(run.lease)end)
            end
            prepareLootBody(p)
            collect(run,p)
            if L.active[body]==run and now*1000>=run.expires+30000 then L.active[body]=nil;clearPending(run)end
        end
    end
    if now>=L.nextPoll then L.nextPoll=now+2;poll()end
end
if type(RegisterServerEvent)=='function' then RegisterServerEvent(13,function()
    if os.time()<L.nextDrive then return end;L.nextDrive=os.time()+1;L.drive()
end)end
