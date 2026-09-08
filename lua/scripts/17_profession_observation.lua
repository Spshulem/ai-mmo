-- On-demand world-thread observations only. No timer, HTTP, cast or item writes.
local F={}
AI_MMO.profession_observation=F
function F.plan(player,recipeIds,reserves,demand,expectedVersion,callback)
    if F.busy or type(callback)~='function' or type(expectedVersion)~='number'
        or expectedVersion<0 or expectedVersion%1~=0 or type(demand)~='table' or #demand>100 then return false end
    local snapshot=F.snapshot(player,recipeIds,reserves)
    if not snapshot then return false end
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
        callback(status==200 and response or nil)
    end
    local ok,queued=pcall(AI_MMO.sidecar_post_async,'/living-world/native/profession-plan',body,nil,finish)
    if not ok or not queued then finish(0,nil) end
    CreateLuaEvent(function()finish(0,nil)end,10000,1)
    return ok and queued==true
end
function F.snapshot(player,recipeIds,reserves)
    local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
    if not N or not N.confirmed or not N.confirmed(player) or C.actor_kind(player)~='playerbot'
        or type(recipeIds)~='table' or #recipeIds==0 or #recipeIds>16 or type(reserves)~='table' then return end
    local ok,result=pcall(function()
        local recipes,skills,seen,needed={}, {}, {}, {}
        for _,id in ipairs(recipeIds) do
            if type(id)~='number' or id<=0 or id%1~=0 or id>4294967295 or seen[id] then return end
            seen[id]=true
            local recipe=player:ReadCraftRecipe(id)
            if recipe then
                recipes[#recipes+1]=recipe
                skills[recipe.skill_id]=player:GetSkillValue(recipe.skill_id)
                for _,r in ipairs(recipe.reagents) do needed[r.item_id]=true end
            end
        end
        local counts={}
        local function observe(bag,slot)
            local item=player:GetItemByPos(bag,slot)
            if not item then return end
            local id=item:GetEntry()
            -- Equipped/banked stock is never scanned. Trading and quest checks
            -- protect bound items and currently needed quest materials.
            if needed[id] and item:CanBeTraded() and not item:IsSoulBound()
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
        for id in pairs(needed) do
            -- Explicit reserves are mandatory for every observed reagent.
            local count=reserves[id]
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
