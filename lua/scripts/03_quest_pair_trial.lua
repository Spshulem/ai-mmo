-- Opt-in, one native invitation total, persisted across worldserver restarts.
-- Never creates/forces a group, changes master or issues follow commands.
local P,C=AI_MMO.quest_pairing,AI_MMO.chat_runtime
local T={done=false}
AI_MMO.quest_pair_trial=T
local function emit(outcome) print('[ai-mmo] quest_pair_trial outcome='..outcome) end
local function claim()
    -- Atomic mkdir on the existing persistent logs bind mount. No deletion or
    -- automatic reset: even an indeterminate send consumes this trial forever.
    local ok=os.execute('mkdir -m 700 /azerothcore/env/dist/logs/ai-mmo-quest-pair-trial.once 2>/dev/null')
    return ok==true or ok==0
end
function T.invite(candidate,claimOnce)
    if T.done then return false end
    local fresh=P.revalidate(candidate)
    if not fresh then return false end
    local a,b=C.resolve(fresh.a),C.resolve(fresh.b)
    if not a or not b then return false end
    T.done=true
    if not (claimOnce or claim)() then emit('already_claimed_or_unwritable');return false end
    local ok,invited=pcall(function()return a:GroupInvite(b)end)
    if not ok or invited~=true then emit('native_rejected_or_indeterminate');return false end
    emit('invite_queued')
    local attempts,finished=0,false
    CreateLuaEvent(function()
        if finished then return end
        attempts=attempts+1
        local a,b=C.resolve(fresh.a),C.resolve(fresh.b)
        if not a or not b then finished=true;emit('actor_unavailable');return end
        local valid,grouped=pcall(function()
            local g=a:GetGroup()
            return g~=nil and g==b:GetGroup() and g:GetMembersCount()==2 and g:IsLeader(a:GetGUID())
        end)
        if valid and grouped then finished=true;emit('native_group_observed')
        elseif attempts==6 then finished=true;emit('acceptance_unconfirmed') end
    end,5000,6)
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
