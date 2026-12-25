-- On-demand observations and authenticated planning. No autonomous job timer,
-- casting, inventory mutation or spending authority.
local F={}
AI_MMO.profession_observation=F
-- Policy targets express desired stock, not earned inventory or purchases.
-- Count banked stock too so parked materials do not create artificial demand.
function F.replenishment(player,targets)
    local N=AI_MMO.native_sessions
    if not N or not N.confirmed or not N.confirmed(player) or type(targets)~='table' or #targets>16 then return end
    local ok,result=pcall(function()
        local demand,seen={},{}
        for _,target in ipairs(targets) do
            if type(target)~='table' then return end
            local id,wanted=target.item_id,target.desired_count
            if type(id)~='number' or id<=0 or id%1~=0 or id>4294967295 or seen[id]
                or type(wanted)~='number' or wanted<1 or wanted>20 or wanted%1~=0 then return end
            seen[id]=true
            if player:CanUseItem(id) then
                local owned=player:GetItemCount(id,true)
                if type(owned)~='number' or owned<0 or owned%1~=0 then return end
                if owned<wanted then
                    local f=io.open('/proc/sys/kernel/random/uuid','r');if not f then return end
                    local uuid=f:read('*l');f:close()
                    if not uuid or #uuid~=36 or uuid:find('[^0-9a-f%-]') then return end
                    demand[#demand+1]={demand_id=uuid,item_id=id,remaining=wanted-owned,expires_ms=os.time()*1000+30000,
                        inventory_already_credited=true}
                end
            end
        end
        return demand
    end)
    if ok then return result end
end
function F.planReplenishment(player,recipeIds,reserves,targets,expectedVersion,callback)
    local demand=F.replenishment(player,targets)
    if not demand or #demand==0 then return false end
    return F.plan(player,recipeIds,reserves,demand,expectedVersion,callback)
end
local function plan(player,recipeIds,reserves,demand,expectedVersion,callback,current,supplyItemIds)
    if F.busy or type(callback)~='function' or type(expectedVersion)~='number'
        or expectedVersion<0 or expectedVersion%1~=0
        or (not current and (type(demand)~='table' or #demand>100)) then return false end
    local snapshot=F.snapshot(player,recipeIds,reserves,supplyItemIds)
    if not snapshot then return false end
    local observedReserves={}
    for _,v in ipairs(snapshot.reserves or {})do observedReserves[v.item_id]=v.count end
    local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
    local ref=C.capture(player);local boot=N.boot_id;local generation=N.generation(player)
    local soul=AI_MMO.cached_playerbot_soul(player)
    if not soul or not N.enrolled(soul) then return false end
    local body={boot_id=boot,soul_id=soul,character_guid=player:GetGUIDLow(),generation=generation,
        expected_version=expectedVersion,snapshot=snapshot,demand=demand}
    F.busy=true;local finished=false
    local function finish(status,response)
        if finished then return end;finished=true;F.busy=false
        local actor=C.resolve(ref)
        if not actor or N.boot_id~=boot or N.generation(actor)~=generation or not N.confirmed(actor)
            or AI_MMO.cached_playerbot_soul(actor)~=soul then return end
        -- Return a planning response only. The caller may never treat this as
        -- casting permission, reserved inventory, demand proof or output credit.
        if current and supplyItemIds and AI_MMO.supply_jobs then
            pcall(AI_MMO.supply_jobs.consider,actor,status==200 and response or nil,expectedVersion,observedReserves)
        end
        callback(status==200 and response or nil)
    end
    local path=current and '/living-world/native/profession-plan-current' or '/living-world/native/profession-plan'
    local ok,queued=pcall(AI_MMO.sidecar_post_async,path,body,nil,finish)
    if not ok or not queued then finish(0,nil) end
    CreateLuaEvent(function()finish(0,nil)end,10000,1)
    return ok and queued==true
end
function F.plan(player,recipeIds,reserves,demand,expectedVersion,callback)
    return plan(player,recipeIds,reserves,demand,expectedVersion,callback,false)
end
-- Demand comes from fresh enrolled native sessions, not caller-supplied wishes.
function F.planCurrent(player,recipeIds,reserves,expectedVersion,callback)
    return plan(player,recipeIds,reserves,nil,expectedVersion,callback,true)
end
-- Supply-only work does not require the supplier to know a crafting recipe.
-- Explicit item IDs and reserves bound observation; current demand stays server-owned.
function F.planSupplyCurrent(player,itemIds,reserves,expectedVersion,callback)
    return plan(player,{},reserves,nil,expectedVersion,callback,true,itemIds)
end
function F.snapshot(player,recipeIds,reserves,supplyItemIds)
    local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
    if not N or not N.confirmed or not N.confirmed(player) or C.actor_kind(player)~='playerbot'
        or type(recipeIds)~='table' or #recipeIds>16 or type(reserves)~='table'
        or (supplyItemIds~=nil and (type(supplyItemIds)~='table' or #supplyItemIds>16))
        or (#recipeIds==0 and (not supplyItemIds or #supplyItemIds==0)) then return end
    local ok,result=pcall(function()
        local recipes,skills,seen,needed,tracked={}, {}, {}, {}, {}
        local supplySeen={}
        for _,id in ipairs(supplyItemIds or {}) do
            if type(id)~='number' or id<=0 or id%1~=0 or id>4294967295 or supplySeen[id] then return end
            supplySeen[id]=true;tracked[id]=true
            -- An explicit supply request must always state its reserve, even
            -- when no stock is presently in the bags.
            needed[id]=true
        end
        for _,id in ipairs(recipeIds) do
            if type(id)~='number' or id<=0 or id%1~=0 or id>4294967295 or seen[id] then return end
            seen[id]=true
            local recipe=player:ReadCraftRecipe(id)
            if recipe then
                recipes[#recipes+1]=recipe
                skills[recipe.skill_id]=player:GetSkillValue(recipe.skill_id)
                tracked[recipe.output.item_id]=true
                for _,r in ipairs(recipe.reagents) do needed[r.item_id]=true;tracked[r.item_id]=true end
            end
        end
        local counts={}
        local function observe(bag,slot)
            local item=player:GetItemByPos(bag,slot)
            if not item then return end
            local id=item:GetEntry()
            -- Equipped/banked stock is never scanned. Trading and quest checks
            -- protect bound items and currently needed quest materials.
            if tracked[id] and item:CanBeTraded() and not item:IsSoulBound()
                and not item:IsBoundAccountWide() and not player:HasQuestForItem(id) then
                counts[id]=(counts[id] or 0)+item:GetCount()
            end
        end
        for slot=23,38 do observe(255,slot) end
        for bag=19,22 do
            local container=player:GetItemByPos(255,bag)
            if container then
                local size=container:GetBagSize()
                if type(size)~='number' or size<0 or size>36 or size%1~=0 then return end
                for slot=0,size-1 do observe(bag,slot) end
            end
        end
        local inventory,protected,skillRows={}, {}, {}
        for id,count in pairs(counts) do
            if count>100000 then return end
            inventory[#inventory+1]={item_id=id,count=count}
        end
        for id in pairs(tracked) do
            -- Reagents and existing output require explicit reserves. An absent
            -- output has no stock to protect; never assume owned output is free.
            local count=reserves[id]
            if count==nil and not needed[id] and not counts[id] then count=0 end
            if type(count)~='number' or count<0 or count%1~=0 or count>100000 then return end
            protected[#protected+1]={item_id=id,count=count}
        end
        for id,rank in pairs(skills) do skillRows[#skillRows+1]={skill_id=id,rank=rank} end
        local function ordered(a,b)return a.item_id<b.item_id end
        table.sort(inventory,ordered);table.sort(protected,ordered)
        table.sort(skillRows,function(a,b)return a.skill_id<b.skill_id end)
        return {observed_ms=os.time()*1000,recipes=recipes,skills=skillRows,inventory=inventory,reserves=protected}
    end)
    if ok then return result end -- Missing native APIs are unavailable, not fabricated stock.
end
