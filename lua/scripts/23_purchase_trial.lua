-- Bounded acquisition. Optional one-trip native travel; no grants or rearming.
local T={enabled=false,busy=false,outcome='disabled'}
AI_MMO.purchase_trial=T
local function integer(key,min,max)
    local n=tonumber(os.getenv(key));if n and n%1==0 and n>=min and n<=max then return n end
end
local soul=integer('LIVING_WORLD_PURCHASE_SOUL_ID',1,4294967295)
local spell=integer('LIVING_WORLD_PURCHASE_SPELL_ID',1,4294967295)
local item=integer('LIVING_WORLD_PURCHASE_ITEM_ID',1,4294967295)
local cap=integer('LIVING_WORLD_PURCHASE_MAX_COST',0,2147483647)
local reserve=integer('LIVING_WORLD_PURCHASE_RESERVE_GOLD',0,2147483647)
local deadline=integer('LIVING_WORLD_PURCHASE_DEADLINE_UNIX',1,9007199254740991)
local trial=os.getenv('LIVING_WORLD_PURCHASE_TRIAL_ID') or ''
local travel=os.getenv('LIVING_WORLD_PURCHASE_TRAVEL_ENABLED')=='1'
if os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1' or #trial~=36 or trial:find('[^0-9a-f%-]')
    or not soul or not spell or not item or not cap or not reserve or not deadline
    or deadline<=os.time() or deadline>os.time()+3600 then return end
T.enabled=true;T.outcome='waiting_for_demand_and_vendor'
local function stop(reason)T.enabled=false;T.busy=false;T.outcome=reason;print('[ai-mmo] purchase_trial outcome='..reason)end
local function number(s,k)return tonumber((s or ''):match('"'..k..'"%s*:%s*(%d+)'))end
function T.tick()
    if not T.enabled then return end
    if os.time()>=deadline then stop('expired_without_attempt');return end
    local F,N,C=AI_MMO.reagent_purchase,AI_MMO.native_sessions,AI_MMO.chat_runtime
    if T.busy or not F or not N or not N.ready or not C or F.busy then return end
    if F.used then stop('attempt_already_consumed');return end
    -- Background observations yield to directed replies during startup pressure.
    if AI_MMO.HTTP_MAX_INFLIGHT and AI_MMO.HTTP_INFLIGHT
        and AI_MMO.HTTP_INFLIGHT>=AI_MMO.HTTP_MAX_INFLIGHT-2 then return end
    if T.retryAfter and os.time()<T.retryAfter then return end
    if not N.enrolled(soul) then stop('buyer_not_enrolled');return end
    local players=GetPlayersInWorld() or {}
    for i=1,math.min(#players,AI_MMO.chat_runtime.MAX_PLAYERS) do
        local p=players[i]
        if C.actor_kind(p)=='playerbot' and AI_MMO.cached_playerbot_soul(p)==soul and N.confirmed(p) then
            local recipe=p:ReadCraftRecipe(spell)
            if not recipe then stop('recipe_unavailable');return end
            local output=recipe.output.item_id
            local ref,boot,generation=C.capture(p),N.boot_id,N.generation(p)
            T.busy=true;local handled=false
            local function ack(status,response)
                if handled then return end;handled=true;T.busy=false
                if not T.enabled then return end
                if status~=200 then
                    T.lookupFailures=(T.lookupFailures or 0)+1
                    print('[ai-mmo] purchase_trial lookup_status='..tostring(status)..' failures='..T.lookupFailures)
                    -- GET has no native effects. Retry only transient failures;
                    -- consent, movement and purchase callbacks remain one-shot.
                    if (status==0 or status==429 or status>=500) and T.lookupFailures<3 then
                        T.retryAfter=os.time()+15;return
                    end
                    stop('demand_lookup_unavailable');return
                end
                T.lookupFailures=0;T.retryAfter=nil
                if os.time()>=deadline then stop('expired_without_attempt');return end
                local actor=C.resolve(ref)
                if not actor or N.boot_id~=boot or N.generation(actor)~=generation or not N.confirmed(actor)
                    or C.actor_kind(actor)~='playerbot' or AI_MMO.cached_playerbot_soul(actor)~=soul then stop('actor_changed');return end
                local demand=AI_MMO.json_get_string(response or '', 'demand_id')
                local version=number(response,'version')
                if not demand then return end -- No active shortage: do not create one.
                if not version or version<1 or number(response,'item_id')~=output then stop('invalid_demand_response');return end
                if not (response or ''):match('"buyer_available"%s*:%s*true') then return end
                local nearby=actor:GetCreaturesInRange(10) or {}
                for j=1,math.min(#nearby,32) do
                    if F.buy(actor,nearby[j],spell,item,demand,version,cap,reserve,stop) then
                        if T.enabled then T.enabled=false;T.outcome='attempt_pending' end
                        return
                    end
                end
                if travel and not T.travelUsed and deadline-os.time()>=300 then
                    if not (response or ''):match('"travel_headroom_available"%s*:%s*true') then return end
                    if not actor:IsAlive() or actor:IsInCombat() or actor:GetGroup() then return end
                    -- Claim before dispatch; uncertainty/restart never repeats the trip.
                    -- This private local marker is not purchase consent or completion.
                    T.travelUsed=true
                    local claimed=os.execute('mkdir -m 700 /azerothcore/env/dist/logs/ai-mmo-reagent-travel-'..trial..'.once 2>/dev/null')
                    if claimed~=true and claimed~=0 then stop('travel_claim_unavailable');return end
                    actor:Whisper('go reagent '..spell..' '..item,0,actor)
                    T.outcome='travel_sent_unacknowledged'
                end
            end
            local function guarded(status,response)
                local ok=pcall(ack,status,response);if not ok then stop('native_api_unavailable')end
            end
            local ok,queued=pcall(AI_MMO.sidecar_request_async,'GET',
                '/living-world/native/purchase-demand?boot_id='..boot..'&item_id='..output..'&output_count='..recipe.output.count
                    ..'&buyer_soul_id='..soul..'&character_guid='..p:GetGUIDLow()..'&generation='..generation,nil,nil,guarded)
            if not ok or not queued then guarded(0,nil) end
            CreateLuaEvent(function()guarded(0,nil)end,(AI_MMO.HTTP_TIMEOUT_MS or 6500)+500,1)
            return
        end
    end
end
CreateLuaEvent(function()local ok=pcall(T.tick);if not ok then stop('native_api_unavailable')end end,5000,0)
