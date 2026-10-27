-- Model-owned instance recovery. Observation never chooses an action.
local R={active={},attempted={},pending={}}
AI_MMO.continuous_recovery=R
if os.getenv('AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED')~='1' then return end
local function uuid(v)
    return type(v)=='string' and v:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$')~=nil
end
function R.observe(player)
    local ok,state=pcall(function()return player:ReadSoulRecovery()end)
    if ok and type(state)=='table' and AI_MMO.chat_runtime then
        state.generation=AI_MMO.chat_runtime.generation(player)
        return state
    end
end
function R.claim(player,soul,boot,adapter)
    adapter=adapter or 'return_home'
    local walking=adapter=='leave_instance'
    local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
    local state=R.observe(player)
    if not state or (walking and not state.exit) or (not walking and not state.can_return_home) then return false end
    local ref=C.capture(player)
    if not ref or R.pending[ref.guid] or R.active[ref.guid] then return false end
    -- The durable candidate does not authorize a mismapped body.
    if AI_MMO.cached_playerbot_soul(player)~=soul then
        if type(AI_MMO.find_playerbot_soul_async)=='function' then
            AI_MMO.find_playerbot_soul_async(player,function()end)
        end
        return false
    end
    R.pending[ref.guid]=true
    local finished=false
    local function done(status,raw)
        if finished then return end;finished=true;R.pending[ref.guid]=nil
        local ok,lease=pcall(AI_MMO.production_decode,raw)
        if status~=200 or not ok or type(lease)~='table' or lease.adapter~=adapter
            or not uuid(lease.lease_id) or not uuid(lease.activity_id)
            or type(lease.activity_version)~='number' or lease.activity_version<1
            or lease.target_id~=state.instance_id or type(lease.expires_at_ms)~='number'
            or lease.expires_at_ms<=os.time()*1000 or lease.expires_at_ms>os.time()*1000+(walking and 301000 or 61000)
            or R.attempted[lease.lease_id] then return end
        R.attempted[lease.lease_id]=true
        local current=C.resolve(ref)
        if not current or N.boot_id~=boot or AI_MMO.cached_playerbot_soul(current)~=soul then return end
        local latest=R.observe(current)
        if not latest or latest.generation~=state.generation or latest.native_generation~=state.native_generation then return end
        -- Keep failed dispatches too: report a terminal failure, never reissue.
        lease.soul_id=soul;lease.ref=ref;lease.origin=state;lease.boot=boot
        R.active[ref.guid]=lease
        if latest.instance_id~=state.instance_id or latest.map_id~=state.map_id
            or latest.home_map_id~=state.home_map_id
            or (walking and (not latest.exit or latest.exit.trigger_id~=state.exit.trigger_id
                or latest.exit.destination_map_id~=state.exit.destination_map_id))
            or (not walking and not latest.can_return_home) then
            lease.failed='native_state_changed';return
        end
        local sent,result=pcall(function()
            if walking then return current:ExecuteSoulExit(lease.lease_id,state.map_id,state.instance_id,
                state.native_generation,lease.expires_at_ms,state.exit.trigger_id) end
            return current:ExecuteSoulRecovery(lease.lease_id,state.map_id,state.instance_id,
                state.native_generation,lease.expires_at_ms)
        end)
        lease.issued=sent and result==true
        if not lease.issued then lease.failed='native_use_rejected' end
    end
    local ok,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/quest-executions/claim',{
        soul_id=soul,boot_id=boot,character_guid=ref.guid,actor_generation=state.generation,
        recovery=state,recovery_adapter=adapter},nil,done)
    if not ok or not queued then done(0,nil) end
    CreateLuaEvent(function()done(0,nil)end,8000,1)
    return true
end
function R.drive()
    local C,N,P=AI_MMO.chat_runtime,AI_MMO.native_sessions,AI_MMO.soul_progress
    if not C or not N or not P then return end
    for guid,lease in pairs(R.active) do
        local player=C.resolve(lease.ref)
        local state=player and R.observe(player)
        if N.boot_id~=lease.boot or not state or state.generation~=lease.origin.generation
            or state.native_generation~=lease.origin.native_generation then
            -- Restart/disconnect is indeterminate, never a successful recovery.
            R.active[guid]=nil
        else
            local walking=lease.adapter=='leave_instance'
            local receipt=state.exit_receipt
            if walking and receipt and receipt.lease_id==lease.lease_id and receipt.phase=='failed' then
                lease.failed='native_exit_failed'
            end
            local arrived=walking and receipt and receipt.lease_id==lease.lease_id and receipt.phase=='completed'
                and receipt.trigger_id==lease.origin.exit.trigger_id and state.map_id==lease.origin.exit.destination_map_id
            local completed=lease.issued and not lease.failed and not state.in_dungeon and state.instance_id==0
                and not state.grouped and (walking and arrived or not walking and state.at_home and state.map_id==lease.origin.home_map_id)
            if completed or lease.failed or os.time()*1000>=lease.expires_at_ms then
                local kind=completed and 'recovery.completed' or 'recovery.failed'
                local queued=P.enqueue_native_event(player,lease.soul_id,kind,'recovery:'..lease.lease_id..':terminal',{
                    execution_lease_id=lease.lease_id,activity_id=lease.activity_id,activity_version=lease.activity_version,
                    origin_instance_id=lease.origin.instance_id,origin_map_id=lease.origin.map_id,recovery=state,recovery_adapter=lease.adapter,
                    outcome=completed and 'completed' or 'failed',reason=completed and (walking and 'native_exit_arrival' or 'native_home_arrival')
                        or lease.failed or 'arrival_not_observed',available_adapters={},eligible_target_ids={},
                    evidence_source=walking and 'native_instance_exit' or 'native_hearthstone_recovery'})
                if queued then R.active[guid]=nil end
            end
        end
    end
end
