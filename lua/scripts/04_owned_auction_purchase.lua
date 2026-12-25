-- One exact, funded buyout only after this buyer's independent generative
-- choice. No travel, forced demand, item grants, mail pickup or retry.
local B={pending=nil,decisions=0,sequence=0,seen={},reported={}}
AI_MMO.owned_auction_purchase=B
local Chat=AI_MMO.chat_runtime
local function enabled()return os.getenv('AI_MMO_SOUL_AUCTION_PURCHASE_ENABLED')=='1' end
function B.reconcile(p,journal,auction)
    local N=AI_MMO.native_sessions
    if not N or not N.ready or not Chat or not AI_MMO.is_playerbot_session(p)
        or type(p.ReadSoulAuctionPurchaseWitness)~='function' then return false end
    local ok,w=pcall(p.ReadSoulAuctionPurchaseWitness,p,auction)
    if not ok or type(w)~='table' or w.boot_id~=N.boot_id or w.auction_id~=auction
        or w.character_guid~=p:GetGUIDLow() or w.seller_character_guid~=journal.owner
        or type(w.purchase_decision_id)~='string' or B.reported[w.purchase_decision_id] then return false end
    if AI_MMO.continuous_quest_execution and AI_MMO.continuous_quest_execution.refresh_body_snapshot
        and not AI_MMO.continuous_quest_execution.refresh_body_snapshot(p) then return true end
    w.actor_generation=Chat.generation(p);w.listing_decision_id=journal.decision_id
    local id=w.purchase_decision_id
    local sent=pcall(AI_MMO.sidecar_post_async,'/soul/authority/auction-purchase-reconcile',w,nil,function(code,body)
        if code==200 and AI_MMO.json_get_string(body or '','phase')=='buyer_paid_mail_delivered' then
            B.reported[id]=true
        end
    end)
    return sent
end
function B.request(p,npc,journal,auction)
    local N=AI_MMO.native_sessions
    if not enabled() or B.pending or B.decisions>=800 or (AI_MMO.HTTP_INFLIGHT or 0)>=6 or not N or not N.ready or not Chat
        or not AI_MMO.is_playerbot_session(p) or p:GetGUIDLow()==journal.owner
        or type(p.ReadSoulAuctionPurchaseOffer)~='function' or type(p.SubmitSoulAuctionPurchase)~='function' then return false end
    local actor=Chat.capture(p)
    if not actor then return false end
    local ok,o=pcall(p.ReadSoulAuctionPurchaseOffer,p,npc,auction)
    if not ok or type(o)~='table' or o.boot_id~=N.boot_id or o.character_guid~=p:GetGUIDLow()
        or o.seller_character_guid~=journal.owner or o.item_guid~=journal.item or o.quantity~=journal.count
        or o.buyout_copper~=journal.buyout or o.auction_id~=auction or type(o.native_snapshot)~='string'
        or #o.native_snapshot>1000 or type(o.observed_at_ms)~='number' then return false end
    local snapshot=o.native_snapshot..'|'..Chat.generation(p)
    if B.seen[snapshot] and os.time()-B.seen[snapshot]<25 then return false end
    if AI_MMO.continuous_quest_execution and AI_MMO.continuous_quest_execution.refresh_body_snapshot
        and not AI_MMO.continuous_quest_execution.refresh_body_snapshot(p) then return true end
    o.listing_decision_id=journal.decision_id;o.actor_generation=Chat.generation(p)
    local npcGuid=npc:GetGUIDLow();local deadline=o.observed_at_ms+60000
    B.seen[snapshot]=os.time();B.decisions=B.decisions+1;B.sequence=B.sequence+1
    local id=string.format('%08x-%04x-4000-a000-%012x',os.time(),B.sequence,o.character_guid)
    local job={stage='deciding'};B.pending=job
    local function finish()if B.pending==job then B.pending=nil end end
    local function current()
        if B.pending~=job or os.time()*1000>=deadline or not enabled() or not N.ready or N.boot_id~=o.boot_id then return end
        local live=Chat.resolve(actor)
        if not live or Chat.generation(live)~=o.actor_generation or not AI_MMO.is_playerbot_session(live) then return end
        for i,vendor in ipairs(live:GetCreaturesInRange(10) or {}) do
            if i>12 then break end
            if vendor:GetGUIDLow()==npcGuid then
                local fresh=live:ReadSoulAuctionPurchaseOffer(vendor,auction)
                if type(fresh)=='table' and fresh.native_snapshot==o.native_snapshot then return live,vendor end
                return
            end
        end
    end
    local function resolve()
        local valid,live,vendor=pcall(current)
        if valid then return live,vendor end
    end
    local function receipt(outcome)
        pcall(AI_MMO.sidecar_post_async,'/soul/authority/receipt',{
            decision_id=id,character_guid=o.character_guid,player_guid=o.character_guid,outcome=outcome,
        },nil,function()end)
    end
    local posted=pcall(AI_MMO.sidecar_post_async,'/soul/authority/decide',{
        decision_id=id,character_guid=o.character_guid,player_guid=o.character_guid,channel='activity',
        snapshot=snapshot,purchase_observation=o,
        message='You know this recipe and lack its carried reagents and output. Does buying this exact entire auction lot serve your own goals now, or would you rather continue your work?',
        context=('A recipe deficit is a possible use, not a desire or command. Buying would deliver mail, not usable inventory. No travel, pickup or crafting is offered. Current activity: '..
            (AI_MMO.soul_progress and AI_MMO.soul_progress.describe(p) or 'unknown')):sub(1,4000),
        options={{action='buy_auction',description=string.format('Attempt one buyout: %d linen for %d total copper, %d copper in wallet, retain at least %d. One learned recipe cast lacks %d linen; %d purchased units are excess. No usable output is carried. May decline or continue.',
            o.quantity,o.buyout_copper,o.wallet_copper,o.reserve_copper,o.deficit_count,o.excess_quantity)}},
    },nil,function(code,body)
        if B.pending~=job or job.stage~='deciding' then return end
        job.stage='decided'
        if code==0 or code==409 then B.seen[snapshot]=nil;B.decisions=math.max(0,B.decisions-1);finish();return end
        if not resolve() or code~=200 or AI_MMO.json_get_string(body or '','choice')~='accept'
            or AI_MMO.json_get_string(body or '','action')~='buy_auction' then finish();return end
        job.stage='claiming'
        local claimed=pcall(AI_MMO.sidecar_post_async,'/soul/authority/claim',{
            decision_id=id,character_guid=o.character_guid,player_guid=o.character_guid,snapshot=snapshot,
        },nil,function(status,reply)
            if B.pending~=job or job.stage~='claiming' then return end
            job.stage='claimed'
            if status~=200 or AI_MMO.json_get_string(reply or '','action')~='buy_auction' then finish();return end
            local live,vendor=resolve()
            if not live then receipt('rejected');finish();return end
            local sent,result=pcall(live.SubmitSoulAuctionPurchase,live,id,vendor,auction,o.native_snapshot,deadline)
            receipt(sent and (result==true and 'issued' or 'rejected') or 'unknown')
            finish() -- Never replay an unknown native send.
            if not sent or result==true then
                -- Read-only bounded reconciliation; callback resolves the body
                -- each time. A boot/session change cannot inherit old evidence.
                CreateLuaEvent(function()
                    if N.ready and N.boot_id==o.boot_id then
                        local currentPlayer=Chat.resolve(actor)
                        if currentPlayer then pcall(B.reconcile,currentPlayer,journal,auction) end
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
function B.consider(raw,auction)
    if not enabled() or B.pending or B.decisions>=800 or not auction or type(AI_MMO.production_decode)~='function' then return false end
    local ok,journal=pcall(AI_MMO.production_decode,raw)
    if not ok or type(journal)~='table' or type(journal.owner)~='number' or type(journal.decision_id)~='string' then return false end
    local players=GetPlayersInWorld() or {}
    if #players>3200 then return false end
    for _,p in ipairs(players) do
        local guid=p:GetGUIDLow()
        if guid>=100000 and guid<100100 and guid~=journal.owner and AI_MMO.is_playerbot_session(p) then
            for i,npc in ipairs(p:GetCreaturesInRange(10) or {}) do
                if i>12 then break end
                if B.request(p,npc,journal,auction) then return true end
            end
        end
    end
    return false
end
