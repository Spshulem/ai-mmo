-- On-demand single-cast producer. No grants, repeat crafting or sale credit.
local F={busy=false,used=false};AI_MMO.craft_production=F
local trial=os.getenv('LIVING_WORLD_PRODUCTION_TRIAL_ID') or ''
local rejection={evidence_missing=true,evidence_integrity=true,profession_not_preferred=true,
    offer_stale_or_unfunded=true,evidence_scope=true,body_changed=true,event_reused=true,
    stale_evidence=true,agreement_missing=true,agreement_integrity=true,consent_changed=true,
    offer_identity_changed=true,offer_after_dispatch=true,result_mismatch=true,
    proposal_outside_trial=true,unsupported_transition=true,actor_changed=true}
local function integer(n,min,max)return type(n)=='number' and n%1==0 and n>=min and n<=max end
local function validId(v)return type(v)=='string' and #v==36 and not v:find('[^0-9a-f%-]') end
local function uuid()
    local f=io.open('/proc/sys/kernel/random/uuid','r');if not f then return end
    local id=f:read('*l');f:close();if validId(id) then return id end
end
function F.craft(player,spell,demandId,demandVersion,reserves,callback)
    local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
    local decode,equal=AI_MMO.production_decode,AI_MMO.production_equal
    if F.busy or F.used or not validId(trial) or not validId(demandId)
        or os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1' or type(callback)~='function'
        or not integer(spell,1,4294967295) or not integer(demandVersion,1,9007199254740991)
        or type(reserves)~='table' or not decode or not equal or not N or not C
        or not N.confirmed(player) or C.actor_kind(player)~='playerbot' then return false end
    local soul=AI_MMO.cached_playerbot_soul(player)
    if not soul or not N.enrolled(soul) then return false end
    local ok,recipe,rank,inventory,outputBefore=pcall(function()
        local r=player:ReadCraftRecipe(spell);if type(r)~='table' then return end
        local stock={}
        for _,v in ipairs(r.reagents or {}) do stock[#stock+1]={item_id=v.item_id,count=player:GetItemCount(v.item_id,false)} end
        return r,player:GetSkillValue(r.skill_id),stock,player:GetItemCount(r.output.item_id,false)
    end)
    if not ok or type(recipe)~='table' or recipe.spell_id~=spell or not integer(recipe.skill_id,1,4294967295)
        or not integer(rank,1,450) or not integer(recipe.required_rank,1,rank)
        or not integer(outputBefore,0,100000) or not integer(recipe.output.item_id,1,4294967295)
        or not integer(recipe.output.count,1,100000) or outputBefore+recipe.output.count>100000
        or #inventory<1 or #inventory>8 then return false end
    local inputs,seen={},{}
    for i,v in ipairs(recipe.reagents) do
        local reserve=reserves[v.item_id];if reserve==nil then reserve=0 end
        if not integer(v.item_id,1,4294967295) or seen[v.item_id] or v.item_id==recipe.output.item_id
            or not integer(v.count,1,100000) or not integer(reserve,0,100000)
            or not integer(inventory[i].count,v.count+reserve,100000) then return false end
        seen[v.item_id]=true;inputs[i]={item_id=v.item_id,count=v.count,reserve=reserve}
    end
    for id in pairs(reserves) do if not seen[id] then return false end end
    local event,acceptId,operation,receiptId=uuid(),uuid(),uuid(),uuid()
    if not event or not acceptId or not operation or not receiptId then return false end
    local ref=C.capture(player);local boot,generation=N.boot_id,N.generation(player)
    local guid,map,instance=player:GetGUIDLow(),player:GetMapId(),player:GetInstanceId()
    local observed=os.time()*1000;local finished=false
    local terms={kind='craft_production',spell_id=spell,skill_id=recipe.skill_id,demand_id=demandId,
        demand_version=demandVersion,inputs=inputs,output={item_id=recipe.output.item_id,count=recipe.output.count}}
    F.busy=true;F.used=true
    local function current()
        local p=C.resolve(ref)
        if p and N.boot_id==boot and N.generation(p)==generation and N.confirmed(p)
            and C.actor_kind(p)=='playerbot' and AI_MMO.cached_playerbot_soul(p)==soul
            and p:GetGUIDLow()==guid and p:GetMapId()==map and p:GetInstanceId()==instance then return p end
    end
    local function finish(result)
        if finished then return end;finished=true;F.busy=false;callback(result)
    end
    local function post(path,body,cb)
        local handled=false
        local function ack(status,response)
            if finished or handled then return end;handled=true
            local decoded=decode(response)
            if status~=200 then
                local code=type(decoded)=='table' and decoded.code or nil
                local stage=type(decoded)=='table' and decoded.stage or nil
                if rejection[code] and stage==path and integer(status,400,599) then
                    finish('transport_'..path..'_http_'..status..'_'..code)
                else finish('transport_unconfirmed') end
                return
            end
            if type(decoded)~='table' then finish('transport_unconfirmed');return end
            cb(decoded)
        end
        local sent,queued=pcall(AI_MMO.sidecar_post_async,'/living-world/native/production/'..path,body,nil,ack)
        if not sent or not queued then ack(0,nil) end
        CreateLuaEvent(function()ack(0,nil)end,4000,1)
    end
    local function identity()
        return {operation_id=operation,commitment_id=trial,boot_id=boot,soul_id=soul,character_guid=guid,
            generation=generation,expected_version=1,spell_id=spell,skill_id=recipe.skill_id}
    end
    post('evidence',{kind='craft_production_offer',event_id=event,commitment_id=trial,decision='craft',boot_id=boot,
        soul_id=soul,character_guid=guid,generation=generation,observed_ms=observed,terms=terms,
        known_recipe=true,skill_rank=rank,required_rank=recipe.required_rank,inventory=inventory,attempted=false},function()
        if not current() then finish('actor_changed');return end
        post('propose',{commitment_id=trial,source_event_id=event,participants={soul},terms=terms,deadline_ms=observed+30000},function(r)
            if r.state~='proposed' or r.version~=0 then finish('proposal_unconfirmed');return end
            post('accept',{operation_id=acceptId,commitment_id=trial,expected_version=0,actor_soul_id=soul,evidence_id=event,action='accept'},function(r)
                if not current() or r.state~='accepted' or r.version~=1 then finish('consent_unconfirmed');return end
                local intent=identity();intent.issued_ms=os.time()*1000;intent.expires_ms=observed+30000
                intent.demand_id=demandId;intent.demand_version=demandVersion;intent.inputs=inputs;intent.output=terms.output
                post('dispatch',intent,function(r)
                    if r.command_authorized~=true or r.duplicate~=false or not equal(r.intent,intent) then finish('dispatch_not_authorized');return end
                    local p=current()
                    if not p or os.time()*1000>=intent.expires_ms then finish('dispatch_expired');return end
                    local valid,reader=pcall(function()
                        local fresh=p:ReadCraftRecipe(spell)
                        if not equal(fresh,recipe) or p:GetSkillValue(recipe.skill_id)~=rank
                            or p:GetItemCount(recipe.output.item_id,false)~=outputBefore then return end
                        for _,stock in ipairs(inventory) do if p:GetItemCount(stock.item_id,false)~=stock.count then return end end
                        return p:StartCraftRecipe(spell,trial)
                    end)
                    -- Native exceptions, nil returns and lost results are never retried.
                    if not valid or type(reader)~='function' then finish('native_indeterminate');return end
                    local function poll()
                        if finished then return end
                        local live=current()
                        if not live or os.time()*1000>=intent.expires_ms then finish('native_indeterminate');return end
                        local readOk,state=pcall(reader)
                        if not readOk then finish('native_indeterminate');return end
                        if state=='pending' then CreateLuaEvent(poll,250,1);return end
                        if state~='succeeded' then finish('cast_failed');return end
                        local receipt=identity();receipt.format='native-craft-production-v1';receipt.observed_ms=os.time()*1000
                        receipt.attempted=true;receipt.cast_succeeded=true;receipt.skill_before=rank;receipt.inputs={}
                        local measured=pcall(function()
                            receipt.skill_after=live:GetSkillValue(recipe.skill_id)
                            assert(integer(receipt.skill_after,rank,math.min(rank+1,450)))
                            for i,v in ipairs(inputs) do
                                local after=live:GetItemCount(v.item_id,false)
                                assert(integer(after,v.reserve,100000) and inventory[i].count-after==v.count)
                                receipt.inputs[i]={item_id=v.item_id,before=inventory[i].count,after=after}
                            end
                            local after=live:GetItemCount(recipe.output.item_id,false)
                            assert(after-outputBefore==recipe.output.count)
                            receipt.output={item_id=recipe.output.item_id,before=outputBefore,after=after}
                        end)
                        if not measured then finish('inventory_unreconciled');return end
                        post('evidence',{kind='craft_production_result',event_id=operation,receipt=receipt},function()
                            post('settle',{receipt_id=receiptId,receipt=receipt},function(result)
                                finish(result.state=='fulfilled' and 'crafted_and_reconciled' or 'settlement_unconfirmed')
                            end)
                        end)
                    end
                    poll()
                end)
            end)
        end)
    end)
    return true
end
