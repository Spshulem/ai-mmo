-- Poll soul-approved quest plans and hand one exact quest to Playerbots.
-- Playerbots owns movement/combat mechanics; it never chooses the objective.
local E={active={},attempted={},pending=false}
AI_MMO.continuous_quest_execution=E

local function integer(value,minimum,maximum)
    return type(value)=='number' and value%1==0 and value>=minimum and value<=maximum
end
local function uuid(value)
    return type(value)=='string' and value:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$')~=nil
end
local function resolve(soul)
    local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
    for _,player in ipairs(GetPlayersInWorld() or {}) do
        if AI_MMO.cached_playerbot_soul(player)==soul and C.actor_kind(player)=='playerbot'
            and AI_MMO.is_playerbot_session(player) and player:IsInWorld() then return player end
    end
end

function E.decorate_completion(guid,quest,payload)
    local lease=E.active[guid]
    if not lease or lease.target_id~=quest then return false end
    payload.execution_lease_id=lease.lease_id
    payload.activity_id=lease.activity_id
    payload.activity_version=lease.activity_version
    E.active[guid]=nil
    return true
end

local function claim(player,soul,boot)
    local N=AI_MMO.native_sessions
    local generation=N.generation(player)
    local request={soul_id=soul,boot_id=boot,character_guid=player:GetGUIDLow(),actor_generation=generation}
    local finished=false
    local function done(status,raw)
        if finished then return end;finished=true
        local decoded,lease=pcall(AI_MMO.production_decode,raw)
        if status~=200 or not decoded or type(lease)~='table' or not uuid(lease.lease_id)
            or not uuid(lease.activity_id) or lease.adapter~='quest'
            or not integer(lease.activity_version,1,9007199254740991)
            or not integer(lease.target_id,1,4294967295) or not integer(lease.expires_at_ms,1,9007199254740991)
            or N.boot_id~=boot or N.generation(player)~=generation or AI_MMO.cached_playerbot_soul(player)~=soul
            or os.time()*1000>=lease.expires_at_ms or E.attempted[lease.lease_id] then return end
        E.attempted[lease.lease_id]=true
        E.active[player:GetGUIDLow()]={lease_id=lease.lease_id,activity_id=lease.activity_id,
            activity_version=lease.activity_version,target_id=lease.target_id,expires_at_ms=lease.expires_at_ms}
        local sent=pcall(function()
            if player:IsInCombat() or not player:IsAlive() or player:InBattleground() or player:GetMap():IsDungeon() then error('protected actor') end
            player:Whisper('nc +new rpg',0,player)
            player:Whisper('rpg do quest '..lease.target_id..' @'..lease.lease_id,0,player)
        end)
        if not sent then E.active[player:GetGUIDLow()]=nil end
    end
    local ok,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/quest-executions/claim',request,nil,done)
    if not ok or not queued then done(0,nil) end
    CreateLuaEvent(function()done(0,nil)end,8000,1)
end

local function poll()
    local N=AI_MMO.native_sessions
    if E.pending or not N or not N.ready or type(N.boot_id)~='string'
        or type(AI_MMO.production_decode)~='function' then return end
    local boot=N.boot_id;E.pending=true;local finished=false
    local function done(status,raw)
        if finished then return end;finished=true;E.pending=false
        local decoded,result=pcall(AI_MMO.production_decode,raw)
        if status~=200 or not decoded or type(result)~='table' or result.boot_id~=boot
            or N.boot_id~=boot or type(result.candidates)~='table' or #result.candidates>20 then return end
        for _,candidate in ipairs(result.candidates) do
            if type(candidate)=='table' and integer(candidate.soul_id,1,4294967295) then
                local player=resolve(candidate.soul_id)
                if player then claim(player,candidate.soul_id,boot);return end
            end
        end
    end
    local ok,queued=pcall(AI_MMO.sidecar_request_async,'GET','/soul/life/quest-executions/candidates?boot_id='..boot,nil,nil,done)
    if not ok or not queued then done(0,nil) end
    CreateLuaEvent(function()done(0,nil)end,8000,1)
end

if type(CreateLuaEvent)=='function' then CreateLuaEvent(poll,5000,0) end
