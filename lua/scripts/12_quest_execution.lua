-- One-pair quest-focus trial. Native credit is observed, never granted.
local E={enabled=os.getenv('LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED')=='1',done=false}
AI_MMO.quest_execution=E
local function uuid()
    local f=io.open('/proc/sys/kernel/random/uuid','r');if not f then return end
    local id=f:read('*l');f:close()
    if id and #id==36 and not id:find('[^0-9a-f%-]') then return id end
end
local function post(path,body,done)
    local finished,attempt,started=false,0,os.time()
    local function send()
        if finished then return end
        attempt=attempt+1;local settled=false
        local function finish(status,response)
            if finished or settled then return end;settled=true
            if status>=200 and status<300 then finished=true;done(true,response);return end
            -- Only retry transport/service failures. Keep the identical evidence
            -- or operation identity; never mint new terms or replay commands.
            if (status==0 or status==429 or status>=500) and attempt<3 and os.time()-started<14 then
                CreateLuaEvent(send,1000,1);return
            end
            finished=true;done(false,response)
        end
        local ok,queued=pcall(AI_MMO.sidecar_post_async,path,body,nil,finish)
        if not ok or not queued then finish(0,nil) end
        CreateLuaEvent(function()finish(0,nil)end,5000,1)
    end
    send()
end
function E.begin(input,candidate,hash,version,deadline,options)
    options=options or {}
    local observeOnly=options.observation_only==true
    local resume=options.resume==true
    if resume and (observeOnly or os.getenv('LIVING_WORLD_QUEST_RESUME_TRIAL_ID')~=input.opportunity_id) then return false end
    if (not E.enabled and not observeOnly) or (observeOnly and E.observationDone) or (not observeOnly and E.done) then return false end
    if not observeOnly and (not AI_MMO.quest_focus_catalog or not AI_MMO.quest_focus_catalog.supported(input.quest_id)) then return false end
    local id=input.opportunity_id
    if type(id)~='string' or #id~=36 or id:find('[^0-9a-f%-]')
        or type(input.quest_id)~='number' or input.quest_id<=0 or input.quest_id%1~=0 or input.quest_id>2147483647 then return false end
    if not observeOnly then E.done=true end
    local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
    local function outcome(value)E.outcome=value;print('[ai-mmo] quest_execution outcome='..value)end
    -- Query once per trial, numeric ID only. Missing native catalog fails closed.
    local ok,entries=pcall(function()
        local row=WorldDBQuery('SELECT RequiredNpcOrGo1,RequiredNpcOrGo2,RequiredNpcOrGo3,RequiredNpcOrGo4 FROM quest_template WHERE ID='..input.quest_id)
        if not row then return nil end
        local result,seen={},{}
        for i=0,3 do local entry=row:GetInt32(i);if entry~=0 and not seen[entry] then result[#result+1]=entry;seen[entry]=true end end
        return result
    end)
    if not ok or not entries or #entries==0 then outcome('catalog_or_counters_unavailable');return false end
    local function snapshot(reconcileOnly)
        if (not E.enabled and not observeOnly) or not N.ready or N.boot_id~=input.boot_id
            or (not observeOnly and not reconcileOnly and os.time()*1000>=deadline) then return end
        local a,b=C.resolve(candidate.a),C.resolve(candidate.b)
        if not a or not b then return end
        local g=a:GetGroup()
        local remote=input.rendezvous=='quest_objective'
        if not g or g~=b:GetGroup() or g:GetMembersCount()~=2 or not g:IsLeader(a:GetGUID())
            or (remote and not AI_MMO.quest_pairing.rendezvous_compatible(a,b))
            or (not remote and not C.near(a,b,60)) then return end
        local gid=GetGUIDLow(g:GetGUID());if type(gid)~='number' or gid<=0 then return end
        if (observeOnly or resume) and gid~=options.group_id then return end
        local members={}
        for _,p in ipairs({a,b}) do
            if resume and (p:GetGroupInvite() or p:InBattleground() or p:InBattlegroundQueue() or p:IsUsingLfg() or p:GetMap():IsDungeon()) then return end
            local soul=AI_MMO.cached_playerbot_soul(p);local owned=false
            for _,m in ipairs(input.members) do
                if soul==m.soul_id and p:GetGUIDLow()==m.character_guid and N.generation(p)==m.generation and N.enrolled(soul) then owned=true end
            end
            if not owned or C.actor_kind(p)~='playerbot' or not p:IsInWorld() then return end
            local status=p:GetQuestRewardStatus(input.quest_id) and 'rewarded' or (p:GetQuestStatus(input.quest_id)==1 and 'complete' or (p:GetQuestStatus(input.quest_id)==3 and 'incomplete' or 'absent'))
            if status=='absent' and not observeOnly then return end
            local counts={}
            for _,entry in ipairs(entries) do counts[#counts+1]={entry=entry,count=p:GetReqKillOrCastCurrentCount(input.quest_id,entry)} end
            members[#members+1]={soul_id=soul,character_guid=p:GetGUIDLow(),generation=N.generation(p),is_bot=true,in_world=true,
                team=remote and p:GetTeam() or nil,
                map=p:GetMapId(),instance=p:GetInstanceId(),phase=p:GetPhaseMask(),x=p:GetX(),y=p:GetY(),z=p:GetZ(),
                group_id=gid,quest_status=status,decision='none',objective_counts=counts}
        end
        return members,a,b
    end
    local function record(members,done,kind,failed)
        kind=kind or 'progress'
        local event,op=uuid(),uuid();if not event or not op then outcome('identity_unavailable');if failed then failed() end;return end
        post('/living-world/native/quest-evidence',{format='native-quest-commitment-v1',event_id=event,boot_id=input.boot_id,
            commitment_id=id,terms_hash=hash,expected_version=version,actor_soul_id=members[1].soul_id,
            occurred_at_ms=os.time()*1000,quest_id=input.quest_id,kind=kind,members=members},function(saved)
            if not saved then outcome('progress_unconfirmed');if failed then failed() end;return end
            post('/living-world/commitments/transition',{operation_id=op,commitment_id=id,expected_version=version,
                actor_soul_id=members[1].soul_id,evidence_id=event,action=kind},function(applied,response)
                local expected=kind=='fulfill' and 'fulfilled' or (kind=='uncertain' and 'indeterminate' or 'executing')
                if not applied or (kind=='resume' and not (response or ''):match('"duplicate"%s*:%s*false')) or AI_MMO.json_get_string(response,'state')~=expected
                    or tonumber((response or ''):match('"version"%s*:%s*(%d+)'))~=version+1 then outcome('progress_unconfirmed');if failed then failed() end;return end
                version=version+1;done()
            end)
        end)
    end
    local function monitor()
        local busy,finished,ticks=false,false,0
        local maxTicks=observeOnly and 10 or math.max(1,math.min(28,math.floor((deadline-os.time()*1000)/30000)))
        -- Game timers may advance slowly under realm load. Do not interpret
        -- ten delayed callbacks as a fresh five-minute observation lease.
        local windowEnds=observeOnly and (os.time()*1000+300000) or deadline
        local function windowEnded()return ticks>=maxTicks or os.time()*1000>=windowEnds end
        local function exhausted(reason)
            finished=true
            -- The original execution lease is not restored by observing it.
            -- Refresh identities/group/credit after the last HTTP round trip;
            -- retain reservations for reconciliation, never retry commands.
            local valid,latest=pcall(snapshot,true)
            if not valid or not latest then outcome('recovery_reconciliation_unconfirmed');return end
            record(latest,function()outcome(observeOnly and 'recovery_requires_reconciliation' or 'execution_requires_reconciliation')end,'uncertain')
        end
        CreateLuaEvent(function()
            if busy or finished then return end
            ticks=ticks+1
            if os.time()*1000>=windowEnds then exhausted('deadline_reached');return end
            local good,observed=pcall(snapshot)
            if not good or not observed then finished=true;outcome('actor_group_or_deadline_changed');return end
            if observeOnly and (observed[1].quest_status=='absent' or observed[2].quest_status=='absent') then
                exhausted('quest_no_longer_present');return
            end
            busy=true
            record(observed,function()
                busy=false
                if observed[1].quest_status~='incomplete' and observed[2].quest_status~='incomplete' then
                    -- Refresh after the progress round trip; never reuse stale
                    -- completion credit as current terminal evidence.
                    local valid,latest,a,b=pcall(snapshot)
                    if not valid or not latest or latest[1].quest_status=='incomplete' or latest[2].quest_status=='incomplete' then
                        finished=true;outcome('completion_changed');return
                    end
                    if not C.near(a,b,60) then
                        if windowEnded() then exhausted('rendezvous_not_observed') end
                        return
                    end
                    finished=true
                    record(latest,function()outcome('shared_credit_fulfilled_contribution_uncertified')end,'fulfill')
                elseif windowEnded() then exhausted('progress_window_ended') end
            end,'progress',function()
                busy=false;finished=true;outcome('progress_requires_reconciliation')
            end)
        end,30000,maxTicks)
    end
    local valid,baseline=pcall(snapshot)
    if not valid or not baseline then outcome('actor_or_group_changed');return false end
    -- No observation was dispatched before this point. A transient missing
    -- actor/group must not consume the entire boot's recovery slot. Claim it
    -- before the first asynchronous write; uncertain writes remain one-shot.
    if observeOnly then E.observationDone=true end
    if observeOnly and (baseline[1].quest_status=='absent' or baseline[2].quest_status=='absent') then
        record(baseline,function()outcome('recovery_quest_absent_requires_reconciliation')end,'uncertain')
        return true
    end
    record(baseline,function()
        if observeOnly then outcome('observation_resumed_no_commands');monitor();return end
        -- Persist baseline before the command, then claim commands across boots.
        local claim=resume and ('ai-mmo-quest-resume-'..id..'-'..input.boot_id) or ('ai-mmo-quest-focus-'..id)
        local claimed=os.execute('mkdir -m 700 /azerothcore/env/dist/logs/'..claim..'.once 2>/dev/null')
        if claimed~=true and claimed~=0 then outcome('focus_claim_unavailable');return end
        local current,members,a,b=pcall(snapshot)
        if not current or not members then outcome('actor_or_group_changed');return end
        local sent=pcall(function()
            for _,p in ipairs({a,b}) do
                if p:IsInCombat() or not p:IsAlive() then error('protected actor') end
            end
            for _,p in ipairs({a,b}) do
                p:Whisper('nc +new rpg',0,p)
                local activityTrial=os.getenv('LIVING_WORLD_QUEST_ACTIVITY_TRIAL_ID')
                if not resume and type(activityTrial)=='string' and #activityTrial==36
                    and not activityTrial:find('[^0-9a-f%-]') and activityTrial==os.getenv('LIVING_WORLD_QUEST_TRIAL_ID') then
                    p:Whisper('rpg do quest activity '..id..' '..input.quest_id..' '..members[1].group_id..' '..string.format('%.0f',deadline),0,p)
                else
                    p:Whisper('rpg do quest '..input.quest_id..' @'..id,0,p)
                end
            end
        end)
        outcome(sent and 'focus_sent_unacknowledged' or 'focus_indeterminate');monitor()
    end,resume and 'resume' or 'progress')
    return true
end
