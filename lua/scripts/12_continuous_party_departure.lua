-- One independently approved self-departure. Native arrival is not inferred from HTTP or group rows.
local P={active={},pending={},attempted={}}
AI_MMO.continuous_party_departure=P
local function enabled()return os.getenv('AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED')=='1'
    and os.getenv('AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED')=='1' end
local function uuid(v)return type(v)=='string' and v:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$')~=nil end
local function same(a,b)
    if type(a)~='table' or type(b)~='table' then return false end
    for _,key in ipairs({'boot_id','soul_id','character_guid','actor_generation','native_generation','group_guid',
        'map_id','instance_id','phase_mask','member_count','lfg_party','deserter_possible'}) do
        if a[key]~=b[key] then return false end
    end
    local at,bt=a.travel,b.travel
    if type(at)~='table' or type(bt)~='table' then return at==bt end
    for _,key in ipairs({'map_id','instance_id','x','y','z','orientation','method'}) do if at[key]~=bt[key] then return false end end
    return true
end
function P.observe(player,soul,boot)
    if not enabled() or not player or not AI_MMO.chat_runtime or not AI_MMO.native_sessions or AI_MMO.native_sessions.boot_id~=boot then return end
    local ok,row=pcall(function()return player:ReadSoulPartyDepartureObservation()end)
    if not ok or type(row)~='table' or row.execution_available~=true or
        row.evidence_source~='native_party_departure_opportunity' or row.character_guid~=player:GetGUIDLow() then return end
    row.soul_id=soul;row.boot_id=boot;row.actor_generation=AI_MMO.chat_runtime.generation(player);row.observed_at_ms=os.time()*1000
    return row
end
function P.claim(player,soul,boot)
    local C=AI_MMO.chat_runtime;local ref=C and C.capture(player)
    if not enabled() or not ref or P.pending[ref.guid] or P.active[ref.guid] then return false end
    local mapped=AI_MMO.cached_playerbot_soul(player)
    if mapped~=soul then
        if mapped~=nil or type(AI_MMO.find_playerbot_soul_async)~='function' then return false end
        P.pending[ref.guid]=true;local finished=false;local originalGeneration=C.generation(player)
        local function hydrated(resolved)
            if finished then return end;finished=true;P.pending[ref.guid]=nil
            local current=C.resolve(ref)
            if resolved==soul and current and AI_MMO.native_sessions.boot_id==boot and C.generation(current)==originalGeneration
                and AI_MMO.cached_playerbot_soul(current)==soul then P.claim(current,soul,boot) end
        end
        local ok,queued=pcall(AI_MMO.find_playerbot_soul_async,player,hydrated)
        if not ok or not queued then hydrated(nil) end
        CreateLuaEvent(function()hydrated(nil)end,8000,1)
        return ok and queued or false
    end
    local origin=P.observe(player,soul,boot);if not origin then return false end
    P.pending[ref.guid]=true;local finished=false
    local function claimed(status,raw)
        if finished then return end;finished=true;P.pending[ref.guid]=nil
        local ok,lease=pcall(AI_MMO.production_decode,raw)
        if status~=200 or not ok or type(lease)~='table' or lease.adapter~='leave_party' or not uuid(lease.lease_id)
            or not uuid(lease.activity_id) or type(lease.activity_version)~='number' or lease.activity_version<1
            or lease.target_id~=origin.group_guid or type(lease.expires_at_ms)~='number' or
            lease.expires_at_ms<=os.time()*1000 or lease.expires_at_ms>os.time()*1000+31000 or P.attempted[lease.lease_id] then return end
        P.attempted[lease.lease_id]=true
        lease.ref=ref;lease.origin=origin;lease.soul_id=soul;lease.boot=boot;P.active[ref.guid]=lease
        -- Lua's epoch clock is whole seconds; the native and SQL gates retain the exact 30,000ms limit.
        -- An immediate rejection must not be timestamped before the precise SQL lease issuance.
        lease.minimum_failure_ms=os.time()*1000+1000
        local current=C.resolve(ref)
        if not current or AI_MMO.native_sessions.boot_id~=boot or AI_MMO.cached_playerbot_soul(current)~=soul then
            P.active[ref.guid]=nil;return -- Durable restart/generation reconciliation owns the indeterminate lease.
        end
        local fresh=P.observe(current,soul,boot)
        if not same(origin,fresh) then lease.failed='native_scope_changed';return end
        local dispatched=false
        local function authorized(status,raw)
            if dispatched then return end;dispatched=true
            local ok,ack=pcall(AI_MMO.production_decode,raw)
            if status~=200 or not ok or type(ack)~='table' or ack.lease_id~=lease.lease_id or ack.activity_id~=lease.activity_id
                or ack.activity_version~=lease.activity_version or ack.adapter~='leave_party' or ack.target_id~=lease.target_id
                or ack.expires_at_ms~=lease.expires_at_ms then lease.failed='native_dispatch_unobserved';return end
            local actor=C.resolve(ref)
            if not actor or AI_MMO.native_sessions.boot_id~=boot or AI_MMO.cached_playerbot_soul(actor)~=soul then P.active[ref.guid]=nil;return end
            local latest=P.observe(actor,soul,boot)
            if not same(origin,latest) then lease.failed='native_scope_changed';return end
            local t=origin.travel
            local sent,result=pcall(function()return actor:ExecuteSoulPartyDeparture(lease.lease_id,boot,origin.group_guid,
                origin.native_generation,lease.expires_at_ms,origin.map_id,origin.instance_id,origin.phase_mask,origin.member_count,
                type(t)=='table',t and t.map_id or 0,t and t.x or 0,t and t.y or 0,t and t.z or 0,t and t.orientation or 0)end)
            lease.issued=sent and result==true
            if not lease.issued then lease.failed='native_dispatch_rejected' end
        end
        local queuedOk,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/party-departures/dispatch',{
            lease_id=lease.lease_id,soul_id=soul,boot_id=boot,character_guid=ref.guid,
            actor_generation=origin.actor_generation,party_departure=fresh},nil,authorized)
        if not queuedOk or not queued then authorized(0,nil) end
        CreateLuaEvent(function()authorized(0,nil)end,8000,1)
    end
    local ok,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/party-departures/claim',{
        soul_id=soul,boot_id=boot,character_guid=ref.guid,actor_generation=origin.actor_generation,party_departure=origin},nil,claimed)
    if not ok or not queued then claimed(0,nil) end
    CreateLuaEvent(function()claimed(0,nil)end,8000,1)
    return true
end
function P.drive()
    local C,N,R=AI_MMO.chat_runtime,AI_MMO.native_sessions,AI_MMO.soul_progress
    if not C or not N or not R then return end
    for guid,lease in pairs(P.active) do
        local actor=C.resolve(lease.ref)
        if N.boot_id~=lease.boot then P.active[guid]=nil
        elseif not actor then
            -- A normal far teleport briefly removes the same body from world.
            -- Retain only its finite receipt lookup, never dispatch through a stale object.
            if os.time()*1000>=lease.expires_at_ms+30000 then P.active[guid]=nil end
        elseif AI_MMO.cached_playerbot_soul(actor)~=lease.soul_id
            or C.generation(actor)~=lease.origin.actor_generation then P.active[guid]=nil
        else
            local ok,receipt=pcall(function()return actor:ReadSoulPartyDepartureReceipt(lease.lease_id)end)
            if not ok or type(receipt)~='table' or receipt.lease_id~=lease.lease_id or receipt.boot_id~=lease.boot
                or receipt.native_generation~=lease.origin.native_generation then receipt=nil end
            local completed=lease.issued and receipt and receipt.phase=='completed' and receipt.own_membership_removed==true
                and receipt.peers_retained==true
            -- Preserve a real pre-expiry receipt's millisecond time in the durable outbox.
            local terminalTime=completed and receipt.departed_at_ms or nil
            if completed or (os.time()*1000>=lease.minimum_failure_ms and
                (lease.failed or receipt and receipt.phase=='failed' or os.time()*1000>=lease.expires_at_ms)) then
                local reason=lease.failed or (receipt and receipt.phase=='failed' and 'native_departure_unconfirmed') or 'native_deadline_expired'
                local queued=R.enqueue_native_event(actor,lease.soul_id,completed and 'party.departed' or 'party.departure.failed',
                    'party-departure:'..lease.lease_id..':terminal',{
                    execution_lease_id=lease.lease_id,activity_id=lease.activity_id,activity_version=lease.activity_version,
                    group_guid=lease.origin.group_guid,party_departure_receipt=completed and receipt or nil,
                    reason=completed and 'native_self_departure' or reason,eligible_target_ids={},available_adapters={}},terminalTime)
                if queued then P.active[guid]=nil end
            end
        end
    end
end
