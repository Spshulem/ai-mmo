-- Exact opt-in trial: persisted intent -> self-directed cancellation -> stored ack.
-- Group removal requires a separate explicit opt-in; quest focus never replays.
local trial=os.getenv('LIVING_WORLD_QUEST_CANCELLATION_TRIAL_ID') or ''
if #trial~=36 or trial:find('[^0-9a-f%-]') or os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1' then return end
local busy,done,cursor=false,false,0
local releaseEnabled=os.getenv('LIVING_WORLD_QUEST_RELEASE_TRIAL_ENABLED')=='1'
local function number(text,key)return tonumber((text or ''):match('"'..key..'"%s*:%s*(%d+)'))end
local function uuid()
    local f=io.open('/proc/sys/kernel/random/uuid','r');if not f then return end
    local id=f:read('*l');f:close()
    if id and #id==36 and not id:find('[^0-9a-f%-]') then return id end
end
local function outcome(value)print('[ai-mmo] quest_cancellation outcome='..value)end
local function post(path,body,callback)
    local finished=false
    local function finish(status,response)
        if finished then return end;finished=true;callback(status==200,response or '')
    end
    local ok,queued=pcall(AI_MMO.sidecar_post_async,path,body,nil,finish)
    if not ok or not queued then finish(0,nil) end
    CreateLuaEvent(function()finish(0,nil)end,10000,1)
end
local function reconcile(body)
    local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
    if AI_MMO.json_get_string(body,'commitment_id')~=trial or AI_MMO.json_get_string(body,'boot_id')~=N.boot_id
        or AI_MMO.json_get_string(body,'state')~='indeterminate' then return end
    local version,quest,gid,deadline=number(body,'version'),number(body,'quest_id'),number(body,'group_id'),number(body,'deadline_ms')
    if not version or not quest or not gid or gid<=0 or not deadline or os.time()*1000<deadline then return end
    local boot=N.boot_id;local actors={};local acknowledgements={};local releaseNotBefore,releaseWaits=0,0;local releaseStarted=false
    local hash=AI_MMO.json_get_string(body,'terms_hash')
    if releaseEnabled and (not hash or #hash~=64 or hash:find('[^0-9a-f]')) then return end
    for _,prefix in ipairs({'first','second'}) do
        local soul,guid,generation=number(body,prefix..'_soul'),number(body,prefix..'_guid'),number(body,prefix..'_generation')
        if not soul or not guid or not generation then return end
        for _,p in ipairs(GetPlayersInWorld() or {}) do
            if p:GetGUIDLow()==guid then actors[#actors+1]={soul=soul,guid=guid,generation=generation,ref=C.capture(p)} end
        end
    end
    if #actors~=2 or actors[1].soul==actors[2].soul or actors[1].guid==actors[2].guid then return end
    local function current(released)
        if not N.ready or N.boot_id~=boot then return end
        local players={}
        for _,a in ipairs(actors) do
            local p=C.resolve(a.ref)
            if not p or C.actor_kind(p)~='playerbot' or not p:IsInWorld() or not p:IsAlive() or p:IsInCombat()
                or AI_MMO.cached_playerbot_soul(p)~=a.soul or not N.enrolled(a.soul) or N.generation(p)~=a.generation
                or p:GetGroupInvite() then return end
            local group=p:GetGroup()
            if released then if group then return end
            elseif not group or GetGUIDLow(group:GetGUID())~=gid or group:GetMembersCount()~=2 then return end
            players[#players+1]=p
        end
        return players
    end
    if not current() then return end
    done=true
    local claimed=os.execute('mkdir -m 700 /azerothcore/env/dist/logs/ai-mmo-quest-cancellation-'..trial..'.once 2>/dev/null')
    if claimed~=true and claimed~=0 then outcome('claim_unavailable');return end
    local function release()
        if releaseStarted then return end
        if not releaseEnabled then outcome('acknowledgements_recorded_reservations_held');return end
        if os.time()*1000<releaseNotBefore then
            releaseWaits=releaseWaits+1
            if releaseWaits>5 then outcome('release_clock_unconfirmed');return end
            CreateLuaEvent(release,1000,1);return
        end
        releaseStarted=true
        local function evidence(released,kind,event)
            local players=current(released);if not players then return end
            local members={}
            for i,p in ipairs(players) do
                if p:GetQuestRewardStatus(quest) or p:GetQuestStatus(quest)~=3 then return end
                members[#members+1]={soul_id=actors[i].soul,character_guid=actors[i].guid,generation=actors[i].generation,
                    is_bot=true,in_world=true,team=p:GetTeam(),map=p:GetMapId(),instance=p:GetInstanceId(),phase=p:GetPhaseMask(),
                    x=p:GetX(),y=p:GetY(),z=p:GetZ(),group_id=released and 0 or gid,pending_group_invite=false,
                    quest_status='incomplete',decision='none'}
            end
            return {format='native-quest-commitment-v1',event_id=event,boot_id=boot,commitment_id=trial,terms_hash=hash,
                expected_version=version,actor_soul_id=actors[1].soul,occurred_at_ms=os.time()*1000,quest_id=quest,kind=kind,members=members},players
        end
        local preparation,terminal,operation=uuid(),uuid(),uuid()
        if not preparation or not terminal or not operation then outcome('release_identity_unavailable');return end
        local before=evidence(false,'uncertain',preparation);if not before then outcome('release_protected');return end
        post('/living-world/native/quest-evidence',before,function(saved)
            if not saved then outcome('release_preparation_unconfirmed');return end
            local fresh,players=evidence(false,'uncertain',preparation);if not fresh then outcome('release_protected');return end
            local removed=pcall(function()players[1]:RemoveFromGroup()end)
            if not removed then outcome('release_indeterminate');return end
            local observed=false
            CreateLuaEvent(function()
                if observed then return end;observed=true
                local after=evidence(true,'fail',terminal);if not after then outcome('release_unconfirmed');return end
                after.resolution={reason='cancelled_owned_group_released',original_group_id=gid,
                    acknowledgement_ids=acknowledgements,release_preparation_id=preparation}
                post('/living-world/native/quest-evidence',after,function(recorded)
                    if not recorded then outcome('release_evidence_unconfirmed');return end
                    post('/living-world/commitments/transition',{operation_id=operation,commitment_id=trial,expected_version=version,
                        actor_soul_id=actors[1].soul,evidence_id=terminal,action='fail'},function(applied,response)
                        if applied and AI_MMO.json_get_string(response,'state')=='failed' and number(response,'version')==version+1 then
                            outcome('settled_failed')
                        else outcome('settlement_unconfirmed') end
                    end)
                end)
            end,1000,1)
        end)
    end
    local function cancel(index)
        local a=actors[index];if not a then release();return end
        if not current() then outcome('actors_changed');return end
        local operation,ack=uuid(),uuid();if not operation or not ack then outcome('identity_unavailable');return end
        local request={cancellation_id=operation,commitment_id=trial,boot_id=boot,soul_id=a.soul,expected_version=version}
        post('/living-world/native/quest-cancellation-intent',request,function(issued,response)
            if not issued or not response:match('"command_authorized"%s*:%s*true') then outcome('intent_unconfirmed');return end
            local fields={'cancellation_id','commitment_id','boot_id'}
            for _,key in ipairs(fields) do if AI_MMO.json_get_string(response,key)~=request[key] then outcome('intent_changed');return end end
            for key,value in pairs({expected_version=version,soul_id=a.soul,character_guid=a.guid,generation=a.generation,quest_id=quest,group_id=gid}) do
                if number(response,key)~=value then outcome('intent_changed');return end
            end
            local issuedMs,expires=number(response,'issued_ms'),number(response,'expires_ms');local now=os.time()*1000
            -- os.time has whole-second resolution; native expiry remains exact.
            if not issuedMs or not expires or expires<=issuedMs or expires-issuedMs>30000 or now+999<issuedMs or now>=expires then outcome('intent_expired');return end
            local players=current();if not players then outcome('actors_changed');return end
            local parts={'rpg do quest cancel',operation,trial,boot}
            for _,value in ipairs({version,a.soul,a.guid,a.generation,quest,gid,issuedMs,expires}) do parts[#parts+1]=string.format('%.0f',value) end
            local command=table.concat(parts,' ')
            local sent=pcall(function()players[index]:Whisper(command,0,players[index])end)
            if not sent then outcome('send_indeterminate');return end
            local attempts,polling,finished=0,false,false
            CreateLuaEvent(function()
                if finished or polling then return end
                if not current() or os.time()*1000>=expires then finished=true;outcome('acknowledgement_expired');return end
                attempts=attempts+1;polling=true
                post('/living-world/native/quest-cancellation-ack',{acknowledgement_id=ack,cancellation_id=operation,
                    commitment_id=trial,boot_id=boot,soul_id=a.soul,expected_version=version},function(saved,answer)
                    polling=false
                    if saved and answer:match('"acknowledged"%s*:%s*true') then
                        local observed=number(answer,'observed_ms')
                        if not observed or observed<=0 or observed>os.time()*1000+999 then finished=true;outcome('acknowledgement_clock_changed');return end
                        releaseNotBefore=math.max(releaseNotBefore,observed)
                        finished=true;acknowledgements[#acknowledgements+1]=ack;cancel(index+1)
                    elseif attempts>=10 then finished=true;outcome('acknowledgement_unconfirmed') end
                end)
            end,1000,30)
        end)
    end
    cancel(1)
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
                if status==200 then pcall(reconcile,body or '') end
            end
            local ok,queued=pcall(AI_MMO.sidecar_request_async,'GET','/living-world/native/quest-recovery?boot_id='..N.boot_id..'&soul_id='..soul,nil,nil,finish)
            if not ok or not queued then finish(0,nil) end
            CreateLuaEvent(function()finish(0,nil)end,10000,1)
            return
        end
    end
end,5000,0)
