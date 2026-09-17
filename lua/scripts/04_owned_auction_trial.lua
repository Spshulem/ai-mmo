-- One earned-loot listing attempt per realm. Disabled by default. No stock,
-- travel, money, purchases or automatic retry. Native code owns the transaction.
local T={done=false,seen={},pending=false,decisions=0,sequence=0}
-- Fixed aggregate counters only: no actor, item, dialogue or exception text.
local fields={'loot_events','loot_ineligible','loot_other_item','loot_stack_rejected','loot_capacity','loot_no_session','observed','ineligible','stale','inventory_changed','reserve_blocked','no_nearby_creature','not_auctioneer','requested','candidate_failed'}
local counts={}
local lastReport=0
local function count(key)
    counts[key]=math.min(1000000,(counts[key] or 0)+1)
end
function T.report(now)
    if now-lastReport<300 then return false end
    local parts={'[ai-mmo] owned_auction_trial_audit window_seconds='..math.max(0,now-lastReport),
        'done='..(T.done and 1 or 0),'pending='..(T.pending and 1 or 0),'decisions='..T.decisions}
    for _,key in ipairs(fields) do parts[#parts+1]=key..'='..(counts[key] or 0) end
    print(table.concat(parts,' '))
    counts={};lastReport=now
    return true
end
AI_MMO.owned_auction_trial=T
local Chat=AI_MMO.chat_runtime
-- Gathering is not a reason to forbid selling. Protect crafting inputs and
-- linen-stage First Aid; retain a full two stacks even for eligible gatherers.
local professions={164,165,171,197,202,333,755,773}
local function eligible(p)
    if not AI_MMO.is_playerbot_session(p) or not p:IsAlive() or p:IsInCombat() then return false end
    for _,skill in ipairs(professions) do if p:HasSkill(skill) then return false end end
    if p:HasSkill(129) and p:GetSkillValue(129)<80 then return false end
    return not p:HasQuestForItem(2589)
end
function T.observe(p,item,quantity,now)
    -- Only a complete newly looted linen stack; never bootstrap from inventory.
    count('loot_events')
    if T.done then return false end
    -- Loot is evidence, not permission to transact. Combat, a profession or a
    -- current quest can prevent selling NOW, but must not erase earned-stock
    -- provenance before the owning soul can consider it at a safe checkpoint.
    -- Recheck those constraints in quote(), including after model callbacks.
    if not AI_MMO.is_playerbot_session(p) then count('loot_ineligible');return false end
    if item:GetEntry()~=2589 then count('loot_other_item');return false end
    if quantity~=item:GetCount() or quantity<1 or quantity>20 then count('loot_stack_rejected');return false end
    local id=p:GetGUIDLow()
    local n=0
    for key,r in pairs(T.seen) do
        if now-r.at>3600 then T.seen[key]=nil else n=n+1 end
    end
    if n>=400 and not T.seen[id] then count('loot_capacity');return false end
    local actor=Chat.capture(p)
    if not actor then count('loot_no_session');return false end
    T.seen[id]={owner=id,actor=actor,item=item:GetGUIDLow(),count=quantity,bag=item:GetBagSlot(),slot=item:GetSlot(),at=now}
    count('observed')
    return true
end
local function claim(r)
    local path='/azerothcore/env/dist/logs/ai-mmo-owned-auction-trial.once'
    local ok=os.execute('mkdir -m 700 '..path..' 2>/dev/null')
    if ok~=true and ok~=0 then return false end
    local file=io.open(path..'/intent.json','w')
    if not file then return false end
    local written=file:write(string.format(
        '{"source":"native_loot_event","decision_id":"%s","owner":%d,"item":%d,"entry":2589,"count":%d,"money_before":%d,"bid":%d,"buyout":%d,"observed_at":%d,"attempt_at":%d}\n',
        r.decision_id,r.owner,r.item,r.count,r.money,r.bid,r.buyout,r.at,r.attempt))
    local closed=file:close()
    return written~=nil and closed~=nil
end
local function quote(p,auctioneer,now)
    if T.done then return false end
    if not eligible(p) then count('ineligible');return false end
    local r=T.seen[p:GetGUIDLow()]
    if not r or now-r.at>3600 then count('stale');return false end
    -- Evidence belongs to the session that looted the stack, not just its GUID.
    if not Chat.resolve(r.actor) then T.seen[r.owner]=nil;return false end
    local item=p:GetItemByPos(r.bag,r.slot)
    if not item or item:GetGUIDLow()~=r.item or item:GetEntry()~=2589
        or item:GetCount()~=r.count or item:GetOwnerGUID()~=p:GetGUID() then
        count('inventory_changed');T.seen[r.owner]=nil;return false
    end
    -- Fixed trial quote only, not a market-clearing price model.
    r.bid=math.max(1,item:GetSellPrice()*r.count*2)
    r.buyout=r.bid*2
    if r.buyout>10000 or p:GetCoinage()<1100 or p:GetItemCount(2589)-r.count<40 then count('reserve_blocked');return false end
    if bit32.band(auctioneer:GetNPCFlags(),128)==0 then count('not_auctioneer');return false end
    r.money=p:GetCoinage();r.attempt=now
    return r,table.concat({r.owner,r.item,r.count,r.bag,r.slot,r.at,r.bid,r.buyout,r.money,
        auctioneer:GetGUIDLow(),Chat.scope(p)},'|'),item
end
function T.economic_observation(p,r)
    -- Read only carried bag occupancy, not banks/equipment or invented needs.
    -- This is measured context for a choice, never an automatic sell trigger.
    local ok,result=pcall(function()
        local total,occupied=16,0
        for slot=23,38 do if p:GetItemByPos(255,slot) then occupied=occupied+1 end end
        for bag=19,22 do
            local container=p:GetItemByPos(255,bag)
            if container then
                local size=container:GetBagSize()
                if type(size)~='number' or size%1~=0 or size<0 or size>36 then return end
                total=total+size
                for slot=0,size-1 do if p:GetItemByPos(bag,slot) then occupied=occupied+1 end end
            end
        end
        return {source='native_loot_and_inventory',item_id=2589,stack_count=r.count,
            retained_count=p:GetItemCount(2589)-r.count,wallet_copper=p:GetCoinage(),
            bag_slots=total,occupied_slots=occupied,free_slots=total-occupied,buyer_demand='unknown'}
    end)
    if ok then return result end
end
local function bag_snapshot(facts)
    return table.concat({facts.bag_slots,facts.occupied_slots,facts.free_slots,
        facts.retained_count,facts.wallet_copper,facts.item_id,facts.stack_count},':')
end
function T.attempt(p,auctioneer,now,claimOnce)
    local r,snapshot,item=quote(p,auctioneer,now)
    if not r or r.approved~=snapshot then return false end
    r.approved=nil
    T.done=true
    if not (claimOnce or claim)(r) then return false end
    local ok,submitted=pcall(function()return p:SubmitOwnedAuction(auctioneer,item,r.bid,r.buyout)end)
    print('[ai-mmo] owned_auction_trial outcome='..(ok and submitted==true and 'submitted_unconfirmed' or 'rejected_or_indeterminate'))
    return ok and submitted==true
end
function T.request(p,auctioneer,now,claimOnce)
    if T.pending or T.decisions>=8 then return false end
    local r,snapshot=quote(p,auctioneer,now)
    if not r or r.decided then return false end
    local observation=T.economic_observation(p,r)
    if not observation then count('candidate_failed');return false end
    local bags=bag_snapshot(observation)
    r.decided=true;T.decisions=T.decisions+1;T.sequence=T.sequence+1
    count('requested')
    local id=string.format('%08x-%04x-4000-8000-%012x',now,T.sequence,r.owner)
    local auctioneerGuid=auctioneer:GetGUIDLow()
    local job={stage='deciding'};T.pending=job
    local function current()
        if T.pending~=job or T.done or T.seen[r.owner]~=r then return end
        local livePlayer=Chat.resolve(r.actor)
        if not livePlayer then return end
        -- Never dereference captured Player/Creature userdata after HTTP. The
        -- auctioneer may despawn or the player may move while inference runs.
        for _,liveAuctioneer in ipairs(livePlayer:GetCreaturesInRange(5) or {}) do
            if liveAuctioneer:GetGUIDLow()==auctioneerGuid then
                local record,fresh=quote(livePlayer,liveAuctioneer,os.time())
                local currentFacts=record==r and T.economic_observation(livePlayer,r) or nil
                if fresh==snapshot and currentFacts and bag_snapshot(currentFacts)==bags then return livePlayer,liveAuctioneer end
                return
            end
        end
    end
    local function finish()if T.pending==job then T.pending=false end end
    AI_MMO.sidecar_post_async('/soul/authority/decide',{
        decision_id=id,character_guid=r.owner,player_guid=r.owner,channel='activity',
        message='You observed earned inventory and a nearby auctioneer. Decide whether selling this stack now serves your goal, or keep it and continue your work.',
        snapshot=snapshot,economic_observation=observation,
        context=('Source: native loot and inventory. Not human chat or a sale receipt. Retain at least 40 linen and native deposit reserve. Buyer demand is unknown. Current activity: '..
            (AI_MMO.soul_progress and AI_MMO.soul_progress.describe(p) or 'unavailable; do not invent a current task')):sub(1,4000),
        options={{action='list_auction',description=string.format('Attempt listing earned item GUID %d, linen entry 2589, count %d, starting bid %d copper, buyout %d copper, for 12 hours; wallet %d copper. Price is a trial quote, not observed market value.',r.item,r.count,r.bid,r.buyout,r.money)}},
    },nil,function(code,raw)
        if T.pending~=job or job.stage~='deciding' then return end
        job.stage='decided'
        if not current() then finish();return end
        if code~=200 or AI_MMO.json_get_string(raw or '', 'choice')~='accept'
          or AI_MMO.json_get_string(raw or '', 'action')~='list_auction' then
            print('[ai-mmo] owned_auction_trial decision=declined_or_unavailable');finish();return
        end
        job.stage='claiming'
        AI_MMO.sidecar_post_async('/soul/authority/claim',{
            decision_id=id,character_guid=r.owner,player_guid=r.owner,snapshot=snapshot,
        },nil,function(claimCode,body)
            if T.pending~=job or job.stage~='claiming' then return end
            job.stage='claimed'
            local livePlayer,liveAuctioneer=current()
            if not livePlayer or claimCode~=200 or AI_MMO.json_get_string(body or '', 'action')~='list_auction' then finish();return end
            r.approved=snapshot
            r.decision_id=id
            local ok,result=pcall(T.attempt,livePlayer,liveAuctioneer,os.time(),claimOnce)
            AI_MMO.sidecar_post_async('/soul/authority/receipt',{
                decision_id=id,character_guid=r.owner,player_guid=r.owner,
                outcome=ok and (result and 'issued' or 'rejected') or 'unknown',
            },nil,function()end)
            finish()
        end)
    end)
    CreateLuaEvent(finish,60000,1)
    return true
end
function T.poll(now,claimOnce)
    if T.done or T.pending then return end
    for id,r in pairs(T.seen) do
        local p=now-r.at<=3600 and Chat.resolve(r.actor) or nil
        if not p then count('stale');T.seen[id]=nil
        else
            local ok=pcall(function()
                if not eligible(p) then count('ineligible');return end
                local nearby=p:GetCreaturesInRange(5) or {}
                if #nearby==0 then count('no_nearby_creature') end
                for i=1,math.min(#nearby,12) do
                    T.request(p,nearby[i],now,claimOnce)
                    if T.done or T.pending then return end
                end
            end)
            if not ok then count('candidate_failed') end
        end
        if T.done or T.pending then return end
    end
end
if os.getenv('AI_MMO_OWNED_AUCTION_TRIAL')=='1' then
    print('[ai-mmo] owned_auction_trial loaded; fresh_callback_actors=true; callback_phases=true; one_shot=true')
    lastReport=os.time()
    RegisterPlayerEvent(32,function(_,p,item,count)
        local ok=pcall(T.observe,p,item,count,os.time())
        if not ok then print('[ai-mmo] owned_auction_trial observation_failed') end
    end)
    CreateLuaEvent(function()local now=os.time();T.poll(now);T.report(now)end,30000,0)
end
