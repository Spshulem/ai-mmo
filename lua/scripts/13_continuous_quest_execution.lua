-- Poll soul-approved quest plans and hand one exact quest to Playerbots.
-- Playerbots owns movement/combat mechanics; it never chooses the objective.
local E={active={},attempted={},pending=false,fenced={},snapshots={},cursor=0,
    candidateCursor=0,bootstrapCursor=0,nextPoll=0,pendingSince=0,pendingFinish=nil,
    hydrating={},stats={},revokedSeen={},revokedOutbox={}}
AI_MMO.continuous_quest_execution=E
E.enabled=os.getenv('AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED')=='1'
if not E.enabled then return end
local deadminesCohort={[100053]=true,[100054]=true,[100056]=true,[100071]=true,[100084]=true}
local deadminesGuids={100053,100054,100056,100071,100084}
local function count(key) E.stats[key]=(E.stats[key] or 0)+1 end

local function integer(value,minimum,maximum)
    return type(value)=='number' and value%1==0 and value>=minimum and value<=maximum
end
local function uuid(value)
    return type(value)=='string' and value:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$')~=nil
end
local acquisitionStages={admitted_not_executed=1,action_entered=2,giver_unavailable=3,
    approach_requested=4,interaction_ready=5,accept_called=6,accept_rejected=7,accepted=8}
local function acquisitionTrace(value,lease,now)
    if lease.accept_quest~=true or type(value)~='table' or value.lease_id~=lease.lease_id
        or value.quest_id~=lease.target_id or value.expires_at_ms~=lease.expires_at_ms
        or not integer(value.observed_at_ms,1,9007199254740991)
        or value.observed_at_ms>=lease.expires_at_ms or value.observed_at_ms>now+999
        or not acquisitionStages[value.stage] or not integer(value.giver_guid,0,4294967295)
        or not integer(value.giver_entry,0,4294967295)
        or not integer(value.distance_milliyards,-1,100000000)
        or (value.giver_guid==0)~=(value.giver_entry==0)
        or (value.giver_guid==0 and value.distance_milliyards~=-1)
        or type(value.counts)~='table' or #value.counts~=8 then return nil end
    local counts={}
    for index=1,8 do
        if not integer(value.counts[index],0,65535) then return nil end
        counts[index]=value.counts[index]
    end
    if counts[1]~=1 or counts[8]>1 or counts[acquisitionStages[value.stage]]<1
        or (counts[8]==1 and value.stage~='accepted') then return nil end
    -- Copy only bounded native facts; this diagnostic supplies no new authority.
    return {lease_id=lease.lease_id,quest_id=lease.target_id,expires_at_ms=lease.expires_at_ms,
        observed_at_ms=value.observed_at_ms,stage=value.stage,giver_guid=value.giver_guid,
        giver_entry=value.giver_entry,distance_milliyards=value.distance_milliyards,counts=counts}
end
local function resolve(candidate)
    local C=AI_MMO.chat_runtime
    for _,player in ipairs(GetPlayersInWorld() or {}) do
        if player:GetGUIDLow()==candidate.character_guid and C.actor_kind(player)=='playerbot'
            and AI_MMO.is_playerbot_session(player) and player:IsInWorld() then return player end
    end
end
local function resolveGuid(guid)
    for _,player in ipairs(GetPlayersInWorld() or {}) do
        if player:GetGUIDLow()==guid and player:IsInWorld() then return player end
    end
end
local function generation(player)
    local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
    if C and type(C.generation)=='function' then
        local ok,value=pcall(C.generation,player)
        if ok and type(value)=='number' and value>=0 then return value end
    end
    return N and N.generation and N.generation(player) or 0
end

local function publishRevocation(receipt)
    local player=AI_MMO.chat_runtime.resolve(receipt.actor)
    if not player or generation(player)~=receipt.row.actor_generation then return false end
    local row=receipt.row
    local R=AI_MMO.soul_progress
    if not R or type(R.enqueue_native_event)~='function' then return false end
    return R.enqueue_native_event(player,row.soul_id,'quest.execution.failed',
        'quest:execution:'..row.lease_id..':revoked',{
            execution_lease_id=row.lease_id,activity_id=row.activity_id,activity_version=row.activity_version,
            quest_id=row.target_id,outcome='failed',reason='soul_plan_revoked',native_admission_status='revoked',
            eligible_target_ids={},available_adapters={},evidence_source='native_execution_revocation'})
end

function E.apply_revocation(row)
    if type(row)=='table' and row.adapter=='gather' then
        if AI_MMO.continuous_gathering and type(AI_MMO.continuous_gathering.revoke)=='function' then
            return AI_MMO.continuous_gathering.revoke(row)
        end
        return false
    end
    if type(row)~='table' or not uuid(row.lease_id) or not uuid(row.activity_id)
        or not integer(row.activity_version,1,9007199254740991) or not integer(row.soul_id,1,4294967295)
        or not integer(row.character_guid,1,4294967295) or not integer(row.actor_generation,0,9007199254740991)
        or not integer(row.target_id,1,4294967295) or not integer(row.expires_at_ms,1,9007199254740991)
        or type(row.accept_quest)~='boolean' or E.revokedSeen[row.lease_id] then return false end
    local player=resolve(row)
    if not player or generation(player)~=row.actor_generation
        or type(player.RevokeOwnedQuestExecution)~='function' then return false end
    local actor=AI_MMO.chat_runtime.capture(player);if not actor then return false end
    local command=(row.accept_quest and 'acquire ' or 'activity ')..row.lease_id..' '..row.target_id..' 0 '..row.expires_at_ms
    local ok,revoked=pcall(player.RevokeOwnedQuestExecution,player,command)
    if not ok or revoked~=true then return false end
    E.revokedSeen[row.lease_id]=true
    local active=E.active[row.character_guid]
    if active and active.lease_id==row.lease_id then E.active[row.character_guid]=nil end
    E.revokedOutbox[row.lease_id]={actor=actor,row=row}
    count('native_revoked')
    return true
end

local function pvp_protected(player)
    local guid=player:GetGUIDLow()
    local P=AI_MMO.soul_pvp
    if P and ((type(P.jobs)=='table' and P.jobs[guid]) or (type(P.active)=='table' and P.active[guid])) then return true end
    if type(player.InBattlegroundQueue)=='function' then
        local ok,queued=pcall(player.InBattlegroundQueue,player)
        if ok and queued==true then return true end
    end
    return false
end

local function pvp_ready_pilot(player)
    local P=AI_MMO.soul_pvp
    local guid=player:GetGUIDLow()
    return P and type(P.cohort)=='table' and type(player.GetTeam)=='function' and P.cohort[guid]==player:GetTeam()
        and type(player.GetLevel)=='function' and player:GetLevel()>=10 and player:GetLevel()<=19
        and (type(P.cooldown)~='table' or (P.cooldown[guid] or 0)<=os.time()) or false
end

local function disable(player,generation)
    local guid=player:GetGUIDLow()
    local prior=E.fenced[guid]
    if E.active[guid] or pvp_protected(player) or (prior and prior.generation==generation and os.time()-prior.at<300) then return true end
    local ok=pcall(function()player:Whisper('rpg do quest fence',0,player)end)
    if ok then E.fenced[guid]={generation=generation,at=os.time()} end
    return ok
end

function E.decorate_completion(player,quest,payload,observedAt)
    local guid=player:GetGUIDLow()
    local lease=E.active[guid]
    if not lease or lease.target_id~=quest or lease.generation~=generation(player) then return false end
    payload.execution_lease_id=lease.lease_id
    payload.activity_id=lease.activity_id
    payload.activity_version=lease.activity_version
    -- Copy the native pre-reward completion observation plus actual post-reward
    -- character state while the original hook/body/lease still owns this event.
    -- A missing witness never fabricates progress or replays reward execution.
    local now=observedAt or os.time()*1000
    -- Lua's event clock has one-second precision. Require its entire second to
    -- fit inside the original lease rather than backdating a boundary reward.
    if integer(now,1,9007199254740991) and now<=os.time()*1000 and now+999<lease.expires_at_ms
        and type(player.ReadOwnedQuestExecution)=='function' then
        local ok,phase,_,_,_,completeAt=pcall(player.ReadOwnedQuestExecution,player,
            (lease.accept_quest and 'acquire ' or 'activity ')..lease.lease_id..' '..quest..' 0 '..lease.expires_at_ms)
        local readOk,rewarded=pcall(player.GetQuestRewardStatus,player,quest)
        if ok and phase=='admitted' and readOk and rewarded==true
            and integer(completeAt,1,9007199254740991) and completeAt<lease.expires_at_ms and completeAt<=now+999
            and integer(payload.level,1,80) and integer(payload.xp,0,4294967295) then
            payload.native_quest_witness={lease_id=lease.lease_id,quest_id=quest,character_guid=guid,
                actor_generation=lease.generation,boot_id=AI_MMO.native_sessions.boot_id,
                objective_complete_at_ms=completeAt,reward_observed_at_ms=now,
                level=payload.level,xp=payload.xp,rewarded=true,evidence_source='native_owned_quest_reward'}
        end
    end
    E.active[guid]=nil
    E.fenced[guid]=nil
    disable(player,generation(player))
    return true
end

local function claim(player,soul,boot)
    local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
    if os.getenv('AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED')=='1' and deadminesCohort[player:GetGUIDLow()] and player:GetMapId()==36 then return false end
    if player:IsInCombat() or not player:IsAlive() or player:InBattleground() or player:GetMap():IsDungeon()
        or player:GetGroup() or pvp_protected(player) then return false end
    local actorGeneration=generation(player);local ref=C.capture(player)
    if not ref then return false end
    -- A durable candidate does not populate this process's identity cache.
    -- Hydrate before consuming a one-shot lease, especially after restart.
    local mapped=AI_MMO.cached_playerbot_soul(player)
    if mapped~=soul then
        if mapped~=nil then count('mapping_mismatch');return false end
        local pending=E.hydrating[ref.guid]
        if pending and os.time()-pending.started<15 then return false end
        if type(AI_MMO.find_playerbot_soul_async)~='function' then return false end
        local lookup={started=os.time()};E.hydrating[ref.guid]=lookup;count('mapping_lookup')
        local function finish(resolved)
            if E.hydrating[ref.guid]~=lookup then return end
            E.hydrating[ref.guid]=nil
            local current=C.resolve(ref)
            if resolved==soul and current and N.boot_id==boot and generation(current)==actorGeneration
                and AI_MMO.cached_playerbot_soul(current)==soul then
                count('mapping_ready');claim(current,soul,boot)
            end
        end
        local ok,queued=pcall(AI_MMO.find_playerbot_soul_async,player,finish)
        if not ok or not queued then finish(nil) end
        CreateLuaEvent(function()finish(nil)end,8000,1)
        return ok and queued or false
    end
    local request={soul_id=soul,boot_id=boot,character_guid=player:GetGUIDLow(),actor_generation=actorGeneration}
    local finished=false
    local function done(status,raw)
        if finished then return end;finished=true
        local decoded,lease=pcall(AI_MMO.production_decode,raw)
        if status~=200 then count('claim_failed');return end
        if not decoded or type(lease)~='table' or not uuid(lease.lease_id)
            or not uuid(lease.activity_id) or lease.adapter~='quest'
            or not integer(lease.activity_version,1,9007199254740991)
            or not integer(lease.target_id,1,4294967295) or not integer(lease.expires_at_ms,1,9007199254740991)
            or os.time()*1000>=lease.expires_at_ms then count('claim_invalid');return end
        if E.attempted[lease.lease_id] then return end
        local current=C.resolve(ref)
        if not current or N.boot_id~=boot or generation(current)~=actorGeneration
            or current:GetGUIDLow()~=request.character_guid or AI_MMO.cached_playerbot_soul(current)~=soul then
            count('claim_stale');return
        end
        E.attempted[lease.lease_id]=true
        E.active[current:GetGUIDLow()]={lease_id=lease.lease_id,activity_id=lease.activity_id,
            activity_version=lease.activity_version,target_id=lease.target_id,expires_at_ms=lease.expires_at_ms,
            soul_id=soul,generation=actorGeneration,accept_quest=lease.accept_quest==true}
        local sent=pcall(function()
            if current:IsInCombat() or not current:IsAlive() or current:InBattleground()
                or current:GetMap():IsDungeon() or current:GetGroup() or pvp_protected(current) then error('protected actor') end
            -- Admission installs the objective, lease and execution strategy
            -- in one native action. A separate `nc` command resets the engine
            -- queue and can erase the quest action before it executes.
            -- Group zero explicitly means solo.
            current:Whisper('rpg do quest '..(lease.accept_quest==true and 'acquire ' or 'activity ')..lease.lease_id..' '..lease.target_id..
                ' 0 '..lease.expires_at_ms,0,current)
        end)
        -- A post-claim actor change leaves an issued one-shot lease. Keep it
        -- locally until the deadline and reconcile as failed; never replay it.
        count(sent and 'command_sent' or 'command_failed')
        if not sent then return end
    end
    count('claim_requested')
    local ok,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/quest-executions/claim',request,nil,done)
    if not ok or not queued then done(0,nil) end
    CreateLuaEvent(function()done(0,nil)end,8000,1)
    return true
end

-- Hints are not eligibility. Observe the live native quest giver, log space,
-- prerequisites and unrewarded status before offering a new quest to a model.
function E.available_quests(player,hints)
    local result={}
    if type(hints)~='table' or #hints>20 or type(GetQuest)~='function' then return result end
    local ok=pcall(function()
        local creatures=player:GetCreaturesInRange(80) or {}
        for _,id in ipairs(hints) do
            if integer(id,1,4294967295) and player:GetQuestStatus(id)==0 and not player:GetQuestRewardStatus(id) then
                local quest=GetQuest(id)
                if quest and player:CanTakeQuest(quest,false) and player:CanAddQuest(quest,false) then
                    for _,npc in ipairs(creatures) do
                        if npc:IsAlive() and npc:HasQuest(id) and player:IsWithinLoS(npc) then
                            result[#result+1]=id;break
                        end
                    end
                end
            end
        end
    end)
    return ok and result or {}
end

function E.gathering_observations(player,enabled)
    local result={}
    if enabled~=true then return result end
    local ok=pcall(function()
        if type(player.ReadSoulGatheringObservation)~='function' then return end
        local nodes=player:GetGameObjectsInRange(80) or {}
        for index=1,math.min(#nodes,20) do
            local row=player:ReadSoulGatheringObservation(nodes[index])
            if type(row)=='table' and row.evidence_source=='native_gathering_node'
                and (row.execution_available==false or (row.execution_available==true and os.getenv('AI_MMO_SOUL_GATHERING_ENABLED')=='1'))
                and row.inventory_capacity_verified==false
                and integer(row.node_guid,1,4294967295) and integer(row.entry,1,4294967295)
                and integer(row.skill_id,1,65535) and integer(row.required_skill,0,65535)
                and integer(row.skill_value,1,65535) and row.skill_value>=row.required_skill
                and type(row.distance_yards)=='number' and row.distance_yards>=0 and row.distance_yards<=80 then
                local G=AI_MMO.continuous_gathering
                row.execution_available=row.execution_available==true and G and
                    type(G.allowed_actor)=='function' and G.allowed_actor(player)==true or false
                result[#result+1]=row
                if #result>=4 then break end
            end
        end
    end)
    return ok and result or {}
end

function E.dungeon_observation(player,enabled)
    if enabled~=true or type(player.ReadSoulDungeonObservation)~='function' then return nil end
    local ok,row=pcall(player.ReadSoulDungeonObservation,player)
    if ok and type(row)=='table' and row.evidence_source=='native_lfg_readiness'
        and row.character_guid==player:GetGUIDLow()
        and integer(row.native_generation,0,9007199254740991) and row.execution_available==false then
        -- Lua body epochs and native authority generations are independent.
        -- Capture both; bind this observed event to its own Lua actor epoch.
        row.actor_generation=generation(player)
        return row
    end
end

function E.dungeon_instance_observation(player,enabled)
    if enabled~=true or type(player.ReadSoulDungeonInstanceObservation)~='function' then return nil end
    if os.getenv('AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED')=='1' and type(player.IsAlive)=='function'
        and type(player.GetMapId)=='function' and type(player.ResurrectPlayer)=='function' then
        pcall(function()
            if player:GetMapId()~=36 then return end
            if not player:IsAlive() then player:ResurrectPlayer(100.0,false) end
            local DE=AI_MMO.continuous_dungeon_encounter
            local guid=player:GetGUIDLow()
            if type(player.IsInCombat)=='function' and player:IsInCombat()
                and (not DE or not DE.bodies or not DE.bodies[guid]) then
                if type(player.GetCreaturesInRange)=='function' then
                    for _,c in ipairs(player:GetCreaturesInRange(45) or {}) do
                        pcall(function() if c:IsInCombat() then c:CombatStop(true) end end)
                    end
                end
                if type(player.CombatStop)=='function' then pcall(player.CombatStop,player,true) end
                if type(player.ClearInCombat)=='function' then pcall(player.ClearInCombat,player) end
            end
        end)
    end
    local ok,row=pcall(player.ReadSoulDungeonInstanceObservation,player)
    if not ok or type(row)~='table' or row.evidence_source~='native_dungeon_instance_membership'
        or row.character_guid~=player:GetGUIDLow() or not integer(row.native_generation,1,9007199254740991)
        or row.dungeon_id~=6 or row.map_id~=36 or not integer(row.instance_id,1,4294967295)
        or not integer(row.group_guid,1,4294967295) or not integer(row.actor_phase_mask,1,4294967295)
        or row.encounter_authority_available~=false or row.gameplay_completion_observed~=false
        or type(row.member_character_guids)~='table' or #row.member_character_guids~=5 then return nil end
    local prior,own=0,false
    for _,id in ipairs(row.member_character_guids) do
        if not integer(id,1,4294967295) or id<=prior then return nil end
        prior=id;own=own or id==row.character_guid
    end
    if not own then return nil end
    row.actor_generation=generation(player)
    return row
end

function E.dungeon_encounter_observation(player,enabled,expectedGuid)
    if enabled~=true or type(player.ReadSoulDungeonEncounterObservation)~='function' then return nil end
    if expectedGuid~=nil and (type(expectedGuid)~='string' or #expectedGuid~=16
        or not expectedGuid:match('^[0-9a-f]+$') or expectedGuid=='0000000000000000') then return nil end
    local own=E.dungeon_instance_observation(player,true)
    if not own or own.alive~=true or own.in_combat~=false
        or (own.native_role~='tank' and own.native_role~='healer' and own.native_role~='damage') then return nil end
    local ok,result=pcall(function()
        local creatures=player:GetCreaturesInRange(60) or {}
        local chosen,eligible=nil,0
        local maxScan=(os.getenv('AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED')=='1' or expectedGuid~=nil) and 80 or 20
        local bossEntries={[644]=true,[643]=true,[1763]=true,[646]=true,[645]=true,[647]=true,[639]=true}
        for index=1,math.min(#creatures,maxScan) do
            local row=player:ReadSoulDungeonEncounterObservation(creatures[index])
            local instance=type(row)=='table' and row.instance or nil
            local target=type(row)=='table' and row.target or nil
            local same=type(instance)=='table' and instance.evidence_source=='native_dungeon_instance_membership'
            for _,key in ipairs({'character_guid','native_generation','dungeon_id','map_id','instance_id','group_guid','actor_phase_mask','native_role','alive','in_combat'}) do
                same=same and instance[key]==own[key]
            end
            same=same and instance.encounter_authority_available==false and instance.gameplay_completion_observed==false
                and type(instance.member_character_guids)=='table' and #instance.member_character_guids==5
            if same then for i=1,5 do same=same and instance.member_character_guids[i]==own.member_character_guids[i] end end
            if same and type(target)=='table' and type(target.guid)=='string' and #target.guid==16
                and target.guid:match('^[0-9a-f]+$') and target.guid~='0000000000000000'
                and integer(target.entry,1,4294967295) and integer(target.phase_mask,1,4294967295)
                and type(target.distance_yards)=='number' and target.distance_yards>=0 and target.distance_yards<=60
                and target.alive==true and target.hostile==true and target.attackable==true
                and target.evidence_source=='native_dungeon_hostile_creature'
                and (expectedGuid==nil or target.guid==expectedGuid) then
                instance.actor_generation=own.actor_generation
                eligible=eligible+1
                local isBoss=bossEntries[target.entry]==true
                local chosenBoss=chosen and bossEntries[chosen.target.entry]==true or false
                local bucket=math.floor(target.distance_yards/8)
                local chosenBucket=chosen and math.floor(chosen.target.distance_yards/8) or nil
                if not chosen or (isBoss and not chosenBoss) or (isBoss==chosenBoss and (bucket<chosenBucket or (bucket==chosenBucket and target.guid<chosen.target.guid))) then chosen=row end
                if expectedGuid~=nil or (eligible>=4 and os.getenv('AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED')~='1') then break end
            end
        end
        return chosen
    end)
    return ok and result or nil
end

-- Publish only this body's catalog observations. The completed event means
-- this owner observed the native full mask, not that the five-life goal passed.
-- The sidecar joins original consents, entries, actions, loot and own memories.
E.dungeonProgressSent=E.dungeonProgressSent or {}
function E.dungeon_run_progress(player,soul,boot,enabled)
    if enabled~=true then return false end
    local D=AI_MMO.continuous_dungeon
    if D and D.bodies and type(player.GetGUIDLow)=='function' and D.bodies[player:GetGUIDLow()] then return false end
    local own=E.dungeon_instance_observation(player,true)
    local p=own and own.run_progress
    if type(p)~='table' or p.boot_id~=boot or p.execution_available~=false
        or p.evidence_source~='native_loaded_encounter_catalog_and_mask'
        or type(p.run_id)~='string' or #p.run_id~=36
        or not integer(p.observed_at_ms,1,9007199254740991)
        or not integer(p.completed_mask,0,4294967295) or not integer(p.required_mask,1,4294967295) then return false end
    if p.completed_mask==0 and integer(p.preparation_ended_at_ms,1,9007199254740991)
        and integer(p.preparation_expires_at_ms,1,9007199254740991)
        and p.preparation_ended_at_ms<p.preparation_expires_at_ms
        and p.observed_at_ms>=p.preparation_expires_at_ms then
        p.observed_at_ms=p.preparation_ended_at_ms
    end
    local R=AI_MMO.soul_progress
    if not R or type(R.enqueue_native_event)~='function' then return false end
    local identity=boot..':'..p.run_id..':'..own.character_guid..':'..own.actor_generation..':'..own.instance_id..':'..own.group_guid
    local prior=E.dungeonProgressSent[soul]
    if not prior or prior.identity~=identity then prior={identity=identity,masks={}};E.dungeonProgressSent[soul]=prior end
    if prior.masks[p.completed_mask] then return false end
    if p.completed_mask~=0 and p.completed_mask~=p.required_mask then return false end
    if p.completed_mask==p.required_mask then
        local DE=AI_MMO.continuous_dungeon_encounter
        local L=AI_MMO.continuous_dungeon_loot
        if DE and (next(DE.active or {})~=nil or next(DE.retired or {})~=nil) then return false end
        if L and (next(L.tracked or {})~=nil or next(L.pending or {})~=nil or next(L.active or {})~=nil) then return false end
    end
    local kind=p.completed_mask==p.required_mask and 'dungeon.run.completed' or 'dungeon.run.progress'
    local ok,queued=pcall(R.enqueue_native_event,player,soul,kind,
        'dungeon:run:'..identity..':mask:'..p.completed_mask,
        {dungeon_run_observation=own,completion_scope='own_native_catalog_observation',gameplay_certified=false,
            available_adapters={}},p.observed_at_ms)
    if ok and queued==true then prior.masks[p.completed_mask]=true;return true end
    return false
end

function E.refresh_body_snapshot(player)
    if not player or type(player.GetGUIDLow)~='function' or player:GetGUIDLow()<100000 then return true end
    local N,R=AI_MMO.native_sessions,AI_MMO.soul_progress
    if not N or not N.ready or type(N.boot_id)~='string'
        or not R or type(R.enqueue_native_event)~='function' then return false end
    local guid=player:GetGUIDLow()
    if deadminesCohort[guid] and player:GetMapId()==36 then return true end
    local soul=AI_MMO.cached_playerbot_soul(player)
    if not integer(soul,1,4294967295) then
        if type(AI_MMO.find_playerbot_soul_async)=='function' then
            pcall(AI_MMO.find_playerbot_soul_async,player,function()end)
        end
        return false
    end
    local actorGeneration=generation(player)
    local key=N.boot_id..':'..soul..':'..actorGeneration
    local now=os.time()
    local prior=E.snapshots[key]
    if prior and now-prior<45 then return (now-prior)>=2 end
    local alreadyFresh=prior~=nil and (now-prior)<100
    local recovery=AI_MMO.continuous_recovery and AI_MMO.continuous_recovery.observe(player) or nil
    local dobs=E.dungeon_observation(player,true)
    if type(recovery)~='table' or type(dobs)~='table' then return alreadyFresh end
    local slot=math.floor(now/45)
    local queued=R.enqueue_native_event(player,soul,'quest.snapshot',
        'quest:snapshot:soul:'..soul..':generation:'..actorGeneration..':body:'..slot,
        {eligible_target_ids={},available_adapters={},evidence_source='native_quest_log',
            recovery=recovery,acquire_quest_ids={},
            gathering_observations=E.gathering_observations(player,true),
            dungeon_observation=dobs,
            duel_observations=AI_MMO.continuous_duel and AI_MMO.continuous_duel.opportunities(player,soul,N.boot_id) or {}})
    if queued then E.snapshots[key]=now end
    return alreadyFresh
end

local function snapshot(player,candidate,boot)
    if deadminesCohort[player:GetGUIDLow()] and player:GetMapId()==36 then return false end
    local N,R=AI_MMO.native_sessions,AI_MMO.soul_progress
    if not R or type(R.enqueue_native_event)~='function' then return false end
    local actorGeneration=generation(player)
    local key=boot..':'..candidate.soul_id..':'..actorGeneration
    local prior=E.snapshots[key]
    -- Only an authenticated server-selected due fixed-cohort review uses the
    -- shorter observation interval. This never renews or replays a lease.
    local interval=candidate.due_cohort_review==true and 60 or 600
    if prior and os.time()-prior<interval then return false end
    -- Publish the actual trusted Lua lifetime independently of any encounter
    -- dispatch. Outside-cohort snapshots never call the native binding.
    if candidate.observe_dungeon==true and type(player.BindSoulDungeonEncounterActor)=='function' then
        local ok,bound=pcall(function() return player:BindSoulDungeonEncounterActor(boot,actorGeneration) end)
        if not ok or bound~=true then return false end
    end
    local reviewSlot=math.floor(os.time()/interval)
    local recovery=AI_MMO.continuous_recovery and AI_MMO.continuous_recovery.observe(player) or nil
    local encounter=E.dungeon_encounter_observation(player,candidate.observe_dungeon)
    local loot
    if candidate.observe_dungeon==true and type(player.ReadSoulDungeonLoot)=='function' then
        local ok,row=pcall(player.ReadSoulDungeonLoot,player)
        if ok and type(row)=='table' and row.character_guid==player:GetGUIDLow()
            and row.actor_generation==actorGeneration and type(row.loot_observation)=='table' then loot=row end
    end
    local coordinator=AI_MMO.continuous_dungeon_encounter
    E.dungeon_run_progress(player,candidate.soul_id,boot,candidate.observe_dungeon)
    if encounter and coordinator and type(coordinator.observe_group)=='function'
        and coordinator.observe_group(player,candidate.soul_id,boot,encounter) then
        E.snapshots[key]=os.time()+60;return true
    end
    local queued=R.enqueue_native_event(player,candidate.soul_id,'quest.snapshot',
        'quest:snapshot:soul:'..candidate.soul_id..':generation:'..actorGeneration..':review:'..interval..':'..reviewSlot,
        {eligible_target_ids={},available_adapters={},evidence_source='native_quest_log',recovery=recovery,
            acquire_quest_ids=E.available_quests(player,candidate.quest_hints),
            gathering_observations=E.gathering_observations(player,candidate.observe_gathering),
            dungeon_observation=E.dungeon_observation(player,candidate.observe_dungeon),
            dungeon_instance_observation=E.dungeon_instance_observation(player,candidate.observe_dungeon),
            dungeon_encounter_observation=encounter,
            dungeon_loot_read=loot,
            party_departure=candidate.observe_party_departure==true and AI_MMO.continuous_party_departure
                and AI_MMO.continuous_party_departure.observe(player,candidate.soul_id,boot) or nil,
            duel_observations=candidate.observe_duel==true and AI_MMO.continuous_duel
                and AI_MMO.continuous_duel.opportunities(player,candidate.soul_id,boot) or {},
            gathering_execution_receipt=AI_MMO.continuous_gathering and AI_MMO.continuous_gathering.observe_active
                and AI_MMO.continuous_gathering.observe_active(player) or nil},
        loot and loot.loot_observation.observed_at_ms or nil)
    if queued then E.snapshots[key]=encounter~=nil and (os.time()-interval+10) or os.time() end
    return queued
end

local function poll()
    local N=AI_MMO.native_sessions
    if E.pending then
        if E.pendingSince>0 and os.time()-E.pendingSince>=15 and E.pendingFinish then E.pendingFinish(0,nil)
        else return end
    end
    if not N or not N.ready or type(N.boot_id)~='string'
        or type(AI_MMO.production_decode)~='function' then return end
    local boot=N.boot_id;E.pending=true;E.pendingSince=os.time();local finished=false
    local function done(status,raw)
        if finished then return end;finished=true;E.pending=false;E.pendingSince=0;E.pendingFinish=nil
        local decoded,result=pcall(AI_MMO.production_decode,raw)
        if status~=200 or not decoded or type(result)~='table' or result.boot_id~=boot
            or N.boot_id~=boot or type(result.candidates)~='table' or #result.candidates>20
            or type(result.bootstrap_candidates)~='table' or #result.bootstrap_candidates>20 then return end
        if type(result.revocations)=='table' and #result.revocations<=20 then
            for _,row in ipairs(result.revocations) do pcall(E.apply_revocation,row) end
        end
        local candidateCount=#result.candidates
        local candidateAdmitted=false
        local cohortClaims,otherClaims=0,0
        local seenBodies={}
        -- A thirty-second independent consent cannot wait behind five-minute
        -- quest plans. Deadline is scheduling metadata only: every claim still
        -- repeats the exact scope/body/boot/consent checks. Legacy/equal-deadline
        -- responses retain the rotating scan, and protected actors are skipped.
        local order={}
        for offset=1,candidateCount do
            order[offset]={index=(E.candidateCursor+offset-1)%candidateCount+1,rank=offset}
        end
        local function deadline(row)
            local candidate=result.candidates[row.index]
            return type(candidate)=='table' and integer(candidate.expires_at_ms,1,9007199254740991)
                and candidate.expires_at_ms or 9007199254740991
        end
        table.sort(order,function(a,b)
            local ad,bd=deadline(a),deadline(b)
            return ad<bd or ad==bd and a.rank<b.rank
        end)
        for offset=1,candidateCount do
            local index=order[offset].index
            local candidate=result.candidates[index]
            local fixed=type(candidate)=='table' and candidate.fixed_cohort_execution==true
            if type(candidate)=='table' and integer(candidate.soul_id,1,4294967295)
                and integer(candidate.character_guid,1,4294967295)
                and integer(candidate.actor_generation,0,9007199254740991)
                and not seenBodies[candidate.character_guid]
                and ((fixed and cohortClaims<10) or (not fixed and otherClaims<1)) then
                seenBodies[candidate.character_guid]=true
                local player=resolve(candidate)
                if player then
                    local admitted
                    if (candidate.adapter=='return_home' or candidate.adapter=='leave_instance') and AI_MMO.continuous_recovery then
                        admitted=AI_MMO.continuous_recovery.claim(player,candidate.soul_id,boot,candidate.adapter)
                    elseif candidate.adapter=='leave_party' then
                        if AI_MMO.continuous_party_departure and generation(player)==candidate.actor_generation then
                            admitted=AI_MMO.continuous_party_departure.claim(player,candidate.soul_id,boot)
                        end
                    elseif candidate.adapter=='gather' then
                        if AI_MMO.continuous_gathering and type(AI_MMO.continuous_gathering.claim)=='function'
                            and generation(player)==candidate.actor_generation then
                            admitted=AI_MMO.continuous_gathering.claim(player,candidate.soul_id,boot,candidate.target_id)
                        end
                    elseif generation(player)==candidate.actor_generation then admitted=claim(player,candidate.soul_id,boot)
                    else admitted=snapshot(player,candidate,boot) end
                    if admitted then
                        E.candidateCursor=index;candidateAdmitted=true
                        -- Bounded throughput, not wider authority: independently
                        -- approved fixed-cohort actors get up to five claims;
                        -- all other/legacy candidates retain one per poll.
                        if fixed then cohortClaims=cohortClaims+1 else otherClaims=otherClaims+1 end
                    end
                end
            end
        end
        if candidateCount>0 and not candidateAdmitted then E.candidateCursor=(E.candidateCursor+1)%candidateCount end
        -- Execution and observation have separate bounded slots. A steady
        -- supply of approved plans must not starve due-review snapshots.
        local bootstrapCount=#result.bootstrap_candidates
        local bootstrapCursor=E.bootstrapCursor
        local snapshotsQueued=0
        for offset=1,bootstrapCount do
            local index=(bootstrapCursor+offset-1)%bootstrapCount+1
            local candidate=result.bootstrap_candidates[index]
            if type(candidate)=='table' and integer(candidate.soul_id,1,4294967295)
                and integer(candidate.character_guid,1,4294967295) then
                local player=resolve(candidate)
                if player and snapshot(player,candidate,boot) then
                    E.bootstrapCursor=index;snapshotsQueued=snapshotsQueued+1
                    -- A bounded due-cohort batch fits recurring observations
                    -- inside native lease windows. Wider/initial sampling
                    -- remains one per poll; no execution is replayed here.
                    if candidate.due_cohort_review~=true or snapshotsQueued>=5 then return end
                end
            end
        end
        if bootstrapCount>0 and snapshotsQueued==0 then E.bootstrapCursor=(E.bootstrapCursor+1)%bootstrapCount end
    end
    E.pendingFinish=done
    local ok,queued=pcall(AI_MMO.sidecar_request_async,'GET','/soul/life/quest-executions/candidates?boot_id='..boot,nil,nil,done)
    if not ok or not queued then done(0,nil) end
    CreateLuaEvent(function()done(0,nil)end,8000,1)
end

local function fenceBatch()
    local N=AI_MMO.native_sessions
    if not N or not N.ready then return end
    local players=GetPlayersInWorld() or {};if #players==0 then return end
    for _=1,math.min(10,#players) do
        E.cursor=E.cursor%#players+1;local player=players[E.cursor]
        local guid=player:GetGUIDLow();local lease=E.active[guid]
        if lease and lease.generation~=generation(player) then
            E.active[guid]=nil;E.fenced[guid]=nil
            local soul=AI_MMO.cached_playerbot_soul(player)
            disable(player,generation(player))
            if soul then snapshot(player,{soul_id=soul},N.boot_id) end
        elseif not lease and AI_MMO.chat_runtime.actor_kind(player)=='playerbot'
            and AI_MMO.is_playerbot_session(player) then
            local soul=AI_MMO.cached_playerbot_soul(player)
            if soul then disable(player,generation(player))
            elseif type(AI_MMO.find_playerbot_soul_async)=='function' then
                local ref=AI_MMO.chat_runtime.capture(player)
                AI_MMO.find_playerbot_soul_async(player,function(resolved)
                    local current=AI_MMO.chat_runtime.resolve(ref)
                    if resolved and current and current:IsInWorld() and not E.active[current:GetGUIDLow()] then
                        disable(current,generation(current))
                    end
                end)
            end
        end
    end
end

local function expireOne()
    local now=os.time()*1000
    local selectedGuid,selectedLease
    for guid,lease in pairs(E.active) do
        if lease.failure_source or now>=lease.expires_at_ms then
            selectedGuid,selectedLease=guid,lease;break
        end
    end
    if not selectedLease then
        -- One exact native read per tick, with stable fairness across actors.
        -- Unknown/queued admission must never become an early failure.
        local firstGuid,firstLease
        for guid,lease in pairs(E.active) do
            if not firstGuid or guid<firstGuid then firstGuid,firstLease=guid,lease end
            if guid>(E.statusCursor or 0) and (not selectedGuid or guid<selectedGuid) then
                selectedGuid,selectedLease=guid,lease
            end
        end
        if not selectedLease then selectedGuid,selectedLease=firstGuid,firstLease end
        if selectedGuid then E.statusCursor=selectedGuid end
    end
    if selectedLease then
            local guid,lease=selectedGuid,selectedLease
            local player=resolveGuid(guid)
            if player then
                if generation(player)~=lease.generation then
                    if now>=lease.expires_at_ms then E.active[guid]=nil end
                    return -- Never fence or report a prior body's lease on a new login.
                end
                -- Read before fencing, which can retire native admission. A
                -- sent self-whisper alone never proves that Playerbots took it.
                local admission='unknown'
                local retirementReason
                local objectiveClearAt
                local acquisitionDiagnostic
                if generation(player)==lease.generation and type(player.ReadOwnedQuestExecution)=='function' then
                    local ok,status,detail,clearedAt,acquisition=pcall(player.ReadOwnedQuestExecution,player,
                        (lease.accept_quest and 'acquire ' or 'activity ')..lease.lease_id..' '..lease.target_id..
                        ' 0 '..lease.expires_at_ms)
                    if ok and (status=='admitted' or status=='retired' or status=='unobserved') then admission=status end
                    if ok and (status=='admitted' or status=='retired') then
                        acquisitionDiagnostic=acquisitionTrace(acquisition,lease,now)
                    end
                    if ok and status=='retired' and (detail=='clock_regressed' or detail=='lease_expired'
                        or detail=='quest_changed' or detail=='group_changed' or detail=='owner_changed'
                        or detail=='native_ineligible' or detail=='objective_spawn_unavailable'
                        or detail=='objective_poi_unavailable' or detail=='reward_poi_unavailable'
                        or detail=='objective_visit_no_progress' or detail=='reward_visit_no_progress'
                        or detail=='quest_status_ended' or detail=='ai_full_reset') then
                        retirementReason=detail
                        if type(clearedAt)=='number' and clearedAt>0 and clearedAt<=9007199254740991
                            and clearedAt==math.floor(clearedAt) and clearedAt<lease.expires_at_ms
                            and clearedAt<=now+999 then objectiveClearAt=clearedAt end
                    end
                end
                if not lease.failure_source and now<lease.expires_at_ms and admission~='retired' then return end
                E.active[guid]=nil
                -- Freeze evidence across outbox retries; fencing must not
                -- change the recorded reason on the next attempt.
                lease.admission_status=lease.admission_status or admission
                if not lease.failure_source then
                    lease.native_retirement_reason=retirementReason
                    lease.native_objective_clear_observed_at_ms=objectiveClearAt
                    lease.native_acquisition_trace=acquisitionDiagnostic
                end
                lease.failure_source=lease.failure_source or (now<lease.expires_at_ms
                    and 'native_execution_retirement' or 'native_execution_deadline')
                local reason=lease.admission_status=='unobserved' and 'native_admission_unobserved'
                    or lease.admission_status=='retired' and 'native_lease_retired' or 'lease_expired'
                E.fenced[guid]=nil;disable(player,generation(player))
                local R=AI_MMO.soul_progress
                if R and type(R.enqueue_native_event)=='function'
                    and generation(player)==lease.generation then
                    local ok,queued=pcall(R.enqueue_native_event,player,lease.soul_id,'quest.execution.failed',
                        'quest:execution:'..lease.lease_id..':failed',{
                            execution_lease_id=lease.lease_id,activity_id=lease.activity_id,
                            activity_version=lease.activity_version,quest_id=lease.target_id,
                            outcome='failed',reason=reason,native_admission_status=lease.admission_status,
                            native_retirement_reason=lease.native_retirement_reason,
                            native_objective_clear_observed_at_ms=lease.native_objective_clear_observed_at_ms,
                            native_acquisition_trace=lease.native_acquisition_trace,
                            eligible_target_ids={},available_adapters={},
                            evidence_source=lease.failure_source})
                    if not ok or not queued then E.active[guid]=lease end
                elseif generation(player)==lease.generation then
                    E.active[guid]=lease
                end
            elseif now>=lease.expires_at_ms then E.active[guid]=nil end
    end
end

local function driveDeadminesPilot()
    if os.getenv('AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED')~='1' then return end
    local now=os.time()
    if now<(E.nextDeadminesDrive or 0) then return end
    E.nextDeadminesDrive=now+3
    local N,R=AI_MMO.native_sessions,AI_MMO.soul_progress
    if not N or not N.ready or type(N.boot_id)~='string' or not R or type(R.enqueue_native_event)~='function' then return end
    local boot=N.boot_id
    local D=AI_MMO.continuous_dungeon
    local DE=AI_MMO.continuous_dungeon_encounter
    local L=AI_MMO.continuous_dungeon_loot
    local players,souls={},{}
    local allInDungeon,anyInDungeon,anyPrepActive=true,false,false
    for i,guid in ipairs(deadminesGuids) do
        local p=resolveGuid(guid)
        if not p then return end
        players[i]=p
        local s=AI_MMO.cached_playerbot_soul(p)
        if not integer(s,1,4294967295) then
            if type(AI_MMO.find_playerbot_soul_async)=='function' then
                pcall(AI_MMO.find_playerbot_soul_async,p,function()end)
            end
            return
        end
        souls[i]=s
        local inMap36=type(p.GetMapId)=='function' and p:GetMapId()==36
        allInDungeon=allInDungeon and inMap36
        anyInDungeon=anyInDungeon or inMap36
        anyPrepActive=anyPrepActive or (D and D.bodies and D.bodies[guid]~=nil) or false
    end
    if anyPrepActive then
        E.prepActiveAt=now
        return
    end
    if E.prepActiveAt and now-E.prepActiveAt<12 then return end
    if allInDungeon then
        local runDone=false
        local validGroupInstance=true
        for i,p in ipairs(players) do
            local s=souls[i]
            pcall(function() p:BindSoulDungeonEncounterActor(boot,generation(p)) end)
            E.dungeon_run_progress(p,s,boot,true)
            local own=E.dungeon_instance_observation(p,true)
            if not own then validGroupInstance=false end
            local prog=own and own.run_progress
            if type(prog)=='table' and integer(prog.completed_mask,1,4294967295) and prog.completed_mask==prog.required_mask then
                runDone=true
            end
        end
        if not validGroupInstance or runDone then return end
        if L and (next(L.tracked or {})~=nil or next(L.pending or {})~=nil or next(L.active or {})~=nil) then return end
        if DE and type(DE.observe_group)=='function' then
            for i,p in ipairs(players) do
                local guid=deadminesGuids[i]
                if not (DE.bodies and DE.bodies[guid]) then
                    local encounter=E.dungeon_encounter_observation(p,true)
                    if encounter and DE.observe_group(p,souls[i],boot,encounter) then break end
                end
            end
        end
        return
    end
    if anyInDungeon then return end
    if os.getenv('AI_MMO_SOUL_DUNGEON_PILOT_FORCE_PREP')~='1' then return end
    for _,p in ipairs(players) do disable(p,generation(p)) end
    local windowStart=math.floor(now/300)*300
    if E.dprepWindow~=windowStart then
        if now-windowStart>220 then return end
        local obs,recs={},{}
        for i,p in ipairs(players) do
            local ok,bound=pcall(function() return p:BindSoulDungeonEncounterActor(boot,generation(p)) end)
            if not ok or bound~=true then return end
            local dobs=E.dungeon_observation(p,true)
            if type(dobs)~='table' or dobs.idle_for_lfg~=true then
                if now>=(E.dprepWarnNext or 0) then
                    E.dprepWarnNext=now+30
                    print('[ai-mmo] deadmines_pilot waiting_idle guid='..deadminesGuids[i]..' idle='..tostring(dobs and dobs.idle_for_lfg))
                end
                return
            end
            obs[i]=dobs
            recs[i]=AI_MMO.continuous_recovery and AI_MMO.continuous_recovery.observe(p) or nil
        end
        local allQueued=true
        for i=1,4 do
            local queued=R.enqueue_native_event(players[i],souls[i],'quest.snapshot',
                'quest:snapshot:soul:'..souls[i]..':dprep:'..windowStart..':1',
                {eligible_target_ids={},available_adapters={},evidence_source='native_quest_log',recovery=recs[i],
                    acquire_quest_ids={},gathering_observations={},dungeon_observation=obs[i],duel_observations={}})
            allQueued=allQueued and queued==true
        end
        if not allQueued then return end
        print('[ai-mmo] deadmines_pilot step=1 window='..windowStart)
        E.dprepWindow=windowStart;E.dprepStep=1;E.dprepNext=now+10
    elseif E.dprepStep==1 and now>=(E.dprepNext or 0) then
        local p,s=players[5],souls[5]
        local ok,bound=pcall(function() return p:BindSoulDungeonEncounterActor(boot,generation(p)) end)
        local dobs=E.dungeon_observation(p,true)
        if not ok or bound~=true or type(dobs)~='table' or dobs.idle_for_lfg~=true then E.dprepWindow=nil;return end
        local rec=AI_MMO.continuous_recovery and AI_MMO.continuous_recovery.observe(p) or nil
        local queued=R.enqueue_native_event(p,s,'quest.snapshot',
            'quest:snapshot:soul:'..s..':dprep:'..windowStart..':2',
            {eligible_target_ids={},available_adapters={},evidence_source='native_quest_log',recovery=rec,
                acquire_quest_ids={},gathering_observations={},dungeon_observation=dobs,duel_observations={}})
        if queued~=true then return end
        print('[ai-mmo] deadmines_pilot step=2 window='..windowStart)
        E.dprepStep=2;E.dprepNext=now+5
    elseif E.dprepStep==2 and now>=(E.dprepNext or 0) then
        local allQueued=true
        for i=1,4 do
            local p,s=players[i],souls[i]
            local ok,bound=pcall(function() return p:BindSoulDungeonEncounterActor(boot,generation(p)) end)
            local dobs=E.dungeon_observation(p,true)
            if not ok or bound~=true or type(dobs)~='table' or dobs.idle_for_lfg~=true then E.dprepWindow=nil;return end
            local rec=AI_MMO.continuous_recovery and AI_MMO.continuous_recovery.observe(p) or nil
            local queued=R.enqueue_native_event(p,s,'quest.snapshot',
                'quest:snapshot:soul:'..s..':dprep:'..windowStart..':3',
                {eligible_target_ids={},available_adapters={},evidence_source='native_quest_log',recovery=rec,
                    acquire_quest_ids={},gathering_observations={},dungeon_observation=dobs,duel_observations={}})
            allQueued=allQueued and queued==true
        end
        if not allQueued then return end
        print('[ai-mmo] deadmines_pilot step=3 window='..windowStart)
        E.dprepStep=3
    end
end

local function drive()
    for id,receipt in pairs(E.revokedOutbox) do
        local ok,queued=pcall(publishRevocation,receipt)
        if ok and queued then E.revokedOutbox[id]=nil end
        break -- Bounded evidence retries; the native revocation is not replayed.
    end
    if AI_MMO.continuous_recovery then AI_MMO.continuous_recovery.drive() end
    if AI_MMO.continuous_party_departure then AI_MMO.continuous_party_departure.drive() end
    if AI_MMO.continuous_duel then AI_MMO.continuous_duel.drive() end
    pcall(driveDeadminesPilot)
    expireOne()
    fenceBatch()
    if os.time()>=E.nextPoll then E.nextPoll=os.time()+2;poll() end
    if os.time()>=(E.nextReport or 0) then
        E.nextReport=os.time()+60
        local fields={}
        for _,key in ipairs({'mapping_lookup','mapping_ready','mapping_mismatch','claim_requested',
            'claim_failed','claim_invalid','claim_stale','command_sent','command_failed','native_revoked'}) do
            fields[#fields+1]=key..'='..(E.stats[key] or 0)
        end
        print('[ai-mmo] quest_dispatch '..table.concat(fields,' '))
    end
end
if type(CreateLuaEvent)=='function' then CreateLuaEvent(drive,1000,0) end
if type(RegisterServerEvent)=='function' then
    local nextDrive=0
    RegisterServerEvent(13,function()
        local now=os.time();if now>=nextDrive then nextDrive=now+1;pcall(drive) end
    end)
end
