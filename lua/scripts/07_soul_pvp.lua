-- Bounded, independently chosen Warsong participation. No global refill toggle,
-- generated chat, synthetic opponents, rewards, or deletion of trial evidence.
local P={pending=0,jobs={},active={},cooldown={},recoveryCooldown={},reconciledBoot={},sequence=0,cursor=0}
AI_MMO.soul_pvp=P
local Chat=AI_MMO.chat_runtime
local cohort={}
local function idle_snapshot(p)
    if type(p.ReadSoulWarsongIdle)=='function' then return p:ReadSoulWarsongIdle() end
    -- Older native images can only supply the stronger readiness-gated proof.
    -- This compatibility path never substitutes cached state for native idle.
    return p:ReadSoulWarsongOpportunity()
end
local function claim_deadline(body,job,now)
    if type(body)~='string' then return nil end
    local raw=body:match('"claim_expires_at_ms"%s*:%s*(%d+)%s*[,}]')
    local deadline=raw and tonumber(raw) or nil
    -- The sidecar reports its existing deadline; this never creates or renews
    -- consent. Missing metadata keeps the old immediate-only behavior.
    if not deadline or deadline<=now*1000 or
        deadline>(now+16)*1000 or deadline%1~=0 then return nil end
    return math.min(deadline,job.deadline*1000)
end
local function parse(value,team)
    if not value or value=='' then return true end
    local n=0
    for term in (value..','):gmatch('(.-),') do
        local id=term:match('^%d+$') and tonumber(term) or nil
        if not id or id<1 or id>4294967295 or cohort[id]~=nil then return false end
        n=n+1;if n>10 then return false end
        cohort[id]=team
    end
    return true
end
if not parse(os.getenv('AI_MMO_SOUL_PVP_ALLIANCE_GUIDS'),0) or
    not parse(os.getenv('AI_MMO_SOUL_PVP_HORDE_GUIDS'),1) then cohort={} end
local fullCohort={}
for term in ((os.getenv('AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS') or '')..','):gmatch('(.-),') do
    local id=term:match('^%d+$') and tonumber(term) or nil
    if id and id>=1 and id<=4294967295 then fullCohort[id]=true end
end
P.cohort=cohort

-- Evidence calls can be retried, but a delayed callback must not settle a
-- replacement call or revive an expired decision. Never retry queue packets.
local function report(guid,job,path,payload,success,onConflict)
    local token={deadline=os.time()+60}
    job.reporting=token
    AI_MMO.sidecar_post_async(path,payload,nil,function(status)
        if P.active[guid]~=job or job.reporting~=token then return end
        job.reporting=nil
        if os.time()<token.deadline and status==200 then success()
        elseif status==409 and onConflict then onConflict() end
    end)
end

function P.request(p,now)
    local guid=p:GetGUIDLow()
    if P.pending>=2 or P.jobs[guid] or (P.active[guid] and P.active[guid].reporting) or (P.recoveryCooldown[guid] or 0)>now then return false end
    local native=AI_MMO.native_sessions
    if not native or not native.ready then return false end
    local snapshot=idle_snapshot(p)
    if not snapshot then return false end
    local actor=Chat.capture(p);if not actor then return false end
    if AI_MMO.continuous_quest_execution and AI_MMO.continuous_quest_execution.refresh_body_snapshot then
        pcall(AI_MMO.continuous_quest_execution.refresh_body_snapshot,p)
    end
    P.sequence=P.sequence+1
    local id=string.format('%08x-%04x-4000-8000-%012x',now,P.sequence%65536,guid)
    local job={stage='checking',id=id,actor=actor,snapshot=snapshot,deadline=now+60,
        boot=native.boot_id,generation=Chat.generation and Chat.generation(p) or nil}
    local prior=P.active[guid]
    P.jobs[guid]=job;P.pending=P.pending+1;P.recoveryCooldown[guid]=now+30
    local function finish()
        if P.jobs[guid]==job then P.jobs[guid]=nil;P.pending=P.pending-1 end
    end
    job.finish=finish
    local function live()
        if os.time()>=job.deadline then finish();return false end
        return P.jobs[guid]==job
    end
    local function current()
        local fresh=Chat.resolve(actor)
        if live() and fresh and AI_MMO.native_sessions==native and native.ready and native.boot_id==job.boot and
            fresh:ReadSoulWarsongOpportunity()==snapshot then return fresh end
    end
    local function current_idle()
        local fresh=Chat.resolve(actor)
        if live() and fresh and AI_MMO.native_sessions==native and native.ready and native.boot_id==job.boot and
            idle_snapshot(fresh)==snapshot then return fresh end
    end
    local function receipt(outcome)
        job.outcome=outcome;job.receiptPending=true
        report(guid,job,'/soul/authority/receipt',{
            decision_id=id,character_guid=guid,player_guid=guid,outcome=outcome,
        },function()job.receiptPending=false end)
    end
    local function decide()
    job.stage='deciding';P.cooldown[guid]=os.time()+900
    AI_MMO.sidecar_post_async('/soul/authority/decide',{
        decision_id=id,character_guid=guid,player_guid=guid,channel='activity',snapshot=snapshot,
        message='A native Warsong queue opportunity is available. Decide whether you want to play one match or continue your current work.',
        context=('Source: native eligibility, not player demand or an invitation. Queue time, opponents and completion are unknown. Current activity: '..
            (AI_MMO.soul_progress and AI_MMO.soul_progress.describe(p) or 'unavailable')):sub(1,4000),
        options={{action='queue_warsong',description='Attempt a solo queue for one Warsong Gulch match in the level 10-19 bracket. Native Playerbots executes queue/entry and combat; this is not consent to subsequent matches.'}},
    },nil,function(code,body)
        if not live() or job.stage~='deciding' then return end
        job.stage='decided'
        if code~=200 or AI_MMO.json_get_string(body or '', 'choice')~='accept' or
            AI_MMO.json_get_string(body or '', 'action')~='queue_warsong' then
            if code==0 then P.cooldown[guid]=os.time()+60 end
            finish();return
        end
        job.claimDeadline=claim_deadline(body,job,os.time())
        if type(body)=='string' and body:find('"claim_expires_at_ms"',1,true) and not job.claimDeadline then finish();return end
        job.stage='accepted'
        job.advance=function()
        if not live() or job.stage~='accepted' then return end
        if job.claimDeadline and os.time()*1000>=job.claimDeadline then finish();return end
        local fresh=Chat.resolve(actor)
        if not fresh or AI_MMO.native_sessions~=native or not native.ready or native.boot_id~=job.boot then finish();return end
        local observed=fresh:ReadSoulWarsongOpportunity()
        if observed~=snapshot then
            -- No authority exists yet. A transient busy/packet/load condition
            -- may recover inside this original window, but changed scope ends
            -- the attempt and a missing deadline cannot authorize waiting.
            if observed~=nil or not job.claimDeadline then finish() end
            return
        end
        if (AI_MMO.HTTP_INFLIGHT or 0)>=6 then return end
        job.stage='claiming' -- one attempt; never retry a failed/uncertain claim
        AI_MMO.sidecar_post_async('/soul/authority/claim',{
            decision_id=id,character_guid=guid,player_guid=guid,snapshot=snapshot,
        },nil,function(status,result)
            if not live() or job.stage~='claiming' then return end
            job.stage='claimed'
            local fresh=current()
            if status~=200 or AI_MMO.json_get_string(result or '', 'action')~='queue_warsong' then finish();return end
            if not fresh then P.active[guid]=job;P.reconciledBoot[guid]=nil;receipt('rejected');finish();return end
            local ok,issued=pcall(function()return fresh:QueueSoulWarsong(id,snapshot)end)
            local outcome=not ok and 'unknown' or issued==true and 'issued' or 'rejected'
            P.active[guid]=job;P.reconciledBoot[guid]=nil
            receipt(outcome)
            print('[ai-mmo] soul_pvp queue_dispatch='..outcome)
            finish()
        end)
        end
        job.advance()
    end)
    end
    -- Reconcile the native absence before asking for another choice. This also
    -- recovers durable attempts after Lua lost its in-memory active table.
    -- The independent native idle reader excludes pending session packets as
    -- well as queued/active matches, without requiring a new-match opportunity.
    -- Never infer absence from elapsed time alone or spend model budget here.
    AI_MMO.sidecar_post_async('/soul/authority/pvp-idle',{
        character_guid=guid,boot_id=native.boot_id,observed_ms=os.time()*1000,
        snapshot=snapshot,source='native_warsong_idle',
    },nil,function(status)
        if not live() or job.stage~='checking' then return end
        job.stage='checked'
        if status~=200 or not current_idle() then finish();return end
        if P.active[guid]~=prior then finish();return end
        P.active[guid]=nil;P.reconciledBoot[guid]=job.boot
        -- Reconciliation is not consent: normal model backoff and every native
        -- opportunity/claim/dispatch gate still govern any new match.
        if (P.cooldown[guid] or 0)>os.time() or not current() then finish();return end
        decide()
    end)
    CreateLuaEvent(finish,60000,1)
    return true
end

function P.advance(now)
    for _,job in pairs(P.jobs) do
        if now>=job.deadline then job.finish()
        elseif job.stage=='accepted' then
            local ok=pcall(job.advance)
            if not ok then job.finish() end
        end
    end
end

function P.observe(guid,job)
    if job.reporting then
        if os.time()<job.reporting.deadline then return end
        job.reporting=nil
    end
    if job.receiptPending then
        report(guid,job,'/soul/authority/receipt',{
            decision_id=job.id,character_guid=guid,player_guid=guid,outcome=job.outcome,
        },function()job.receiptPending=false end)
        return -- Retry the evidence only, never the native queue operation.
    end
    if job.outcome=='rejected' then P.active[guid]=nil;return end
    local p=Chat.resolve(job.actor)
    local bodyReady=not (p and AI_MMO.continuous_quest_execution and AI_MMO.continuous_quest_execution.refresh_body_snapshot)
        or AI_MMO.continuous_quest_execution.refresh_body_snapshot(p)
    local progress=p and p:ReadSoulWarsongProgress(job.snapshot) or nil
    if not progress and job.terminalWitness and job.terminalInstanceId
        and (os.time()*1000-(job.terminalWitness.observed_at_ms or 0))<60000 then
        progress={instance_id=job.terminalInstanceId,phase='completed',native_score=job.terminalWitness}
    end
    if not progress or not progress.instance_id or not progress.phase then
        -- WAIT_LEAVE can be shorter than the Lua observation interval. Once
        -- exact native entry is recorded, let the sidecar verify the durable
        -- native PvP participant receipt. A missing receipt remains unresolved.
        local now=os.time()
        if job.entered and job.instanceId and (job.nextReconcile or 0)<=now then
            job.nextReconcile=now+30
            report(guid,job,'/soul/authority/pvp-progress',{
                decision_id=job.id,character_guid=guid,player_guid=guid,snapshot=job.snapshot,
                source='native_pvpstats',instance_id=job.instanceId,phase='completed',
            },function()
                P.active[guid]=nil;P.cooldown[guid]=os.time()+900
                print('[ai-mmo] soul_pvp native_match_receipt_observed=1')
            end)
        end
        return
    end
    local phase=job.entered and progress.phase or 'entered'
    if phase=='entered' and job.entered then return end
    local witness
    local native=AI_MMO.native_sessions
    if type(progress.native_score)=='table' and progress.native_score.phase==phase
        and progress.native_score.character_guid==guid and job.generation~=nil
        and native and native.ready and native.boot_id==job.boot
        and Chat.generation and (p and Chat.generation(p)==job.generation or progress.native_score==job.terminalWitness) then
        witness={}
        for key,value in pairs(progress.native_score) do witness[key]=value end
        witness.boot_id=job.boot;witness.actor_generation=job.generation
        if phase=='completed' then job.terminalWitness=witness;job.terminalInstanceId=progress.instance_id end
        -- Nonterminal observations omit a winner; the schema normalizes that
        -- absence to null and requires a real winner/draw value at completion.
    end
    if witness and not bodyReady then return end
    report(guid,job,'/soul/authority/pvp-progress',{
        decision_id=job.id,character_guid=guid,player_guid=guid,snapshot=job.snapshot,
        source='native_bg_snapshot',instance_id=progress.instance_id,phase=phase,native_witness=witness,
    },function()
        if phase=='entered' then job.entered=true;job.instanceId=progress.instance_id
        elseif phase=='completed' then
            P.active[guid]=nil;P.cooldown[guid]=os.time()+900
            print('[ai-mmo] soul_pvp native_match_end_observed=1')
        end
    end,function()
        if phase=='completed' and (not job.terminalWitness or (os.time()*1000-(job.terminalWitness.observed_at_ms or 0))>=30000) then
            job.terminalWitness=nil;job.terminalInstanceId=nil
        end
    end)
end

function P.tick(players,now)
    P.advance(now)
    for guid,job in pairs(P.active) do pcall(P.observe,guid,job) end
    local total=math.min(#players,Chat.MAX_PLAYERS)
    if total==0 then return end
    for _=1,math.min(total,Chat.SCAN_WINDOW) do
        P.cursor=P.cursor%total+1
        local p=players[P.cursor]
        local ok=pcall(function()
            local guid=p:GetGUIDLow()
            local boot=AI_MMO.native_sessions and AI_MMO.native_sessions.boot_id
            if (cohort[guid]==p:GetTeam() or fullCohort[guid]) and AI_MMO.is_playerbot_session(p)
                and (P.active[guid]~=nil or P.reconciledBoot[guid]~=boot
                    or ((P.cooldown[guid] or 0)<=now and (type(p.ReadSoulWarsongOpportunity)~='function' or p:ReadSoulWarsongOpportunity()~=nil))) then
                P.request(p,now)
            end
        end)
        if not ok then print('[ai-mmo] soul_pvp candidate_unavailable=1') end
        if P.pending>=2 then break end
    end
end
if next(cohort) then
    local nextPoll,nextAdvance=0,0
    local function drive()
        local now=os.time()
        -- Observe active WSG matches on every world update so STATUS_WAIT_LEAVE
        -- is captured before Playerbot's BGStatusAction leaves the battleground.
        for guid,job in pairs(P.active) do if job.entered then pcall(P.observe,guid,job) end end
        -- At most two accepted jobs; do not scan the population every second.
        if now>=nextAdvance then nextAdvance=now+1;P.advance(now) end
        if now<nextPoll then return end
        nextPoll=now+15
        P.tick(GetPlayersInWorld() or {},now)
    end
    print('[ai-mmo] soul_pvp loaded; independent_queue_choices=true; cohort_cap=20; world_update_recovery=true')
    CreateLuaEvent(drive,1000,0)
    RegisterServerEvent(13,drive)
end
