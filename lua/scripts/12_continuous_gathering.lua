-- One model-approved resource, one finite native lease, real inventory receipt.
local G={active={},pending={},attempted={}}
AI_MMO.continuous_gathering=G
local selected={}
local configured=os.getenv('AI_MMO_SOUL_GATHERING_GUIDS') or ''
local valid,n=configured~='',0
for term in (configured..','):gmatch('(.-),') do
    local guid=term:match('^%d+$') and tonumber(term) or nil
    n=n+1
    if not guid or guid<1 or guid>4294967295 or selected[guid] or n>100 then valid=false;break end
    selected[guid]=true
end
if not valid then selected={} end
function G.allowed_actor(player)
    return os.getenv('AI_MMO_SOUL_GATHERING_ENABLED')=='1' and selected[player:GetGUIDLow()]==true
end
if os.getenv('AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED')~='1' or os.getenv('AI_MMO_SOUL_GATHERING_ENABLED')~='1' then return end
local function uuid(v)return type(v)=='string' and v:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$')~=nil end
local function node(player,origin)
    for index,object in ipairs(player:GetGameObjectsInRange(80) or {}) do
        if index>20 then break end
        local ok,row=pcall(function()return player:ReadSoulGatheringObservation(object)end)
        if ok and type(row)=='table' and row.execution_available==true and row.spawn_id==origin.spawn_id then
            local same=true
            for _,key in ipairs({'node_guid','entry','map_id','phase_mask','actor_phase_mask','native_generation','skill_id','spell_id','required_skill'}) do
                if row[key]~=origin[key] then same=false end
            end
            if same then return object,row end
        end
    end
end
function G.claim(player,soul,boot,target)
    if not G.allowed_actor(player) then return false end
    local C=AI_MMO.chat_runtime
    local ref=C and C.capture(player)
    if not ref or G.pending[ref.guid] or G.active[ref.guid] or AI_MMO.cached_playerbot_soul(player)~=soul then return false end
    local E=AI_MMO.continuous_quest_execution
    local observations=E and E.gathering_observations(player,true) or {}
    local origin
    for _,row in ipairs(observations) do if row.execution_available==true and row.spawn_id==target then origin=row;break end end
    if not origin then return false end
    G.pending[ref.guid]=true
    local finished=false
    local function done(status,raw)
        if finished then return end;finished=true;G.pending[ref.guid]=nil
        local ok,lease=pcall(AI_MMO.production_decode,raw)
        if status~=200 or not ok or type(lease)~='table' or lease.adapter~='gather' or not uuid(lease.lease_id)
            or not uuid(lease.activity_id) or type(lease.activity_version)~='number' or lease.activity_version<1
            or lease.target_id~=origin.spawn_id or type(lease.expires_at_ms)~='number'
            or lease.expires_at_ms<=os.time()*1000 or lease.expires_at_ms>os.time()*1000+121000 or G.attempted[lease.lease_id] then return end
        G.attempted[lease.lease_id]=true
        local current=C.resolve(ref)
        if not current or not G.allowed_actor(current) or AI_MMO.native_sessions.boot_id~=boot or AI_MMO.cached_playerbot_soul(current)~=soul then return end
        lease.ref=ref;lease.boot=boot;lease.origin=origin;lease.soul_id=soul
        G.active[ref.guid]=lease
        local object=node(current,origin)
        local sent,result=pcall(function()
            if not object then return false end
            return current:ExecuteSoulGathering(lease.lease_id,object,origin.native_generation,lease.expires_at_ms,
                origin.map_id,origin.actor_phase_mask,origin.spawn_id,origin.entry,origin.skill_id,origin.spell_id,origin.phase_mask)
        end)
        lease.issued=sent and result==true
        if not lease.issued then lease.failed='native_admission_unobserved' end
    end
    local ok,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/quest-executions/claim',{
        soul_id=soul,boot_id=boot,character_guid=ref.guid,actor_generation=C.generation(player),gathering=origin},nil,done)
    if not ok or not queued then done(0,nil) end
    CreateLuaEvent(function()done(0,nil)end,8000,1)
    return true
end
function G.revoke(row)
    if type(row)~='table' or not uuid(row.lease_id) or type(row.gathering)~='table' then return false end
    local C=AI_MMO.chat_runtime
    local player=GetPlayerByGUID(row.character_guid)
    if not player or AI_MMO.cached_playerbot_soul(player)~=row.soul_id or C.generation(player)~=row.actor_generation then return false end
    -- Stops only the exact native owner. Never clears another plan or replay.
    local ok,result=pcall(function()return player:RevokeSoulGathering(row.lease_id,row.gathering.native_generation)end)
    return ok and result==true
end
function G.drive()
    local C,N,P=AI_MMO.chat_runtime,AI_MMO.native_sessions,AI_MMO.soul_progress
    if not C or not N or not P then return end
    for guid,lease in pairs(G.active) do
        local player=C.resolve(lease.ref)
        if not player or N.boot_id~=lease.boot or AI_MMO.cached_playerbot_soul(player)~=lease.soul_id then
            G.active[guid]=nil -- Durable boot/generation reconciliation owns indeterminate attempts.
        else
            local ok,receipt=pcall(function()return player:ReadSoulGatheringReceipt(lease.lease_id)end)
            if not ok or type(receipt)~='table' or receipt.native_generation~=lease.origin.native_generation then receipt=nil end
            local completed=receipt and receipt.phase=='completed' and type(receipt.acquired)=='table' and #receipt.acquired>0
            if completed or lease.failed or (receipt and receipt.phase=='failed') or os.time()*1000>=lease.expires_at_ms then
                local queued=P.enqueue_native_event(player,lease.soul_id,completed and 'gathering.completed' or 'gathering.failed',
                    'gathering:'..lease.lease_id..':terminal',{
                    execution_lease_id=lease.lease_id,activity_id=lease.activity_id,activity_version=lease.activity_version,
                    resource_spawn_id=lease.origin.spawn_id,gathering_receipt=receipt,
                    native_admission_status=receipt and 'admitted' or 'unobserved',
                    reason=receipt and receipt.reason or lease.failed or 'native_admission_unobserved',
                    evidence_source=receipt and receipt.evidence_source or 'native_execution_admission_observation',
                    available_adapters={},eligible_target_ids={}})
                if queued then G.active[guid]=nil end
            end
        end
    end
end
function G.observe_active(player)
    local C=AI_MMO.chat_runtime
    local ref=C and C.capture(player)
    local lease=ref and G.active[ref.guid]
    if not lease then return end
    local ok,receipt=pcall(function()return player:ReadSoulGatheringReceipt(lease.lease_id)end)
    if ok and type(receipt)=='table' then return receipt end
end
if type(CreateLuaEvent)=='function' then CreateLuaEvent(function()pcall(G.drive)end,1000,0) end
if type(RegisterServerEvent)=='function' then
    local nextDrive=0
    RegisterServerEvent(13,function()local now=os.time();if now>=nextDrive then nextDrive=now+1;pcall(G.drive)end end)
end
