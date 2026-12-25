-- Measurable first slice: acknowledged leveling goals and native quest completion
-- milestones. Movement and generated dialogue never count as progress.
local R={tasks={},rewards={},seenQuests={},nextReplan=0,window=0,replans=0,
    waiting={},queue={},head=1,tail=0}
AI_MMO.soul_progress=R
local STALL=15*60
local QUEUE_FRESH_SECONDS=180 -- native samplers run every 65–123 seconds
local LIFE_QUEUE_MAX=512
local LIFE_RETRY_LIMIT=10
local LIFE_QUEUE,LIFE_ACTIVE={},false
local LIFE_ACTIVE_SINCE,LIFE_FINISH=0,nil
local lifeSent,lifeAccepted,lifeFailed=0,0,0
local function uuid()
    local f=io.open('/proc/sys/kernel/random/uuid','r');if not f then return end
    local value=f:read('*l');f:close()
    if type(value)=='string' and value:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$') then return value end
end
local LIFE_BOOT_ID=uuid()
local function lifeBoot()
    local native=AI_MMO.native_sessions
    return native and native.boot_id or LIFE_BOOT_ID
end
local function lifeGeneration(p)
    local chat=AI_MMO.chat_runtime
    if chat and chat.generation then
        local ok,value=pcall(chat.generation,p)
        if ok and type(value)=='number' and value>=0 then return value end
    end
    local native=AI_MMO.native_sessions
    if native and native.generation then
        local ok,value=pcall(native.generation,p)
        if ok and type(value)=='number' and value>=0 then return value end
    end
    return 0
end
local DrainLifeQueue
local function scheduleLifeDrain(delay)
    if type(CreateLuaEvent)~='function' then return false end
    local ok,id=pcall(CreateLuaEvent,function()DrainLifeQueue()end,delay,1)
    return ok and id~=nil
end
DrainLifeQueue=function()
    if LIFE_ACTIVE or #LIFE_QUEUE==0 then return end
    local entry=LIFE_QUEUE[1]
    if os.time()<(entry.nextAt or 0) then scheduleLifeDrain(1000);return end
    LIFE_ACTIVE=true;LIFE_ACTIVE_SINCE=os.time();lifeSent=lifeSent+1
    local finished=false
    local function finish(status,_,headers)
        if finished then return end;finished=true;LIFE_ACTIVE=false;LIFE_ACTIVE_SINCE=0;LIFE_FINISH=nil
        status=tonumber(status) or 0
        if status==0 and type(headers)=='table' and headers.error=='local_backpressure' then
            entry.nextAt=os.time()+1
            if #LIFE_QUEUE>0 then scheduleLifeDrain(250) end
            return
        end
        if status>=200 and status<300 then
            lifeAccepted=lifeAccepted+1
            table.remove(LIFE_QUEUE,1)
        elseif status>=400 and status<500 and status~=408 and status~=429 then
            lifeFailed=lifeFailed+1
            print(string.format('[ai-mmo] continuous_life_event rejected status=%d kind=%s',status,entry.kind))
            table.remove(LIFE_QUEUE,1)
        else
            lifeFailed=lifeFailed+1
            entry.attempts=entry.attempts+1
            if entry.attempts>=LIFE_RETRY_LIMIT then
                print(string.format('[ai-mmo] continuous_life_event exhausted kind=%s attempts=%d',entry.kind,entry.attempts))
                table.remove(LIFE_QUEUE,1)
            else
                entry.nextAt=os.time()+math.min(2^entry.attempts,60)
                if #LIFE_QUEUE>1 and (entry.kind=='dungeon.run.progress' or entry.kind=='dungeon.run.completed') then
                    table.remove(LIFE_QUEUE,1)
                    LIFE_QUEUE[#LIFE_QUEUE+1]=entry
                end
            end
        end
        if #LIFE_QUEUE>0 then scheduleLifeDrain(100) end
    end
    LIFE_FINISH=finish
    local ok,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/events',entry.body,nil,function(status,body,headers)finish(status,body,headers)end)
    if not ok or not queued then finish(0) end
end
-- Ordinary Lua timers can be starved under a full realm. Drive the same
-- bounded FIFO from world updates too; never create another event or replay
-- gameplay. A lost callback retries the identical event ID and dedupe key.
local nextLifeDrive,nextLifeReport=0,0
if type(RegisterServerEvent)=='function' then
    RegisterServerEvent(13,function()
        local now=os.time()
        if now<nextLifeDrive then return end
        nextLifeDrive=now+1
        if LIFE_ACTIVE and now-LIFE_ACTIVE_SINCE>=12 and LIFE_FINISH then LIFE_FINISH(0) end
        DrainLifeQueue()
        if now>=nextLifeReport then
            nextLifeReport=now+60
            print(string.format('[ai-mmo] life_delivery queued=%d active=%d sent=%d accepted=%d failed=%d',
                #LIFE_QUEUE,LIFE_ACTIVE and 1 or 0,lifeSent,lifeAccepted,lifeFailed))
        end
    end)
end
local function enqueueLifeEvent(actor,soul,kind,dedupe,payload,nativeOccurred)
    local boot=actor.boot_id or lifeBoot();local event=uuid()
    if not boot or not event or #LIFE_QUEUE>=LIFE_QUEUE_MAX then
        print(string.format('[ai-mmo] continuous_life_event unavailable kind=%s queued=%d',kind,#LIFE_QUEUE));return false
    end
    local now=os.time()*1000
    local occurred=actor.occurred_at_ms or now
    if type(occurred)~='number' or occurred~=math.floor(occurred) or occurred<0 or occurred>now+999 then return false end
    if nativeOccurred~=nil then
        -- Only a real adapter terminal receipt supplies sub-second native time.
        -- Keep the receipt's instant within its originating finite lease;
        -- a rounded Lua second must not precede the native transition.
        local party=kind=='party.departed' and type(payload.party_departure_receipt)=='table'
            and payload.party_departure_receipt.departed_at_ms==nativeOccurred
        local duel=(kind=='duel.completed' or kind=='duel.failed') and type(payload.duel_receipt)=='table'
            and type(payload.peer_duel_receipt)=='table' and payload.duel_receipt.ended_at_ms==nativeOccurred
            and payload.peer_duel_receipt.ended_at_ms==nativeOccurred
        local preparation=(kind=='dungeon.preparation.ended' or kind=='dungeon.preparation.failed')
            and type(payload.dungeon_preparation_receipt)=='table'
            and payload.dungeon_preparation_receipt.observed_at_ms==nativeOccurred
            and payload.dungeon_preparation_receipt.gameplay_completion_observed==false
        local receipt=payload.dungeon_encounter_receipt
        local custody=payload.dungeon_loot_receipt
        local lootTerminal=(kind=='dungeon.loot.completed' or kind=='dungeon.loot.failed') and type(custody)=='table'
            and custody.observed_at_ms==nativeOccurred and custody.boot_id==boot and custody.character_guid==actor.guid
            and custody.actor_generation==actor.generation and custody.lease_id==payload.execution_lease_id
            and custody.reason==payload.reason and custody.evidence_source=='native_corpse_inventory_acquisition'
            and custody.dungeon_completion_observed==false and type(custody.in_inventory)=='boolean'
            and type(custody.item_guid)=='string' and #custody.item_guid<=20
            and type(custody.defeat_observed_at_ms)=='number' and type(custody.expires_at_ms)=='number'
            and type(nativeOccurred)=='number' and nativeOccurred>=custody.defeat_observed_at_ms
            and custody.expires_at_ms<=custody.defeat_observed_at_ms+30000
            and ((kind=='dungeon.loot.completed' and custody.phase=='completed' and custody.custody_observed==true
                and custody.reason=='native_corpse_inventory_acquisition' and custody.item_guid:match('^[1-9]%d*$')
                and nativeOccurred<custody.expires_at_ms)
                or (kind=='dungeon.loot.failed' and custody.custody_observed==false and custody.in_inventory==false
                    and custody.item_guid=='0' and ((custody.phase=='failed' and
                        (custody.reason=='native_scope_unavailable' or custody.reason=='native_loot_cancelled'))
                    or (custody.phase=='indeterminate' and (custody.reason=='native_replay_or_durability_uncertain'
                        or custody.reason=='native_slot_attempt_without_custody' or custody.reason=='native_loot_cancelled'
                        or custody.reason=='native_consent_or_transport_uncertain')))))
        local read=payload.dungeon_loot_read
        local loot=kind=='quest.snapshot' and type(read)=='table' and read.character_guid==actor.guid
            and read.actor_generation==actor.generation and type(read.loot_observation)=='table'
            and read.loot_observation.evidence_source=='native_attributed_corpse_loot'
            and read.loot_observation.observed_at_ms==nativeOccurred
            and read.loot_observation.execution_available==false and read.loot_observation.custody_observed==false
            and read.loot_observation.inventory_capacity_verified==false
        local encounter=(kind=='dungeon.encounter.ended' or kind=='dungeon.encounter.failed')
            and type(receipt)=='table' and receipt.observed_at_ms==nativeOccurred
            and receipt.evidence_source=='native_encounter_owner_bridge' and receipt.gameplay_completion_observed==false
            and receipt.boot_id==boot and receipt.character_guid==actor.guid and receipt.actor_generation==actor.generation
            and type(receipt.lease_id)=='string' and receipt.lease_id==payload.execution_lease_id and receipt.reason==payload.reason
            and ((kind=='dungeon.encounter.ended' and receipt.phase=='encounter_ended'
                and type(receipt.defeat)=='table' and receipt.defeat.evidence_source=='native_unit_kill_action'
                and receipt.defeat.observed_at_ms==nativeOccurred and type(receipt.expires_at_ms)=='number'
                and type(nativeOccurred)=='number' and nativeOccurred<receipt.expires_at_ms)
                or (kind=='dungeon.encounter.failed' and receipt.defeat==nil
                    and (receipt.phase=='denied' or receipt.phase=='cancelled' or receipt.phase=='expired' or receipt.phase=='failed')))
        local instance=payload.dungeon_run_observation
        local progress=type(instance)=='table' and instance.run_progress
        local dungeonRun=(kind=='dungeon.run.progress' or kind=='dungeon.run.completed') and type(progress)=='table'
            and instance.character_guid==actor.guid and instance.actor_generation==actor.generation
            and instance.gameplay_completion_observed==false and instance.encounter_authority_available==false
            and instance.evidence_source=='native_dungeon_instance_membership'
            and progress.boot_id==boot and progress.observed_at_ms==nativeOccurred and progress.execution_available==false
            and progress.evidence_source=='native_loaded_encounter_catalog_and_mask'
            and payload.gameplay_certified==false and payload.completion_scope=='own_native_catalog_observation'
            and type(progress.required_mask)=='number' and progress.required_mask>0
            and ((kind=='dungeon.run.completed')==(progress.completed_mask==progress.required_mask))
        if not (party or duel or preparation or encounter or loot or lootTerminal or dungeonRun) or type(nativeOccurred)~='number' or nativeOccurred~=math.floor(nativeOccurred)
            or nativeOccurred<0 or nativeOccurred>now+999 then return false end
        occurred=nativeOccurred;now=math.max(now,occurred)
    end
    if kind=='quest.snapshot' and type(payload.party_departure)=='table' then payload.party_departure.observed_at_ms=now end
    if kind=='quest.snapshot' and type(payload.duel_observations)=='table' then
        for _,row in ipairs(payload.duel_observations) do row.observed_at_ms=now end
    end
    LIFE_QUEUE[#LIFE_QUEUE+1]={kind=kind,attempts=0,nextAt=0,body={
        event_id=event,soul_id=soul,source={kind='native',identity='worldserver.quest',boot_id=boot},
        dedupe_key=dedupe,kind=kind,actor_soul_id=soul,actor_generation=actor.generation,
        occurred_at_ms=occurred,observed_at_ms=now,audience='self',authority='observed',payload_version=1,
        payload=payload,
    }}
    scheduleLifeDrain(1)
    return true
end
function R.enqueue_native_event(player,soul,kind,dedupe,payload,nativeOccurred)
    if not player or type(soul)~='number' or soul<=0 then return false end
    local ok,actor=pcall(function()return {guid=player:GetGUIDLow(),generation=lifeGeneration(player)}end)
    if not ok then return false end
    return enqueueLifeEvent(actor,soul,kind,dedupe,payload,nativeOccurred)
end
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
RegisterPlayerEvent(63,function(_,p,quest)
    if not AI_MMO.is_playerbot_session(p) then return end
    local execution=AI_MMO.continuous_quest_execution
    local lease=execution and execution.active[p:GetGUIDLow()]
    local ok,q=pcall(function()return type(quest)=='number' and quest or quest:GetId()end)
    if not ok or not lease or q~=lease.target_id or lease.generation~=lifeGeneration(p)
        or os.time()*1000>=lease.expires_at_ms then return end
    R.enqueue_native_event(p,lease.soul_id,'quest.accepted','quest:execution:'..lease.lease_id..':accepted',{
        quest_id=q,character_guid=p:GetGUIDLow(),execution_lease_id=lease.lease_id,activity_id=lease.activity_id,
        activity_version=lease.activity_version,evidence_source='native_quest_accept',
        eligible_target_ids={},available_adapters={}})
end)
RegisterPlayerEvent(54,function(_,p,questId)
    if not AI_MMO.is_playerbot_session(p) then return end
    local ok,q=pcall(function()return type(questId)=='number' and questId or questId:GetId()end)
    if ok and type(q)=='number' and q>0 then
        local actor={guid=p:GetGUIDLow(),generation=lifeGeneration(p),level=p:GetLevel(),xp=p:GetXP(),
            boot_id=lifeBoot(),occurred_at_ms=os.time()*1000}
        local seen=R.seenQuests[actor.guid] or {}
        for _,prior in ipairs(seen) do if prior==q then return end end
        seen[#seen+1]=q;if #seen>64 then table.remove(seen,1) end;R.seenQuests[actor.guid]=seen
        R.rewards[actor.guid]=(R.rewards[actor.guid] or 0)+1
        print(string.format('[ai-mmo] soul_task state=quest_completed bot=%d',actor.guid))
        local payload={quest_id=q,level=actor.level,xp=actor.xp,eligible_target_ids={},available_adapters={},
            outcome='completed',evidence_source='native_quest_reward'}
        -- Resolve and retire only the lease present at the actual native hook.
        -- A cold mapping callback transports copied evidence, never rereads a
        -- Player or consumes a newer activity after expiry/login/replanning.
        local execution=AI_MMO.continuous_quest_execution
        if execution and type(execution.decorate_completion)=='function' then
            pcall(execution.decorate_completion,p,q,payload,actor.occurred_at_ms)
        end
        local function record(soul)
            if type(soul)~='number' or soul<=0 then return end
            enqueueLifeEvent(actor,soul,'quest.completed',string.format('quest:%d:completed:soul:%d:generation:%d',q,soul,actor.generation),payload)
        end
        local soul=AI_MMO.cached_playerbot_soul(actor.guid)
        if soul then record(soul)
        elseif type(AI_MMO.find_playerbot_soul_async)=='function' then
            AI_MMO.find_playerbot_soul_async(actor.guid,function(resolved)record(resolved)end)
        end
    end
end)
RegisterPlayerEvent(4,function(_,p) local id=p:GetGUIDLow();R.tasks[id]=nil;R.waiting[id]=nil;R.rewards[id]=nil;R.seenQuests[id]=nil end)
