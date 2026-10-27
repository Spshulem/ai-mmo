-- On-demand only. No vendor teleportation, grants, or automatic economy credit.
local F={busy=false,used=false}
AI_MMO.reagent_purchase=F
local trial=os.getenv('LIVING_WORLD_PURCHASE_TRIAL_ID') or ''
local function integer(n,min,max)return type(n)=='number' and n%1==0 and n>=min and n<=max end
local function uuid()
    local f=io.open('/proc/sys/kernel/random/uuid','r');if not f then return end
    local id=f:read('*l');f:close()
    if id and #id==36 and not id:find('[^0-9a-f%-]') then return id end
end
local function number(s,k)return tonumber((s or ''):match('"'..k..'"%s*:%s*(%d+)'))end
function F.buy(player,vendor,spell,item,demandId,demandVersion,maxCost,reserve,callback)
    local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
    if F.busy or F.used or #trial~=36 or trial:find('[^0-9a-f%-]')
        or os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1' or type(callback)~='function'
        or type(demandId)~='string' or #demandId~=36 or demandId:find('[^0-9a-f%-]')
        or not integer(demandVersion,1,9007199254740991) or not integer(item,1,4294967295)
        or not integer(spell,1,4294967295) or not integer(maxCost,0,2147483647)
        or not integer(reserve,0,2147483647) or not N or not N.confirmed(player)
        or not C or C.actor_kind(player)~='playerbot' then return false end
    local soul=AI_MMO.cached_playerbot_soul(player)
    if not soul or not N.enrolled(soul) then return false end
    local ok,q,recipe,rank=pcall(function()
        local recipe=player:ReadCraftRecipe(spell)
        if not recipe then return end
        return player:QuoteCraftReagent(vendor,spell,item,maxCost,reserve),recipe,player:GetSkillValue(recipe.skill_id)
    end)
    if not ok or type(q)~='table' or type(recipe)~='table' or q.attempted~=false
        or q.spell_id~=spell or q.item_id~=item or not integer(q.vendor_slot,0,4095)
        or not integer(q.buy_count,1,20) or not integer(q.owned_before,0,100000)
        or not integer(rank,1,450) or not integer(q.quoted_cost,0,maxCost)
        or not integer(q.money_before,q.quoted_cost+reserve,2147483647) then return false end
    local needed=0
    for _,input in ipairs(recipe.reagents or {}) do
        if input.item_id==item then
            if needed~=0 or not integer(input.count,1,100000) then return false end
            needed=input.count
        end
    end
    if needed==0 or q.owned_before+q.buy_count>needed then return false end
    local event,acceptId,operation,receiptId=uuid(),uuid(),uuid(),uuid()
    if not event or not acceptId or not operation or not receiptId then return false end
    local ref=C.capture(player);local boot=N.boot_id;local generation=N.generation(player)
    local guid,vendorGuid,vendorEntry=player:GetGUIDLow(),vendor:GetGUIDLow(),vendor:GetEntry()
    local map,instance=player:GetMapId(),player:GetInstanceId()
    local observed=os.time()*1000;local finished=false
    F.busy=true;F.used=true -- One attempt per configured trial, including uncertain transport.
    local function current()
        local p=C.resolve(ref)
        if p and N.boot_id==boot and N.generation(p)==generation and N.confirmed(p)
            and C.actor_kind(p)=='playerbot' and AI_MMO.cached_playerbot_soul(p)==soul
            and p:GetGUIDLow()==guid and p:GetMapId()==map and p:GetInstanceId()==instance then return p end
    end
    local function finish(outcome)
        if finished then return end;finished=true;F.busy=false;callback(outcome)
    end
    local function post(path,body,cb)
        local handled=false
        local function ack(status,response)
            if finished or handled then return end;handled=true
            if status~=200 then finish('unconfirmed');return end
            cb(response or '')
        end
        local sent,queued=pcall(AI_MMO.sidecar_post_async,'/living-world/native/purchase/'..path,body,nil,ack)
        if not sent or not queued then ack(0,nil) end
        CreateLuaEvent(function()ack(0,nil)end,4000,1)
    end
    local function identity()
        return {operation_id=operation,commitment_id=trial,boot_id=boot,expected_version=1,
            soul_id=soul,character_guid=guid,generation=generation,vendor_guid=vendorGuid,spell_id=spell,item_id=item,vendor_slot=q.vendor_slot}
    end
    local offer={kind='reagent_purchase_offer',event_id=event,commitment_id=trial,decision='buy_reagent',boot_id=boot,
        soul_id=soul,character_guid=guid,generation=generation,vendor_guid=vendorGuid,vendor_slot=q.vendor_slot,
        spell_id=spell,item_id=item,recipe=recipe,skill_rank=rank,buy_count=q.buy_count,owned_before=q.owned_before,needed_count=needed,
        demand_id=demandId,demand_version=demandVersion,observed_ms=observed,quoted_cost=q.quoted_cost,
        money_before=q.money_before,max_cost=maxCost,reserve_gold=reserve,attempted=false}
    post('evidence',offer,function()
        if not current() then finish('actor_changed');return end
        post('propose',{commitment_id=trial,source_event_id=event,participants={soul},
            terms={kind='reagent_purchase',spell_id=spell,item_id=item,buy_count=q.buy_count,needed_count=needed,max_cost=maxCost,reserve_gold=reserve},deadline_ms=observed+30000},function(response)
            if AI_MMO.json_get_string(response,'state')~='proposed' or number(response,'version')~=0 then finish('proposal_unconfirmed');return end
            post('accept',{operation_id=acceptId,commitment_id=trial,expected_version=0,actor_soul_id=soul,evidence_id=event,action='accept'},function(response)
                if not current() or AI_MMO.json_get_string(response,'state')~='accepted' or number(response,'version')~=1 then finish('consent_unconfirmed');return end
                local intent=identity();intent.issued_ms=os.time()*1000;intent.expires_ms=observed+30000
                intent.buy_count=q.buy_count;intent.needed_count=needed;intent.owned_before=q.owned_before
                intent.quoted_cost=q.quoted_cost;intent.max_cost=maxCost;intent.reserve_gold=reserve
                post('dispatch',intent,function(response)
                    if not response:match('"command_authorized"%s*:%s*true') or not response:match('"duplicate"%s*:%s*false') then finish('dispatch_not_authorized');return end
                    for k,v in pairs(intent) do
                        if (type(v)=='number' and number(response,k)~=v) or (type(v)=='string' and AI_MMO.json_get_string(response,k)~=v) then finish('dispatch_changed');return end
                    end
                    local p=current()
                    if not p or os.time()*1000>=intent.expires_ms then finish('dispatch_expired');return end
                    -- Resolve a fresh nearby creature; never retain a native pointer across HTTP callbacks.
                    local valid,result=pcall(function()
                        for _,npc in ipairs(p:GetCreaturesInRange(10,vendorEntry) or {}) do
                            if npc:GetGUIDLow()==vendorGuid then
                                local currentRecipe=p:ReadCraftRecipe(spell)
                                if not currentRecipe or currentRecipe.skill_id~=recipe.skill_id
                                    or currentRecipe.output.item_id~=recipe.output.item_id or currentRecipe.output.count~=recipe.output.count then return end
                                local fresh=p:QuoteCraftReagent(npc,spell,item,maxCost,reserve)
                                if not fresh or fresh.attempted~=false then return end
                                for _,key in ipairs({'quoted_cost','spell_id','item_id','vendor_slot','buy_count','owned_before'}) do
                                    if fresh[key]~=q[key] then return end
                                end
                                return p:BuyCraftReagent(npc,spell,item,maxCost,reserve)
                            end
                        end
                    end)
                    -- No retries after entering the native call, even if it threw or returned nil.
                    if not valid or type(result)~='table' then finish('native_indeterminate');return end
                    local r=identity();r.format='native-reagent-purchase-v1';r.observed_ms=os.time()*1000
                    r.attempted=result.attempted;r.buy_count=result.buy_count;r.owned_before=result.owned_before;r.owned_after=result.owned_after
                    r.quoted_cost=result.quoted_cost;r.money_before=result.money_before;r.money_after=result.money_after
                    post('evidence',{kind='reagent_purchase_result',event_id=operation,receipt=r},function()
                        post('settle',{receipt_id=receiptId,receipt=r},function(response)
                            finish(AI_MMO.json_get_string(response,'state')=='fulfilled' and 'purchased_and_paid' or 'settlement_unconfirmed')
                        end)
                    end)
                end)
            end)
        end)
    end)
    return true
end
