-- One explicit overdue reservation only. No quest-focus or invitation replay.
local trial=os.getenv('LIVING_WORLD_QUEST_ABANDON_TRIAL_ID') or ''
if #trial~=36 or trial:find('[^0-9a-f%-]') or os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1'
    or os.getenv('LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED')=='1' then return end
local busy,done,cursor=false,false,0
local function number(text,key)return tonumber((text or ''):match('"'..key..'"%s*:%s*(%d+)'))end
local function uuid()
    local f=io.open('/proc/sys/kernel/random/uuid','r');if not f then return end
    local id=f:read('*l');f:close()
    if id and #id==36 and not id:find('[^0-9a-f%-]') then return id end
end
local root='/azerothcore/env/dist/logs/'
local function unfocused()
    -- Only ENOENT is absence. Permissions/I/O failures must not authorize work.
    local exists=os.rename(root,root);if not exists then return false end
    local found,_,code=os.rename(root..'ai-mmo-quest-focus-'..trial..'.once',root..'ai-mmo-quest-focus-'..trial..'.once')
    return not found and code==2
end
local function post(path,body,callback)
    local finished=false
    local function finish(status,response)
        if finished then return end;finished=true;callback(status==200,response)
    end
    local ok,queued=pcall(AI_MMO.sidecar_post_async,path,body,nil,finish)
    if not ok or not queued then finish(0,nil) end
    CreateLuaEvent(function()finish(0,nil)end,10000,1)
end
local function abandon(body)
    local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
    if AI_MMO.json_get_string(body,'commitment_id')~=trial or AI_MMO.json_get_string(body,'boot_id')~=N.boot_id
        or not body:match('"abandonment_authorized"%s*:%s*true') or not unfocused() then return end
    -- This trial never resumes an ambiguous prior removal. Retain reservation.
    if AI_MMO.json_get_string(body,'state')~='executing' then return end
    local version,quest,gid=number(body,'version'),number(body,'quest_id'),number(body,'group_id')
    local deadline=number(body,'deadline_ms');local hash=AI_MMO.json_get_string(body,'terms_hash')
    if not version or not quest or not gid or gid<=0 or not deadline or os.time()*1000<deadline or not hash then return end
    local captures={}
    for _,prefix in ipairs({'first','second'}) do
        local guid=number(body,prefix..'_guid')
        for _,p in ipairs(GetPlayersInWorld() or {}) do
            if p:GetGUIDLow()==guid then captures[#captures+1]={ref=C.capture(p),soul=number(body,prefix..'_soul'),generation=number(body,prefix..'_generation')} end
        end
    end
    if #captures~=2 then return end
    local boot=N.boot_id
    local function snapshot(released)
        if not N.ready or N.boot_id~=boot or not unfocused() then return end
        local members,players={},{}
        for _,actor in ipairs(captures) do
            local p=C.resolve(actor.ref)
            if not p or C.actor_kind(p)~='playerbot' or not p:IsInWorld() or not p:IsAlive() or p:IsInCombat()
                or AI_MMO.cached_playerbot_soul(p)~=actor.soul or not N.enrolled(actor.soul) or N.generation(p)~=actor.generation
                or p:GetGroupInvite() then return end
            local group=p:GetGroup()
            if released then if group then return end
            elseif not group or GetGUIDLow(group:GetGUID())~=gid or group:GetMembersCount()~=2 then return end
            local status=p:GetQuestRewardStatus(quest) and 'rewarded' or (p:GetQuestStatus(quest)==1 and 'complete' or (p:GetQuestStatus(quest)==3 and 'incomplete' or 'absent'))
            -- Never classify already-completed work as timeout failure.
            if status~='incomplete' then return end
            players[#players+1]=p
            members[#members+1]={soul_id=actor.soul,character_guid=p:GetGUIDLow(),generation=actor.generation,is_bot=true,in_world=true,
                map=p:GetMapId(),instance=p:GetInstanceId(),phase=p:GetPhaseMask(),x=p:GetX(),y=p:GetY(),z=p:GetZ(),
                group_id=released and 0 or gid,pending_group_invite=false,quest_status=status,decision='none'}
        end
        return members,players
    end
    local function record(kind,members,callback)
        local event,op=uuid(),uuid();if not event or not op then return end
        local evidence={format='native-quest-commitment-v1',event_id=event,boot_id=boot,commitment_id=trial,terms_hash=hash,
            expected_version=version,actor_soul_id=members[1].soul_id,occurred_at_ms=os.time()*1000,quest_id=quest,kind=kind,members=members}
        if kind=='fail' then evidence.resolution={reason='overdue_unfocused_group_released',original_group_id=gid,focus_never_dispatched=true} end
        post('/living-world/native/quest-evidence',evidence,function(saved)
            if not saved then return end
            post('/living-world/commitments/transition',{operation_id=op,commitment_id=trial,expected_version=version,
                actor_soul_id=members[1].soul_id,evidence_id=event,action=kind},function(applied,response)
                if not applied or number(response,'version')~=version+1 or AI_MMO.json_get_string(response,'state')~=(kind=='fail' and 'failed' or 'indeterminate') then return end
                version=version+1;callback()
            end)
        end)
    end
    local ok,members=pcall(snapshot,false);if not ok or not members then return end
    done=true
    local claimed=os.execute('mkdir -m 700 '..root..'ai-mmo-quest-abandon-'..trial..'.once 2>/dev/null')
    if claimed~=true and claimed~=0 then return end
    record('uncertain',members,function()
        local valid,current,players=pcall(snapshot,false);if not valid or not current then return end
        -- Prepared in durable storage before native mutation. No retry on doubt.
        local removed=pcall(function()players[1]:RemoveFromGroup()end)
        if not removed then return end
        CreateLuaEvent(function()
            local verified,released=pcall(snapshot,true);if not verified or not released then return end
            record('fail',released,function()print('[ai-mmo] quest_abandonment outcome=settled_failed')end)
        end,1000,1)
    end)
end
CreateLuaEvent(function()
    local N=AI_MMO.native_sessions
    if busy or done or not N or not N.ready then return end
    local players=GetPlayersInWorld() or {};local n=math.min(#players,AI_MMO.chat_runtime.MAX_PLAYERS)
    for i=1,math.min(n,32) do
        cursor=cursor%n+1;local soul=AI_MMO.cached_playerbot_soul(players[cursor])
        if soul and N.enrolled(soul) then
            busy=true;local finished=false
            local function finish(status,body)
                if finished then return end;finished=true;busy=false
                if status==200 then pcall(abandon,body or '') end
            end
            local ok,queued=pcall(AI_MMO.sidecar_request_async,'GET','/living-world/native/quest-recovery?boot_id='..N.boot_id..'&soul_id='..soul,nil,nil,finish)
            if not ok or not queued then finish(0,nil) end
            CreateLuaEvent(function()finish(0,nil)end,10000,1)
            return
        end
    end
end,5000,0)
