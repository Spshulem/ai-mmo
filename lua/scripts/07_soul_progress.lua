-- Measurable first slice: acknowledged leveling goals and native quest completion
-- milestones. Movement and generated dialogue never count as progress.
local R={tasks={},rewards={},seenQuests={},nextReplan=0,window=0,replans=0,
    waiting={},queue={},head=1,tail=0}
AI_MMO.soul_progress=R
local STALL=15*60
local QUEUE_FRESH_SECONDS=180 -- native samplers run every 65–123 seconds
local function emit(p,state)
    print(string.format('[ai-mmo] soul_task state=%s bot=%d',state,p:GetGUIDLow()))
end
local function snapshot(p)
    local ok,s=pcall(function()return {level=p:GetLevel(),xp=p:GetXP(),alive=p:IsAlive(),
        combat=p:IsInCombat(),grouped=p:GetGroup()~=nil,queued=p:InBattlegroundQueue(),
        inInstance=p:GetMap():IsDungeon(),rewards=R.rewards[p:GetGUIDLow()] or 0}end)
    return ok and s or nil
end
local function progressed(s,prior)
    return s.level>prior.level or (s.level==prior.level and s.xp>prior.xp) or s.rewards>prior.rewards
end
local function protected(p,s)
    return not s.alive or s.combat or s.grouped or s.queued or s.inInstance or
        (AI_MMO.chat_runtime.attending and AI_MMO.chat_runtime.attending(p))
end
-- A compiled response is only a proposal. Recheck the same pending obligation
-- against native facts at delivery and between every serialized strategy edit.
function R.recovery_current(p,expected)
    local t=R.tasks[p:GetGUIDLow()]
    local s=snapshot(p)
    return expected~=nil and t==expected and t.state=='replan_pending' and s~=nil
        and not progressed(s,t.last) and not protected(p,s)
end
function R.acknowledge(p,kind,now)
    local s=snapshot(p)
    if not s then return end
    local old=R.tasks[p:GetGUIDLow()]
    R.waiting[p:GetGUIDLow()]=nil
    local tracked=kind=='level_up' and s.level<80
    R.tasks[p:GetGUIDLow()]={kind=kind,tracked=tracked,target=tracked and s.level+1 or nil,
        base=s,last=s,lastProgress=now,state=tracked and 'active' or 'untracked',
        attempts=old and old.attempts or 0,nextRecovery=old and old.nextRecovery or 0}
    emit(p,tracked and 'goal_verified' or 'goal_untracked')
end
local function queueHead(now)
    while R.head<=R.tail do
        local e=R.queue[R.head]
        if e and R.waiting[e.id]==e and R.tasks[e.id]==e.task and now-e.seen<=QUEUE_FRESH_SECONDS then return e end
        if e and R.waiting[e.id]==e then R.waiting[e.id]=nil end
        R.queue[R.head]=nil;R.head=R.head+1
    end
    R.queue={};R.head=1;R.tail=0
end
function R.metrics(now)
    local active,pending,queued,oldest=0,0,0,0
    for _,t in pairs(R.tasks) do
        if t.tracked then active=active+1 end
        if t.state=='replan_pending' and now-(t.pendingAt or now)<120 then pending=pending+1 end
    end
    for id,e in pairs(R.waiting) do
        if R.tasks[id]==e.task and now-e.seen<=QUEUE_FRESH_SECONDS then
            queued=queued+1;oldest=math.max(oldest,now-e.at)
        end
    end
    return {tracked=active,pending=pending,queued=queued,oldest_wait_seconds=oldest,
        hourly_limit=math.min(120,math.max(6,math.ceil(active/8)))}
end
local function admit(p,t,now)
    local id=p:GetGUIDLow()
    queueHead(now)
    local e=R.waiting[id]
    if not e then
        if R.tail>=AI_MMO.chat_runtime.MAX_PLAYERS then
            local compact={}
            for i=R.head,R.tail do
                local prior=R.queue[i]
                if prior and R.waiting[prior.id]==prior and R.tasks[prior.id]==prior.task and now-prior.seen<=QUEUE_FRESH_SECONDS then
                    compact[#compact+1]=prior
                elseif prior and R.waiting[prior.id]==prior then R.waiting[prior.id]=nil end
            end
            R.queue=compact;R.head=1;R.tail=#compact
            if R.tail>=AI_MMO.chat_runtime.MAX_PLAYERS then return false end
        end
        e={id=id,task=t,at=now,seen=now};R.waiting[id]=e
        R.tail=R.tail+1;R.queue[R.tail]=e
    else e.seen=now end
    if now<R.nextReplan or queueHead(now)~=e then return false end
    local m=R.metrics(now)
    if now-R.window>=3600 then R.window=now;R.replans=0 end
    if R.replans>=m.hourly_limit or m.pending>=2 then return false end
    -- Fair FIFO admission, native revalidation and two outstanding requests max.
    -- The sidecar's shared daily model ledger remains the spending authority.
    R.waiting[id]=nil;queueHead(now)
    R.nextReplan=now+30;R.replans=R.replans+1
    print(string.format('[ai-mmo] recovery_admission queued=%d oldest_wait_seconds=%d hourly_limit=%d admitted=%d pending=%d',
        math.max(0,m.queued-1),m.oldest_wait_seconds,m.hourly_limit,R.replans,m.pending+1))
    return true
end
function R.sample(p,now)
    local t=R.tasks[p:GetGUIDLow()]
    local s=snapshot(p)
    if not t or not s then return nil end
    if t.state=='replan_pending' and now-(t.pendingAt or now)>=120 then R.failed(p) end
    if progressed(s,t.last) then
        R.waiting[p:GetGUIDLow()]=nil
        t.lastProgress=now;t.attempts=0;t.nextRecovery=0
        t.state=t.tracked and 'active' or 'untracked'
        emit(p,'progress_observed')
    end
    t.last=s
    if t.tracked and s.level>=t.target then
        emit(p,'level_completed');t.target=s.level<80 and s.level+1 or nil
        t.tracked=t.target~=nil;t.state=t.tracked and 'active' or 'completed';t.base=s
    end
    if not t.tracked or now-t.lastProgress<STALL then R.waiting[p:GetGUIDLow()]=nil;return nil end
    if t.state~='stalled' and t.state~='replan_pending' and t.state~='replan_failed' then t.state='stalled';emit(p,'stalled') end
    -- Never displace combat, groups, PvP, instances, death or directed attention.
    if protected(p,s) then R.waiting[p:GetGUIDLow()]=nil;return nil end
    if t.state=='replan_pending' or now<t.nextRecovery then R.waiting[p:GetGUIDLow()]=nil;return nil end
    if not admit(p,t,now) then return nil end
    t.attempts=t.attempts+1;t.nextRecovery=now+math.min(1800*2^(t.attempts-1),14400)
    t.state='replan_pending';t.pendingAt=now;emit(p,'replan_requested')
    return 'No XP, level, or quest completion progress for at least 15 minutes. Movement is not progress. Choose a safe alternative leveling plan; do not claim it has executed.'
end
function R.failed(p)
    local t=R.tasks[p:GetGUIDLow()]
    if t and t.state=='replan_pending' then t.state='replan_failed';emit(p,'replan_failed') end
end
function R.describe(p)
    local s=snapshot(p)
    if not s then return 'I cannot read my current activity reliably.' end
    if not s.alive then return "I'm dead right now." end
    local t=R.tasks[p:GetGUIDLow()]
    local prefix=s.combat and "I'm in a fight. " or s.queued and "I'm queued for PvP. " or ''
    if not t or not t.tracked then return prefix..'I have no confirmed measurable goal right now.' end
    local progress=s.level==t.base.level and math.max(0,s.xp-t.base.xp) or 0
    local state=(t.state=='replan_pending' and ' A new plan is pending, not confirmed.') or
        (t.state=='replan_failed' and ' The replan failed; no new plan is confirmed.') or
        (t.state=='stalled' and ' No recent progress; I need another plan.') or ''
    return prefix..string.format("My plan is level %d; I'm %d now, with %d XP gained and %d quest completions since this goal.%s",
        t.target,s.level,progress,math.max(0,s.rewards-t.base.rewards),state)
end
RegisterPlayerEvent(54,function(_,p,questId)
    if not AI_MMO.is_playerbot_session(p) or not AI_MMO.cached_playerbot_soul(p) then return end
    local ok,q=pcall(function()return type(questId)=='number' and questId or questId:GetId()end)
    if ok and type(q)=='number' and q>0 then
        local id=p:GetGUIDLow();local seen=R.seenQuests[id] or {}
        for _,prior in ipairs(seen) do if prior==q then return end end
        seen[#seen+1]=q;if #seen>64 then table.remove(seen,1) end;R.seenQuests[id]=seen
        R.rewards[id]=(R.rewards[id] or 0)+1;emit(p,'quest_completed')
    end
end)
RegisterPlayerEvent(4,function(_,p) local id=p:GetGUIDLow();R.tasks[id]=nil;R.waiting[id]=nil;R.rewards[id]=nil;R.seenQuests[id]=nil end)
