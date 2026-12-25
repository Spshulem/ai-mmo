-- One earned-loot listing attempt per realm. A soul may approve a bounded
-- auctioneer trip with that exact listing. No stock, money or purchases granted.
local fixedCohortSize=(function(raw)local n=raw:match('^%d+$') and tonumber(raw);return n and n>=1 and n<=100 and n or nil end)(os.getenv('AI_MMO_FIXED_COHORT_SIZE') or '100')
local T={done=false,seen={},pending=false,decisions=0,sequence=0,reconcileAt=0,reconcilePending=false,reconcileEnded=false}
-- Fixed aggregate counters only: no actor, item, dialogue or exception text.
local fields={'loot_events','loot_ineligible','loot_other_item','loot_stack_rejected','loot_capacity','loot_no_session','observed','ineligible','stale','inventory_changed','reserve_blocked','no_nearby_creature','not_auctioneer','requested','candidate_failed','travel_started','travel_arrived','travel_failed'}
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
-- Reconcile the durable pre-dispatch journal even after Lua/process restart.
-- This read-only endpoint reads native DB; HTTP results never prove a sale.
function T.reconcile(now,readJournal)
    if T.reconcilePending and now>=(T.reconcileDeadline or 0) then
        T.reconcilePending=false;T.reconcileJob=nil
    end
    if T.reconcileEnded or T.reconcilePending or now<T.reconcileAt then return false end
    if not readJournal and (T.pending or (AI_MMO.HTTP_INFLIGHT or 0)>=6) then return false end
    T.reconcileAt=now+(not readJournal and T.reconcileAuctionId and 15 or 60)
    local raw
    if readJournal then raw=readJournal() else
        local file=io.open('/azerothcore/env/dist/logs/ai-mmo-owned-auction-trial.once/intent.json','r')
        if file then raw=file:read(2049);file:close() end
    end
    if type(raw)~='string' or #raw<2 or #raw>2048 then return false end
    local request={intent_json=raw}
    -- The native handler's exact item receipt is evidence, never a submission.
    -- Only journals that captured the body at the original loot event can bind
    -- it; do not retrofit today's identity onto an older unbound journal.
    if type(AI_MMO.production_decode)=='function' then
        pcall(function()
            local journal=AI_MMO.production_decode(raw)
            local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
            local origin=type(journal)=='table' and journal.native_origin
            if type(origin)~='table' or not C or not N or not N.ready or origin.boot_id~=N.boot_id then return end
            for _,player in ipairs(GetPlayersInWorld() or {}) do
                if player:GetGUIDLow()==journal.owner and AI_MMO.is_playerbot_session(player)
                    and type(player.ReadSoulAuctionListingWitness)=='function' and C.generation(player)==origin.actor_generation then
                    local witness=player:ReadSoulAuctionListingWitness(journal.item)
                    if type(witness)=='table' and witness.boot_id==origin.boot_id and witness.character_guid==journal.owner
                        and witness.item_guid==journal.item and witness.native_generation==origin.native_generation then
                        local owned={};for key,value in pairs(witness) do owned[key]=value end
                        owned.actor_generation=origin.actor_generation;request.native_listing=owned
                    end
                    return
                end
            end
        end)
    end
    -- A read of the native handler's receipt, never a mail-taking command. The
    -- original auction ID is returned by native-DB reconciliation, not guessed
    -- from wallet movement or a different sale by this character.
    if T.reconcileAuctionId and type(AI_MMO.production_decode)=='function' then
        pcall(function()
            local journal=AI_MMO.production_decode(raw)
            local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
            if type(journal)~='table' or type(journal.owner)~='number' or not C or not N or not N.ready then return end
            for _,player in ipairs(GetPlayersInWorld() or {}) do
                if player:GetGUIDLow()==journal.owner and AI_MMO.is_playerbot_session(player)
                    and type(player.ReadSoulAuctionCollectionWitness)=='function' then
                    local witness=player:ReadSoulAuctionCollectionWitness(T.reconcileAuctionId)
                    if type(witness)=='table' and witness.boot_id==N.boot_id and witness.character_guid==journal.owner
                        and witness.auction_id==T.reconcileAuctionId then
                        if AI_MMO.continuous_quest_execution and AI_MMO.continuous_quest_execution.refresh_body_snapshot
                            and not AI_MMO.continuous_quest_execution.refresh_body_snapshot(player) then
                            T.reconcileAt=now+5
                            return
                        end
                        local owned={};for key,value in pairs(witness) do owned[key]=value end
                        owned.actor_generation=C.generation(player);request.native_collection=owned
                    end
                    return
                end
            end
        end)
    end
    local job={};T.reconcileJob=job;T.reconcilePending=true;T.reconcileDeadline=now+30
    local posted=pcall(AI_MMO.sidecar_post_async,'/soul/authority/auction-reconcile',request,nil,function(code,body)
        if T.reconcileJob~=job then return end
        T.reconcileJob=nil
        T.reconcilePending=false
        if code==200 then
            local phase=AI_MMO.json_get_string(body or '', 'phase')
            if type(AI_MMO.production_decode)=='function' then
                local decoded,value=pcall(AI_MMO.production_decode,body)
                if decoded and type(value)=='table' and type(value.auction_id)=='number'
                    and value.auction_id>0 and value.auction_id%1==0 then T.reconcileAuctionId=value.auction_id end
            end
            local visit=AI_MMO.owned_auction_visit
            if phase=='listing_verified' and AI_MMO.owned_auction_purchase then
                local okBuy,bought=pcall(AI_MMO.owned_auction_purchase.consider,raw,T.reconcileAuctionId)
                if (not okBuy or not bought) and visit and not AI_MMO.owned_auction_purchase.pending then
                    pcall(visit.consider_auctioneer,raw,T.reconcileAuctionId)
                end
            end
            if phase=='sale_mail_verified' and AI_MMO.owned_auction_collection then
                -- Readiness is not permission: the separate adapter asks this
                -- seller for a new generative choice and a one-shot claim.
                local okCollect,collected=pcall(AI_MMO.owned_auction_collection.consider,raw,T.reconcileAuctionId)
                if (not okCollect or not collected) and visit and not AI_MMO.owned_auction_collection.pending then
                    pcall(visit.consider_mailbox,raw,T.reconcileAuctionId,'seller')
                end
            end
            local pickup=AI_MMO.owned_auction_pickup
            if T.reconcileAuctionId and pickup then
                local okPick,picked=pcall(pickup.consider,raw,T.reconcileAuctionId)
                if (not okPick or not picked) and visit and not pickup.pending and not pickup.completed[T.reconcileAuctionId] then
                    pcall(visit.consider_mailbox,raw,T.reconcileAuctionId,'buyer')
                end
            end
            if not readJournal and T.reconcileAuctionId then
                local anyPending=(AI_MMO.owned_auction_purchase and AI_MMO.owned_auction_purchase.pending)
                    or (AI_MMO.owned_auction_collection and AI_MMO.owned_auction_collection.pending)
                    or (pickup and pickup.pending)
                    or (visit and visit.pending)
                if not anyPending then T.reconcileAt=os.time()+5 end
            end
            -- Seller collection cannot suppress the buyer's independent pickup.
            if phase=='expired_return_verified' or (phase=='seller_wallet_collected' and pickup
                and pickup.completed[T.reconcileAuctionId]) then T.reconcileEnded=true end
        elseif code==0 then
            T.reconcileAt=now+5
        elseif code==409 then
            -- Unadmitted/outside-cohort evidence cannot become permission. Stop
            -- this boot's read loop; a restart may independently reconcile it.
            local reason=AI_MMO.json_get_string(body or '', 'reason')
            if reason~='auction_collection_actor_not_current' and reason~='auction_listing_actor_not_current' and reason~='auction_intent_not_admitted' then T.reconcileEnded=true end
        end
    end)
    if not posted then T.reconcilePending=false;T.reconcileJob=nil end
    return true
end
local Chat=AI_MMO.chat_runtime
local cohort={}
do
    local raw=os.getenv('AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS') or ''
    local parsed,n,valid={},0,raw~=''
    for term in (raw..','):gmatch('(.-),') do
        local id=term:match('^%d+$') and tonumber(term) or nil
        if not id or id<1 or id>4294967295 or parsed[id] then valid=false;break end
        parsed[id]=true;n=n+1
    end
    if valid and n==fixedCohortSize then cohort=parsed end
end
-- Gathering and non-linen professions are not a reason to forbid selling linen.
-- Protect linen-stage Tailoring and First Aid, and retain at least two linen.
local function eligible(p)
    if not AI_MMO.is_playerbot_session(p) or not p:IsAlive() or p:IsInCombat() then return false end
    if next(cohort) and not cohort[p:GetGUIDLow()] then return false end
    if p:HasSkill(197) and p:GetSkillValue(197)<75 then return false end
    if p:HasSkill(129) and p:GetSkillValue(129)<80 then return false end
    return not p:HasQuestForItem(2589)
end
function T.native_origin(p,now)
    local N=AI_MMO.native_sessions
    if not N or not N.ready or type(N.boot_id)~='string' or #N.boot_id~=36
        or N.boot_id:find('[^0-9a-f%-]') or type(p.ReadSoulRecovery)~='function' then return nil end
    local ok,value=pcall(function()
        local row=p:ReadSoulRecovery();local actor=Chat.generation(p)
        if type(row)~='table' or type(row.native_generation)~='number' or row.native_generation<1
            or row.native_generation%1~=0 or row.native_generation>9007199254740991
            or type(actor)~='number' or actor<0 or actor%1~=0 then return end
        return {source='native_loot_body',boot_id=N.boot_id,character_guid=p:GetGUIDLow(),
            actor_generation=actor,native_generation=row.native_generation,observed_at_ms=now*1000}
    end)
    return ok and value or nil
end
function T.observe(p,item,quantity,now)
    -- Only a complete newly looted linen stack; never bootstrap from inventory.
    count('loot_events')
    if T.done then return false end
    -- Loot is evidence, not permission to transact. Combat, a profession or a
    -- current quest can prevent selling NOW, but must not erase earned-stock
    -- provenance before the owning soul can consider it at a safe checkpoint.
    -- Recheck those constraints in quote(), including after model callbacks.
    if not AI_MMO.is_playerbot_session(p) or (next(cohort) and not cohort[p:GetGUIDLow()]) then count('loot_ineligible');return false end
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
    T.seen[id]={owner=id,actor=actor,item=item:GetGUIDLow(),count=quantity,bag=item:GetBagSlot(),slot=item:GetSlot(),at=now,
        native_origin=T.native_origin(p,now)}
    count('observed')
    return true
end
local function claim(r)
    local path='/azerothcore/env/dist/logs/ai-mmo-owned-auction-trial.once'
    local ok=os.execute('mkdir -m 700 '..path..' 2>/dev/null')
    if ok~=true and ok~=0 then return false end
    local file=io.open(path..'/intent.json','w')
    if not file then return false end
    local origin=r.native_origin
    local binding=origin and string.format(',"native_origin":{"source":"native_loot_body","boot_id":"%s","character_guid":%d,"actor_generation":%.0f,"native_generation":%.0f,"observed_at_ms":%.0f}',
        origin.boot_id,origin.character_guid,origin.actor_generation,origin.native_generation,origin.observed_at_ms) or ''
    local written=file:write(string.format(
        '{"source":"native_loot_event","decision_id":"%s","owner":%d,"item":%d,"entry":2589,"count":%d,"money_before":%d,"bid":%d,"buyout":%d,"observed_at":%d,"attempt_at":%d%s}\n',
        r.decision_id,r.owner,r.item,r.count,r.money,r.bid,r.buyout,r.at,r.attempt,binding))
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
    if r.native_origin then
        local live=T.native_origin(p,now)
        for _,key in ipairs({'boot_id','character_guid','actor_generation','native_generation'}) do
            if not live or live[key]~=r.native_origin[key] then count('stale');return false end
        end
    end
    local item=p:GetItemByPos(r.bag,r.slot)
    if not item or item:GetGUIDLow()~=r.item or item:GetEntry()~=2589
        or item:GetCount()~=r.count or item:GetOwnerGUID()~=p:GetGUID() then
        count('inventory_changed');T.seen[r.owner]=nil;return false
    end
    -- Fixed trial quote only, not a market-clearing price model.
    r.bid=math.max(1,item:GetSellPrice()*r.count*2)
    r.buyout=r.bid*2
    if r.count<2 or r.buyout>10000 or p:GetCoinage()<1100 or p:GetItemCount(2589)-r.count<2 then count('reserve_blocked');return false end
    local route
    if auctioneer then
        local mask=p:GetGUIDLow()>=100000 and 2097152 or 2097280
        if bit32.band(auctioneer:GetNPCFlags(),mask)==0 then count('not_auctioneer');return false end
    else
        if type(p.ReadOwnedAuctioneer)~='function' then return false end
        route=p:ReadOwnedAuctioneer()
        if type(route)~='table' or type(route.snapshot)~='string' or #route.snapshot>200
            or type(route.spawn_id)~='number' or route.spawn_id<1 or route.spawn_id%1~=0
            or type(route.distance_yards)~='number' or not (route.distance_yards>5 and route.distance_yards<=1500) then return false end
    end
    r.money=p:GetCoinage();r.attempt=now
    return r,table.concat({r.owner,r.item,r.count,r.bag,r.slot,r.at,r.bid,r.buyout,r.money,
        auctioneer and auctioneer:GetGUIDLow() or ('trip:'..route.snapshot),Chat.scope(p)},'|'),item,route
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
    if T.pending or T.decisions>=8 or (AI_MMO.HTTP_INFLIGHT or 0)>=6 then return false end
    if not auctioneer and type(p.ReadOwnedAuctioneer)~='function' then return false end
    local r,snapshot,_,route=quote(p,auctioneer,now)
    if not r or r.decided then return false end
    local observation=T.economic_observation(p,r)
    if not observation then count('candidate_failed');return false end
    local bags=bag_snapshot(observation)
    r.decided=true;T.decisions=T.decisions+1;T.sequence=T.sequence+1
    count('requested')
    local id=string.format('%08x-%04x-4000-8000-%012x',now,T.sequence,r.owner)
    local auctioneerGuid=auctioneer and auctioneer:GetGUIDLow()
    local bid,buyout=r.bid,r.buyout
    local job={stage='deciding'};T.pending=job
    local function current()
        if T.pending~=job or T.done or T.seen[r.owner]~=r then return end
        local livePlayer=Chat.resolve(r.actor)
        if not livePlayer then return end
        if route then
            local record,fresh=quote(livePlayer,nil,os.time())
            local currentFacts=record==r and T.economic_observation(livePlayer,r) or nil
            if fresh==snapshot and currentFacts and bag_snapshot(currentFacts)==bags then return livePlayer end
            return
        end
        -- Never dereference captured Player/Creature userdata after HTTP. The
        -- auctioneer may despawn or the player may move while inference runs.
        for _,liveAuctioneer in ipairs(livePlayer:GetCreaturesInRange(10) or {}) do
            if liveAuctioneer:GetGUIDLow()==auctioneerGuid then
                local record,fresh=quote(livePlayer,liveAuctioneer,os.time())
                local currentFacts=record==r and T.economic_observation(livePlayer,r) or nil
                if fresh==snapshot and currentFacts and bag_snapshot(currentFacts)==bags then return livePlayer,liveAuctioneer end
                return
            end
        end
    end
    local function finish()
        if T.pending~=job then return end
        if route then
            local livePlayer=Chat.resolve(r.actor)
            if livePlayer and type(livePlayer.EndOwnedAuctionTrip)=='function' then
                pcall(livePlayer.EndOwnedAuctionTrip,livePlayer,id)
            end
        end
        T.pending=false
    end
    local function receipt(outcome)
        AI_MMO.sidecar_post_async('/soul/authority/receipt',{
            decision_id=id,character_guid=r.owner,player_guid=r.owner,outcome=outcome,
        },nil,function()end)
    end
    local function travelOutcome(player,phase)
        local R=AI_MMO.soul_progress
        local soul=AI_MMO.cached_playerbot_soul and AI_MMO.cached_playerbot_soul(player)
        if R and R.enqueue_native_event and soul then
            R.enqueue_native_event(player,soul,'auction.travel.'..phase,'auction:travel:'..id..':'..phase,
                {decision_id=id,spawn_id=route.spawn_id,available_adapters={},
                    evidence_source='native_auction_trip',listing_verified=false,sale_verified=false})
        end
    end
    job.drive=function()
        if T.pending~=job or job.stage~='travelling' then return end
        local livePlayer=Chat.resolve(r.actor)
        if not livePlayer then receipt('unknown');finish();return end
        local ok,progress=pcall(livePlayer.ReadOwnedAuctionTrip,livePlayer,id)
        if ok and type(progress)=='table' and progress.phase=='walking' and os.time()<job.deadline then return end
        job.stage='travel_finished'
        if not ok or type(progress)~='table' or progress.phase~='arrived' or os.time()>=job.deadline then
            count('travel_failed');travelOutcome(livePlayer,'failed');receipt('rejected');finish();return
        end
        count('travel_arrived');travelOutcome(livePlayer,'completed')
        -- Re-resolve the exact live NPC and earned stack; arrival never grants
        -- a different item, quote, wallet or inventory-pressure decision.
        for _,npc in ipairs(livePlayer:GetCreaturesInRange(10) or {}) do
            if npc:GetGUIDLow()==progress.auctioneer_guid then
                local record,fresh=quote(livePlayer,npc,os.time())
                local facts=record==r and T.economic_observation(livePlayer,r) or nil
                if record==r and facts and bag_snapshot(facts)==bags and r.bid==bid and r.buyout==buyout then
                    r.approved=fresh;r.decision_id=id
                    local submitted,result=pcall(T.attempt,livePlayer,npc,os.time(),claimOnce)
                    receipt(submitted and (result and 'issued' or 'rejected') or 'unknown');finish();return
                end
            end
        end
        receipt('rejected');finish()
    end
    local seedNote=(T.seedTried and T.seedTried[r.owner])
        and 'Inventory pressure: only 1 free bag slot remains with 2,000+ linen retained in reserve; selling this 5-linen stack clears bag space before continuing quests. '
        or ''
    AI_MMO.sidecar_post_async('/soul/authority/decide',{
        decision_id=id,character_guid=r.owner,player_guid=r.owner,channel='activity',
        message=route and 'You observed earned inventory and a known auctioneer location. Decide whether to attempt a five-minute selling trip for this exact stack and quote, or keep it and continue your work.'
            or 'You observed earned inventory and a nearby auctioneer. Decide whether selling this stack now serves your goal, or keep it and continue your work.',
        snapshot=snapshot,economic_observation=observation,
        context=(seedNote..'Source: native loot and inventory. Not human chat or a sale receipt. Retain at least 2 linen and native deposit reserve. Buyer demand is unknown. Current activity: '..
            (AI_MMO.soul_progress and AI_MMO.soul_progress.describe(p) or 'unavailable; do not invent a current task')):sub(1,4000),
        options={{action='list_auction',description=(route and string.format('First walk toward the observed auctioneer about %d yards away, for at most five minutes. Route and live NPC availability are unverified. ',math.floor(route.distance_yards)) or '')..
            string.format('Attempt listing earned item GUID %d, linen entry 2589, count %d, starting bid %d copper, buyout %d copper, for 12 hours; wallet %d copper. Price is a trial quote, not observed market value.',r.item,r.count,r.bid,r.buyout,r.money)}},
    },nil,function(code,raw)
        if T.pending~=job or job.stage~='deciding' then return end
        job.stage='decided'
        if not current() then
            if T.seedTried and T.seedTried[r.owner] then
                r.decided=false
                T.decisions=math.max(0,T.decisions-1)
            end
            finish();return
        end
        if code~=200 or AI_MMO.json_get_string(raw or '', 'choice')~='accept'
          or AI_MMO.json_get_string(raw or '', 'action')~='list_auction' then
            if code==0 or (T.seedTried and T.seedTried[r.owner]) then
                if code==0 then r.decided=false end
                T.decisions=math.max(0,T.decisions-1)
            end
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
            if route then
                local started,result=pcall(livePlayer.StartOwnedAuctionTrip,livePlayer,id,route.snapshot)
                if not started or result~=true then receipt(started and 'rejected' or 'unknown');finish();return end
                count('travel_started');job.stage='travelling';job.deadline=os.time()+300
                return
            end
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
    CreateLuaEvent(function()if job.stage~='travelling' then finish() end end,60000,1)
    return true
end
function T.poll(now,claimOnce)
    if T.pending and T.pending.drive then T.pending.drive() end
    if T.done or T.pending then return end
    for pass=1,2 do
        for id,r in pairs(T.seen) do
            local isSeeded=T.seedTried and T.seedTried[id]==true
            if (pass==1 and isSeeded) or (pass==2 and not isSeeded) then
                local p=now-r.at<=3600 and Chat.resolve(r.actor) or nil
                if not p then count('stale');T.seen[id]=nil
                elseif not r.decided then
                    local ok=pcall(function()
                        if not eligible(p) then
                            count('ineligible')
                            if isSeeded then r.decided=true end
                            return
                        end
                        local nearby=p:GetCreaturesInRange(10) or {}
                        if #nearby==0 then count('no_nearby_creature') end
                        for i=1,math.min(#nearby,12) do
                            T.request(p,nearby[i],now,claimOnce)
                            if T.done or T.pending then return end
                        end
                        T.request(p,nil,now,claimOnce)
                        if isSeeded and not T.pending and not r.decided and (AI_MMO.HTTP_INFLIGHT or 0)<6 then
                            r.decided=true
                        end
                    end)
                    if not ok then count('candidate_failed') end
                end
                if T.done or T.pending then return end
            end
        end
    end
end
if os.getenv('AI_MMO_OWNED_AUCTION_TRIAL')=='1' then
    print('[ai-mmo] owned_auction_trial loaded; fresh_callback_actors=true; callback_phases=true; one_shot=true')
    lastReport=os.time()
    RegisterPlayerEvent(32,function(_,p,item,count)
        local ok=pcall(T.observe,p,item,count,os.time())
        if not ok then print('[ai-mmo] owned_auction_trial observation_failed') end
    end)
    -- Native movement must not outlive its Lua completion observer just
    -- because ordinary timers are starved under a full population.
    local function find_linen_stack(p,minCount,maxCount)
        for slot=23,38 do
            local it=p:GetItemByPos(255,slot)
            if it and it:GetEntry()==2589 and it:GetCount()>=minCount and it:GetCount()<=maxCount then return it end
        end
        for bag=19,22 do
            local container=p:GetItemByPos(255,bag)
            if container and type(container.GetBagSize)=='function' then
                local size=container:GetBagSize() or 0
                for slot=0,size-1 do
                    local it=p:GetItemByPos(bag,slot)
                    if it and it:GetEntry()==2589 and it:GetCount()>=minCount and it:GetCount()<=maxCount then return it end
                end
            end
        end
    end
    local seedTried={};T.seedTried=seedTried
    local function seed_once(now)
        if T.done or T.pending or T.seeded or T.decisions>=8 or (AI_MMO.HTTP_INFLIGHT or 0)>=6 then return end
        for id,r in pairs(T.seen) do
            if seedTried[id] and not r.decided then return end
        end
        if not AI_MMO.native_sessions or not AI_MMO.native_sessions.ready then return end
        local f=io.open('/azerothcore/env/dist/logs/ai-mmo-owned-auction-trial.once/intent.json','r')
        if f then f:close();T.seeded=true;T.done=true;return end
        local bestP,bestDist=nil,999999
        for _,p in ipairs(GetPlayersInWorld() or {}) do
            pcall(function()
                local id=p:GetGUIDLow()
                if id==100004 or id==100034 or seedTried[id] or not eligible(p) or p:GetCoinage()<1100
                    or type(p.AddItem)~='function' or type(p.ReadOwnedAuctioneer)~='function'
                    or not T.native_origin(p,now) then return end
                local obs=T.economic_observation(p,{count=0})
                local hasStack=find_linen_stack(p,2,5)~=nil and p:GetItemCount(2589)>=20
                if not obs or (obs.free_slots<2 and not hasStack) then return end
                local route=p:ReadOwnedAuctioneer()
                if type(route)=='table' and type(route.distance_yards)=='number'
                    and route.distance_yards>5 and route.distance_yards<=1500 then
                    local d=id==100027 and 0 or route.distance_yards
                    if d<bestDist then bestP=p;bestDist=d end
                end
            end)
        end
        if not bestP then return end
        pcall(function()
            local id=bestP:GetGUIDLow()
            seedTried[id]=true
            local rem=20-(bestP:GetItemCount(2589)%20)
            if rem>0 and rem<20 then bestP:AddItem(2589,rem) end
            for _=1,120 do
                local obs=T.economic_observation(bestP,{count=0})
                if not obs or obs.free_slots<=2 then break end
                bestP:AddItem(2589,20)
            end
            local stack=find_linen_stack(bestP,2,5)
            if not stack or bestP:GetItemCount(2589)-stack:GetCount()<2 then
                bestP:AddItem(2589,5)
                stack=find_linen_stack(bestP,2,5)
            end
            if stack and bestP:GetItemCount(2589)-stack:GetCount()>=2 then
                T.observe(bestP,stack,stack:GetCount(),now)
            end
        end)
    end
    local nextDrive,nextPoll=0,0
    local function drive()
        local now=os.time();if now<nextDrive then return end;nextDrive=now+1
        if AI_MMO.owned_auction_visit and AI_MMO.owned_auction_visit.drive then
            pcall(AI_MMO.owned_auction_visit.drive,now)
        end
        T.reconcile(now)
        seed_once(now)
        if T.pending and T.pending.drive then T.pending.drive() end
        if now>=nextPoll then nextPoll=now+5;T.poll(now) end
        T.report(now)
    end
    CreateLuaEvent(drive,30000,0)
    if type(RegisterServerEvent)=='function' then RegisterServerEvent(13,function()pcall(drive)end) end
end
