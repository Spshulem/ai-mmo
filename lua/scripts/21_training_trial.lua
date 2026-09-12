-- One explicitly selected learner, recipe and absolute deadline. Existing
-- Playerbots movement remains in control; this never teleports or grants stock.
local T={enabled=false,outcome='disabled'}
AI_MMO.training_trial=T
local function integer(key,min,max)
    local n=tonumber(os.getenv(key));if n and n%1==0 and n>=min and n<=max then return n end
end
local trial=os.getenv('LIVING_WORLD_TRAINING_TRIAL_ID') or ''
local soul=integer('LIVING_WORLD_TRAINING_SOUL_ID',1,4294967295)
local spell=integer('LIVING_WORLD_TRAINING_SPELL_ID',1,4294967295)
local cap=integer('LIVING_WORLD_TRAINING_MAX_COST',0,2147483647)
local reserve=integer('LIVING_WORLD_TRAINING_RESERVE_GOLD',0,2147483647)
local deadline=integer('LIVING_WORLD_TRAINING_DEADLINE_UNIX',1,9007199254740991)
if os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1' or #trial~=36 or trial:find('[^0-9a-f%-]')
    or not soul or not spell or not cap or not reserve or not deadline
    or deadline<=os.time() or deadline>os.time()+3600 then return end
T.enabled=true;T.outcome='waiting_for_eligible_trainer'
local function stop(reason)
    T.enabled=false;T.outcome=reason
    print('[ai-mmo] training_trial outcome='..reason)
end
function T.tick()
    if not T.enabled then return end
    if os.time()>=deadline then stop('expired_without_attempt');return end
    local F,N,C=AI_MMO.craft_training,AI_MMO.native_sessions,AI_MMO.chat_runtime
    if not F or not N or not N.ready or not C or F.busy then return end
    if F.used then stop('attempt_already_consumed');return end
    if not N.enrolled(soul) then stop('learner_not_enrolled');return end
    local players=GetPlayersInWorld() or {}
    for i=1,math.min(#players,AI_MMO.chat_runtime.MAX_PLAYERS) do
        local p=players[i]
        if C.actor_kind(p)=='playerbot' and AI_MMO.cached_playerbot_soul(p)==soul and N.confirmed(p) then
            local nearby=p:GetCreaturesInRange(10) or {}
            for j=1,math.min(#nearby,32) do
                if F.train(p,nearby[j],spell,cap,reserve,function(outcome)stop(outcome)end) then
                    -- A synchronous test callback may already have recorded its result.
                    if T.enabled then T.enabled=false;T.outcome='attempt_pending' end
                    return
                end
            end
            return
        end
    end
end
CreateLuaEvent(function()
    local ok=pcall(T.tick)
    if not ok then stop('native_api_unavailable') end
end,5000,0)
