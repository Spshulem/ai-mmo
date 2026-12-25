-- A new independent choice for the exact already-paid item. No travel,
-- purchases, item grants, other mail, stack merges or replay of uncertainty.
local P={pending=nil,decisions=0,sequence=0,seen={},reported={},completed={}}
AI_MMO.owned_auction_pickup=P
local Chat=AI_MMO.chat_runtime
local function enabled()return os.getenv('AI_MMO_SOUL_AUCTION_PICKUP_ENABLED')=='1' end
function P.reconcile(p,journal,auction)
    local N=AI_MMO.native_sessions
    if not N or not N.ready or not Chat or not AI_MMO.is_playerbot_session(p)
        or type(p.ReadSoulAuctionPickupWitness)~='function' then return false end
    local ok,w=pcall(p.ReadSoulAuctionPickupWitness,p,auction)
    if not ok or type(w)~='table' or w.boot_id~=N.boot_id or w.auction_id~=auction
        or w.character_guid~=p:GetGUIDLow() or w.seller_character_guid~=journal.owner
        or type(w.pickup_decision_id)~='string' or P.reported[w.pickup_decision_id] then return false end
    if AI_MMO.continuous_quest_execution and AI_MMO.continuous_quest_execution.refresh_body_snapshot
        and not AI_MMO.continuous_quest_execution.refresh_body_snapshot(p) then return true end
    w.actor_generation=Chat.generation(p);w.listing_decision_id=journal.decision_id
    local id=w.pickup_decision_id
    return pcall(AI_MMO.sidecar_post_async,'/soul/authority/auction-pickup-reconcile',w,nil,function(code,body)
        if code==200 and AI_MMO.json_get_string(body or '','phase')=='buyer_usable_inventory' then
            P.reported[id]=true;P.completed[auction]=true
        end
    end)
end
function P.request(p,box,journal,auction)
    local N=AI_MMO.native_sessions
    if not enabled() or P.pending or P.decisions>=800 or (AI_MMO.HTTP_INFLIGHT or 0)>=6 or P.completed[auction] or not N or not N.ready or not Chat
        or not AI_MMO.is_playerbot_session(p) or p:GetGUIDLow()==journal.owner
        or type(p.ReadSoulAuctionPickupOffer)~='function' or type(p.SubmitSoulAuctionPickup)~='function' then return false end
    local actor=Chat.capture(p)
    if not actor then return false end
    local ok,o=pcall(p.ReadSoulAuctionPickupOffer,p,box,auction)
    if not ok or type(o)~='table' or o.boot_id~=N.boot_id or o.character_guid~=p:GetGUIDLow()
        or o.seller_character_guid~=journal.owner or o.item_guid~=journal.item or o.quantity~=journal.count
        or o.buyout_copper~=journal.buyout or o.auction_id~=auction or type(o.native_snapshot)~='string'
        or #o.native_snapshot>1000 or type(o.observed_at_ms)~='number' then return false end
    local snapshot=o.native_snapshot..'|'..Chat.generation(p)
    if P.seen[snapshot] and os.time()-P.seen[snapshot]<25 then return false end
    if AI_MMO.continuous_quest_execution and AI_MMO.continuous_quest_execution.refresh_body_snapshot
        and not AI_MMO.continuous_quest_execution.refresh_body_snapshot(p) then return true end
    o.listing_decision_id=journal.decision_id;o.actor_generation=Chat.generation(p)
    local boxGuid=box:GetGUIDLow();local deadline=o.observed_at_ms+60000
    P.seen[snapshot]=os.time();P.decisions=P.decisions+1;P.sequence=P.sequence+1
    local id=string.format('%08x-%04x-4000-b000-%012x',os.time(),P.sequence,o.character_guid)
    local job={stage='deciding'};P.pending=job
    local function finish()if P.pending==job then P.pending=nil end end
    local function current()
        if P.pending~=job or os.time()*1000>=deadline or not enabled() or not N.ready or N.boot_id~=o.boot_id then return end
        local live=Chat.resolve(actor)
        if not live or Chat.generation(live)~=o.actor_generation or not AI_MMO.is_playerbot_session(live) then return end
        for i,mailbox in ipairs(live:GetGameObjectsInRange(10) or {}) do
            if i>12 then break end
            if mailbox:GetGUIDLow()==boxGuid then
                local fresh=live:ReadSoulAuctionPickupOffer(mailbox,auction)
                if type(fresh)=='table' and fresh.native_snapshot==o.native_snapshot then return live,mailbox end
                return
            end
        end
    end
    local function resolve()
        local valid,live,mailbox=pcall(current)
        if valid then return live,mailbox end
    end
    local function receipt(outcome)
        pcall(AI_MMO.sidecar_post_async,'/soul/authority/receipt',{
            decision_id=id,character_guid=o.character_guid,player_guid=o.character_guid,outcome=outcome,
        },nil,function()end)
    end
    local posted=pcall(AI_MMO.sidecar_post_async,'/soul/authority/decide',{
        decision_id=id,character_guid=o.character_guid,player_guid=o.character_guid,channel='activity',
        snapshot=snapshot,pickup_observation=o,
        message='Your exact already-paid auction item is available at this nearby mailbox. Independently choose whether to take it into your bags now or continue your work.',
        context=('Prior buying consent is not consent to take mail. This offers no travel, purchase, crafting or use. Current activity: '..
            (AI_MMO.soul_progress and AI_MMO.soul_progress.describe(p) or 'unknown')):sub(1,4000),
        options={{action='take_auction_item',description=string.format('Attempt taking exactly %d linen from your auction mail %d into an empty carried slot once. It is already paid; no money or other mail is taken. You may decline or continue.',o.quantity,o.mail_id)}},
    },nil,function(code,body)
        if P.pending~=job or job.stage~='deciding' then return end
        job.stage='decided'
        if code==0 or code==409 then P.seen[snapshot]=nil;P.decisions=math.max(0,P.decisions-1);finish();return end
        if not resolve() or code~=200 or AI_MMO.json_get_string(body or '','choice')~='accept'
            or AI_MMO.json_get_string(body or '','action')~='take_auction_item' then finish();return end
        job.stage='claiming'
        local claimed=pcall(AI_MMO.sidecar_post_async,'/soul/authority/claim',{
            decision_id=id,character_guid=o.character_guid,player_guid=o.character_guid,snapshot=snapshot,
        },nil,function(status,reply)
            if P.pending~=job or job.stage~='claiming' then return end
            job.stage='claimed'
            if status~=200 or AI_MMO.json_get_string(reply or '','action')~='take_auction_item' then finish();return end
            local live,mailbox=resolve()
            if not live then receipt('rejected');finish();return end
            local sent,result=pcall(live.SubmitSoulAuctionPickup,live,id,mailbox,auction,o.native_snapshot,deadline)
            receipt(sent and (result==true and 'issued' or 'rejected') or 'unknown')
            finish()
            if not sent or result==true then
                CreateLuaEvent(function()
                    if N.ready and N.boot_id==o.boot_id then
                        local currentPlayer=Chat.resolve(actor)
                        if currentPlayer then pcall(P.reconcile,currentPlayer,journal,auction) end
                    end
                end,5000,60)
            end
        end)
        if not claimed then finish() end
    end)
    if not posted then finish();return false end
    CreateLuaEvent(finish,60000,1)
    return true
end
function P.consider(raw,auction)
    if not auction or P.completed[auction] or type(AI_MMO.production_decode)~='function' then return false end
    local ok,journal=pcall(AI_MMO.production_decode,raw)
    if not ok or type(journal)~='table' or type(journal.owner)~='number' or type(journal.decision_id)~='string' then return false end
    local players=GetPlayersInWorld() or {}
    if #players>3200 then return false end
    for _,p in ipairs(players) do
        local guid=p:GetGUIDLow()
        if guid>=100000 and guid<100100 and guid~=journal.owner and AI_MMO.is_playerbot_session(p) then
            if P.reconcile(p,journal,auction) then return true end
            if enabled() and not P.pending and P.decisions<800 then
                for i,box in ipairs(p:GetGameObjectsInRange(10) or {}) do
                    if i>12 then break end
                    if P.request(p,box,journal,auction) then return true end
                end
            end
        end
    end
    return false
end
