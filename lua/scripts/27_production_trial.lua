-- One configured crafter and buyer, one ordinary cast, no supplied materials.
local T={enabled=false,busy=false,outcome='disabled'};AI_MMO.production_trial=T
local function integer(key,min,max)
    local n=tonumber(os.getenv(key));if n and n%1==0 and n>=min and n<=max then return n end
end
local trial=os.getenv('LIVING_WORLD_PRODUCTION_TRIAL_ID') or ''
local soul=integer('LIVING_WORLD_PRODUCTION_SOUL_ID',1,4294967295)
local buyer=integer('LIVING_WORLD_PRODUCTION_BUYER_SOUL_ID',1,4294967295)
local spell=integer('LIVING_WORLD_PRODUCTION_SPELL_ID',1,4294967295)
local buyerSpell=integer('LIVING_WORLD_PRODUCTION_BUYER_SPELL_ID',1,4294967295)
local desired=integer('LIVING_WORLD_PRODUCTION_DESIRED_COUNT',1,20)
local reserve=integer('LIVING_WORLD_PRODUCTION_REAGENT_RESERVE',0,100000)
local deadline=integer('LIVING_WORLD_PRODUCTION_DEADLINE_UNIX',1,9007199254740991)
if os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1' or #trial~=36 or trial:find('[^0-9a-f%-]')
    or not soul or not buyer or soul==buyer or not spell or not buyerSpell or not desired or not reserve
    or not deadline or deadline<=os.time() or deadline>os.time()+3600 then return end
T.enabled=true;T.outcome='waiting_for_eligible_participants'
local function stop(reason)
    T.enabled=false;T.busy=false;T.outcome=reason
    print('[ai-mmo] production_trial outcome='..reason)
end
local function needsOutput(customer,output)
    local recipe=customer:ReadCraftRecipe(buyerSpell)
    if type(recipe)~='table' or recipe.spell_id~=buyerSpell then return false end
    for _,input in ipairs(recipe.reagents or {}) do
        if input.item_id==output.item_id and input.count==desired then
            return input.count-customer:GetItemCount(input.item_id,false)>=output.count
        end
    end
    return false
end
function T.tick()
    if not T.enabled or T.busy then return end
    if os.time()>=deadline then stop('expired_without_attempt');return end
    local F,D,N,C=AI_MMO.craft_production,AI_MMO.item_demand,AI_MMO.native_sessions,AI_MMO.chat_runtime
    if not F or not D or not N or not N.ready or not C or F.busy or D.busy then return end
    -- Startup registration is serialized. Do not consume the persistent trial
    -- marker while the authority cohort is still being reconstructed.
    if type(N.status)=='function' then
        local ok,state=pcall(N.status)
        if not ok or type(state)~='table' or type(state.cohort_size)~='number' or state.cohort_size<1
            or type(state.targets)~='number' or state.targets~=state.cohort_size
            or type(state.fresh_acknowledged)~='number' or state.fresh_acknowledged<state.cohort_size then return end
    end
    if F.used then stop('attempt_already_consumed');return end
    if not N.enrolled(soul) or not N.enrolled(buyer) then stop('participant_not_enrolled');return end
    local crafter,customer
    local players=GetPlayersInWorld() or {}
    local scanLimit=tonumber(AI_MMO.chat_runtime.MAX_PLAYERS) or #players
    for i=1,math.min(#players,scanLimit) do
        local p=players[i]
        if C.actor_kind(p)=='playerbot' and N.confirmed(p) then
            local id=AI_MMO.cached_playerbot_soul(p)
            if id==soul then crafter=p elseif id==buyer then customer=p end
        end
    end
    if not crafter or not customer then return end
    if not AI_MMO.profession_body_ready(crafter,true) then return end
    local recipe=crafter:ReadCraftRecipe(spell)
    if type(recipe)~='table' then return end
    if not needsOutput(customer,recipe.output) then stop('buyer_recipe_need_unconfirmed');return end
    local reserves={}
    for _,input in ipairs(recipe.reagents) do
        if crafter:GetItemCount(input.item_id,false)<input.count+reserve then return end
        reserves[input.item_id]=reserve
    end
    local ref=C.capture(crafter);local boot,generation=N.boot_id,N.generation(crafter)
    local buyerRef,buyerGeneration=C.capture(customer),N.generation(customer)
    T.busy=true;T.outcome='observing_buyer_demand';local handled=false
    local function demandResult(raw)
        if handled or not T.enabled then return end;handled=true
        if os.time()>=deadline then stop('expired_without_attempt');return end
        local result=AI_MMO.production_decode(raw)
        if type(result)~='table' or type(result.remaining)~='number'
            or type(result.version)~='number' or type(result.demand_id)~='string'
            or type(result.expires_ms)~='number' or result.expires_ms<=os.time()*1000 then stop('demand_unconfirmed');return end
        if result.remaining<recipe.output.count then stop('no_uncovered_demand');return end
        local actor=C.resolve(ref)
        if not actor or N.boot_id~=boot or N.generation(actor)~=generation or not N.confirmed(actor)
            or C.actor_kind(actor)~='playerbot' or AI_MMO.cached_playerbot_soul(actor)~=soul then stop('actor_changed');return end
        if not AI_MMO.profession_body_ready(actor,true) then stop('crafter_busy_before_dispatch');return end
        local currentBuyer=C.resolve(buyerRef)
        if not currentBuyer or N.generation(currentBuyer)~=buyerGeneration or not N.confirmed(currentBuyer)
            or C.actor_kind(currentBuyer)~='playerbot' or AI_MMO.cached_playerbot_soul(currentBuyer)~=buyer
            or not needsOutput(currentBuyer,recipe.output) then stop('buyer_recipe_need_changed');return end
        -- Claim on disk before the dispatcher. A restart never rearms this trial.
        local claimed=os.execute('mkdir -m 700 /azerothcore/env/dist/logs/ai-mmo-production-'..trial..'.once 2>/dev/null')
        if claimed~=true and claimed~=0 then stop('attempt_claim_unavailable');return end
        if not F.craft(actor,spell,result.demand_id,result.version,reserves,stop) then stop('craft_preflight_rejected');return end
        if T.enabled then T.enabled=false;T.busy=false;T.outcome='attempt_pending' end
    end
    local function guarded(raw)
        if not pcall(demandResult,raw) then stop('native_api_unavailable') end
    end
    if not D.publish(customer,recipe.output.item_id,desired,guarded) then stop('demand_unavailable');return end
    CreateLuaEvent(function()if T.enabled and not handled then stop('demand_timeout')end end,25000,1)
end
CreateLuaEvent(function()if not pcall(T.tick) then stop('native_api_unavailable')end end,5000,0)
