-- Bounded native cooperation policy: help with an already-held common quest.
-- Opt-in separately from observation. Never forces acceptance, master or follow.
local J={enabled=os.getenv('LIVING_WORLD_QUEST_COOPERATION_ENABLED')=='1',done=false}
AI_MMO.quest_commitments=J
local function uuid()
    local f=io.open('/proc/sys/kernel/random/uuid','r');if not f then return end
    local id=f:read('*l');f:close()
    if id and #id==36 and not id:find('[^0-9a-f%-]') then return id end
end
local function number(text,key)return tonumber((text or ''):match('"'..key..'"%s*:%s*(%d+)'))end
local function post(path,body,done)
    local finished,attempt,started=false,0,os.time()
    local function send()
        if finished then return end
        attempt=attempt+1;local settled=false
        local function finish(status,response)
            if finished or settled then return end;settled=true
            if status>=200 and status<300 then finished=true;done(true,response,status);return end
            -- Persistence retries keep the exact identity and payload. The
            -- caller still rejects duplicate dispatch/start acknowledgements.
            if (status==0 or status==429 or status>=500) and attempt<3 and os.time()-started<14 then
                CreateLuaEvent(send,1000,1);return
            end
            finished=true;done(false,response,status)
        end
        local ok,queued=pcall(AI_MMO.sidecar_post_async,path,body,nil,finish)
        if not ok or not queued then finish(0,nil) end
        CreateLuaEvent(function()finish(0,nil)end,5000,1)
    end
    send()
end
local function claim(id)
    -- UUID-only path, atomic persistent claim; never delete/rearm on restart.
    if type(id)~='string' or #id~=36 or id:find('[^0-9a-f%-]') then return false end
    local result=os.execute('mkdir -m 700 /azerothcore/env/dist/logs/ai-mmo-commitment-'..id..'.once 2>/dev/null')
    return result==true or result==0
end
function J.begin(input,candidate,response)
    if not J.enabled or J.done then return false end
    local C,P,N=AI_MMO.chat_runtime,AI_MMO.quest_pairing,AI_MMO.native_sessions
    local hash=AI_MMO.json_get_string(response,'terms_hash')
    if AI_MMO.json_get_string(response,'commitment_id')~=input.opportunity_id
        or AI_MMO.json_get_string(response,'state')~='proposed' or number(response,'version')~=0
        or not hash or #hash~=64 or hash:find('[^0-9a-f]') then return false end
    local deadline=number(response,'deadline_ms')
    if not deadline or deadline<=os.time()*1000 or deadline~=input.observed_ms+900000 then return false end
    J.done=true
    -- A distinct operator-provided UUID caps the entire trial across boots,
    -- before any acceptance/reservation. No automatic trial ID generation.
    if not claim(os.getenv('LIVING_WORLD_QUEST_TRIAL_ID')) then
        J.outcome='trial_claim_unavailable';return false
    end
    local version=0
    local function stop(reason)J.outcome=reason;print('[ai-mmo] quest_commitment outcome='..reason)end
    local function actors(grouped)
        if not J.enabled or not N.ready or N.boot_id~=input.boot_id or os.time()*1000>=deadline then return end
        local a,b=C.resolve(candidate.a),C.resolve(candidate.b)
        if not a or not b then return end
        local groupId=0
        if grouped then
            local g=a:GetGroup()
            if not g or g~=b:GetGroup() or g:GetMembersCount()~=2 or not g:IsLeader(a:GetGUID())
                or (candidate.rendezvous and not P.rendezvous_compatible(a,b))
                or (not candidate.rendezvous and not C.near(a,b,60)) then return end
            groupId=GetGUIDLow(g:GetGUID())
            if type(groupId)~='number' or groupId<=0 then return end
        else
            local fresh=P.inspect(a,b,{rendezvous=candidate.rendezvous})
            if not fresh or fresh.quest_id~=input.quest_id then return end
        end
        for _,p in ipairs({a,b}) do
            if grouped and (C.actor_kind(p)~='playerbot' or not p:IsInWorld()
                or p:GetQuestStatus(input.quest_id)~=3 or p:GetQuestRewardStatus(input.quest_id)) then return end
            local soul=AI_MMO.cached_playerbot_soul(p)
            local matched=false
            for _,m in ipairs(input.members) do
                if m.soul_id==soul and m.character_guid==p:GetGUIDLow() and m.generation==N.generation(p) and N.enrolled(soul) then matched=true end
            end
            if not matched then return end
        end
        return a,b,groupId
    end
    local function transition(kind,actor,done)
        local ok,a,b,groupId=pcall(actors,kind=='start')
        if not ok or not a then stop('actor_or_objective_changed');return end
        local event,op=uuid(),uuid();if not event or not op then stop('identity_unavailable');return end
        local members={}
        for _,p in ipairs({a,b}) do
            local soul=AI_MMO.cached_playerbot_soul(p)
            members[#members+1]={soul_id=soul,character_guid=p:GetGUIDLow(),generation=N.generation(p),
                team=candidate.rendezvous and p:GetTeam() or nil,
                is_bot=true,in_world=true,map=p:GetMapId(),instance=p:GetInstanceId(),phase=p:GetPhaseMask(),
                x=p:GetX(),y=p:GetY(),z=p:GetZ(),group_id=groupId,quest_status='incomplete',
                decision=kind=='accept' and soul==actor and 'accept' or 'none'}
        end
        local evidence={format='native-quest-commitment-v1',event_id=event,boot_id=input.boot_id,
            commitment_id=input.opportunity_id,terms_hash=hash,expected_version=version,actor_soul_id=actor,
            occurred_at_ms=os.time()*1000,quest_id=input.quest_id,kind=kind,members=members}
        post('/living-world/native/quest-evidence',evidence,function(saved,_,status)
            if not saved then stop('evidence_unconfirmed_status_'..tostring(tonumber(status) or 0));return end
            post('/living-world/commitments/transition',{operation_id=op,commitment_id=input.opportunity_id,
                expected_version=version,actor_soul_id=actor,evidence_id=event,action=kind},function(applied,result)
                local expected=kind=='start' and 'executing' or (kind=='dispatch' and 'indeterminate' or (version==0 and 'proposed' or 'accepted'))
                if not applied or number(result,'version')~=version+1
                    or AI_MMO.json_get_string(result,'state')~=expected
                    or not (result or ''):match('"duplicate"%s*:%s*false') then stop('transition_unconfirmed');return end
                version=version+1;done()
            end)
        end)
    end
    local first,second=input.members[1].soul_id,input.members[2].soul_id
    local function observeGroup()
        local finished,ticks=false,0
        CreateLuaEvent(function()
            if finished then return end
            ticks=ticks+1
            local ok,a=pcall(actors,true)
            if ok and a then
                finished=true
                transition('start',first,function()
                    stop('native_group_recorded')
                    if AI_MMO.quest_execution then AI_MMO.quest_execution.begin(input,candidate,hash,version,deadline) end
                end)
            elseif ticks>=24 then finished=true;stop('group_unconfirmed') end
        end,5000,24)
    end
    transition('accept',first,function()
        transition('accept',second,function()
            transition('dispatch',first,function()
                -- Only a fresh, nonduplicate dispatch acknowledgement reaches
                -- here. Claim before final revalidation/send; uncertainty sticks.
                if not claim(input.opportunity_id) then stop('send_claim_unavailable');return end
                local ok,a,b=pcall(actors)
                if not ok or not a then stop('dispatch_actor_changed');return end
                local sent,result=pcall(function()return a:GroupInvite(b)end)
                stop(sent and result==true and 'invite_queued' or 'invite_indeterminate')
                observeGroup()
            end)
        end)
    end)
    return true
end
