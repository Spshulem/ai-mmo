-- Opt-in, one native invitation total, persisted across worldserver restarts.
-- Never creates/forces a group, changes master or issues follow commands.
local P,C=AI_MMO.quest_pairing,AI_MMO.chat_runtime
local T={done=false}
AI_MMO.quest_pair_trial=T
local function emit(outcome)
    print('[ai-mmo] quest_pair_trial outcome='..outcome)
    if not T.receipt_path then return true end
    local file=io.open(T.receipt_path,'a')
    if not file then print('[ai-mmo] quest_pair_trial receipt_write_failed');return false end
    local written=file:write(string.format(
        '{"at":%d,"outcome":"%s","leader":%d,"member":%d,"quest":%d}\n',
        os.time(),outcome,T.leader,T.member,T.quest))
    local closed=file:close()
    if not written or not closed then print('[ai-mmo] quest_pair_trial receipt_write_failed');return false end
    return true
end
local function claim()
    -- Atomic mkdir on the existing persistent logs bind mount. No deletion or
    -- automatic reset: even an indeterminate send consumes this trial forever.
    local marker='ai-mmo-quest-pair-trial.once'
    -- Operator-written, separately authorized trial ID; never auto-increment or
    -- remove an earlier marker. Invalid control files fail closed.
    local control=io.open('/azerothcore/env/dist/logs/ai-mmo-quest-pair-trial.id','r')
    if control then
        local id=control:read(65);control:close()
        id=id and id:match('^%s*(.-)%s*$')
        if not id or #id<1 or #id>48 or id:find('[^a-z0-9-]') then return false end
        marker='ai-mmo-quest-pair-'..id..'.once'
    end
    local path='/azerothcore/env/dist/logs/'..marker
    local ok=os.execute('mkdir -m 700 '..path..' 2>/dev/null')
    if ok~=true and ok~=0 then return false end
    T.receipt_path=path..'/outcomes.jsonl'
    return true
end
function T.invite(candidate,claimOnce)
    if T.done then return false end
    local fresh=P.revalidate(candidate)
    if not fresh then return false end
    local a,b=C.resolve(fresh.a),C.resolve(fresh.b)
    if not a or not b then return false end
    T.leader=a:GetGUIDLow();T.member=b:GetGUIDLow();T.quest=fresh.quest_id
    T.done=true
    if not (claimOnce or claim)() then emit('already_claimed_or_unwritable');return false end
    -- Persist the selected actors/quest before dispatch. Uncertain writes consume
    -- the marker and prohibit an invitation; never reconstruct it from chat.
    if not emit('prepared') then return false end
    local ok,invited=pcall(function()return a:GroupInvite(b)end)
    if not ok or invited~=true then emit('native_rejected_or_indeterminate');return false end
    emit('invite_queued')
    local attempts,finished,observed=0,false,false
    CreateLuaEvent(function()
        if finished then return end
        attempts=attempts+1
        local a,b=C.resolve(fresh.a),C.resolve(fresh.b)
        if not a or not b then finished=true;emit('actor_unavailable');return end
        local valid,grouped=pcall(function()
            local g=a:GetGroup()
            return g~=nil and g==b:GetGroup() and g:GetMembersCount()==2 and g:IsLeader(a:GetGUID())
        end)
        if valid and grouped then
            if not observed then observed=true;emit('native_group_observed') end
            local ok,complete=pcall(function()
                local function complete(p)
                    return p:GetQuestStatus(fresh.quest_id)==1 or p:GetQuestRewardStatus(fresh.quest_id)
                end
                return C.near(a,b,60) and complete(a) and complete(b)
            end)
            if ok and complete then finished=true;emit('shared_quest_complete_observed') end
        elseif observed then finished=true;emit('group_lost_or_changed')
        elseif attempts>=12 then finished=true;emit('acceptance_unconfirmed') end
        if not finished and attempts==180 then finished=true;emit('shared_progress_unconfirmed') end
    end,10000,180)
    return true
end
if os.getenv('AI_MMO_QUEST_PAIR_TRIAL')=='1' then
    CreateLuaEvent(function()
        local ticks=0
        CreateLuaEvent(function()
            if T.done then return end
            ticks=ticks+1
            local players=GetPlayersInWorld() or {}
            local count=math.min(#players,400)
            if count>0 then
                local a=players[(ticks-1)%count+1]
                local ok,nearby=pcall(function()return a:GetPlayersInRange(60)end)
                if ok and nearby then
                    for i=1,math.min(#nearby,12) do
                        local candidate=P.inspect(a,nearby[i])
                        if candidate and T.invite(candidate) then return end
                        if T.done then return end
                    end
                end
            end
            if ticks==30 then T.done=true;emit('no_eligible_pair') end
        end,10000,30)
    end,120000,1)
end
