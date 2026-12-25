-- Independently chosen seller collection, never implied by listing consent.
-- No travel, buyer action, mail deletion, direct wallet mutation or retry.
local C={pending=nil,decisions=0,sequence=0,seen={}}
AI_MMO.owned_auction_collection=C
local Chat=AI_MMO.chat_runtime
local function enabled()return os.getenv('AI_MMO_SOUL_AUCTION_COLLECTION_ENABLED')=='1' end
function C.request(p,box,journal,auction)
    local N=AI_MMO.native_sessions
    if not enabled() or C.pending or C.decisions>=800 or (AI_MMO.HTTP_INFLIGHT or 0)>=6 or not N or not N.ready or not Chat
        or not AI_MMO.is_playerbot_session(p) or p:GetGUIDLow()~=journal.owner
        or type(p.ReadSoulAuctionCollectionOffer)~='function' or type(p.SubmitSoulAuctionCollection)~='function' then return false end
    local actor=Chat.capture(p)
    if not actor then return false end
    local ok,offer=pcall(p.ReadSoulAuctionCollectionOffer,p,box,auction)
    if not ok or type(offer)~='table' or offer.boot_id~=N.boot_id or offer.character_guid~=journal.owner
        or offer.auction_id~=auction or type(offer.native_snapshot)~='string' or #offer.native_snapshot>1000
        or type(offer.observed_at_ms)~='number' then return false end
    local snapshot=offer.native_snapshot..'|'..Chat.generation(p)
    if C.seen[snapshot] and os.time()-C.seen[snapshot]<25 then return false end
    if AI_MMO.continuous_quest_execution and AI_MMO.continuous_quest_execution.refresh_body_snapshot
        and not AI_MMO.continuous_quest_execution.refresh_body_snapshot(p) then return true end
    offer.listing_decision_id=journal.decision_id;offer.actor_generation=Chat.generation(p)
    local boxGuid=box:GetGUIDLow()
    local deadline=offer.observed_at_ms+60000
    C.seen[snapshot]=os.time();C.decisions=C.decisions+1;C.sequence=C.sequence+1
    local id=string.format('%08x-%04x-4000-9000-%012x',os.time(),C.sequence,journal.owner)
    local job={stage='deciding'};C.pending=job
    local function finish()if C.pending==job then C.pending=nil end end
    local function current()
        if C.pending~=job or os.time()*1000>=deadline or not enabled() or not N.ready or N.boot_id~=offer.boot_id then return end
        local live=Chat.resolve(actor)
        if not live or Chat.generation(live)~=offer.actor_generation or not AI_MMO.is_playerbot_session(live) then return end
        for i,mailbox in ipairs(live:GetGameObjectsInRange(10) or {}) do
            if i>12 then break end
            if mailbox:GetGUIDLow()==boxGuid then
                local fresh=live:ReadSoulAuctionCollectionOffer(mailbox,auction)
                if type(fresh)=='table' and fresh.native_snapshot==offer.native_snapshot then return live,mailbox end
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
            decision_id=id,character_guid=journal.owner,player_guid=journal.owner,outcome=outcome,
        },nil,function()end)
    end
    local posted=pcall(AI_MMO.sidecar_post_async,'/soul/authority/decide',{
        decision_id=id,character_guid=journal.owner,player_guid=journal.owner,channel='activity',
        snapshot=snapshot,collection_observation=offer,
        message='Native sale proceeds are available at this nearby mailbox. Independently decide whether to collect this exact payment now or continue your work.',
        context=('This is a new collection choice, not prior listing consent, travel permission or proof of buyer need. Current activity: '..
            (AI_MMO.soul_progress and AI_MMO.soul_progress.describe(p) or 'unknown')):sub(1,4000),
        options={{action='collect_auction',description=string.format('Attempt taking %d copper from exact auction mail %d at this mailbox once; wallet before %d copper. Native delivery, capacity and persistence still require verification.',
            offer.collect_copper,offer.mail_id,offer.wallet_copper)}},
    },nil,function(code,body)
        if C.pending~=job or job.stage~='deciding' then return end
        job.stage='decided'
        if code==0 or code==409 then C.seen[snapshot]=nil;C.decisions=math.max(0,C.decisions-1);finish();return end
        if not resolve() or code~=200 or AI_MMO.json_get_string(body or '','choice')~='accept'
            or AI_MMO.json_get_string(body or '','action')~='collect_auction' then finish();return end
        job.stage='claiming'
        local claimed=pcall(AI_MMO.sidecar_post_async,'/soul/authority/claim',{
            decision_id=id,character_guid=journal.owner,player_guid=journal.owner,snapshot=snapshot,
        },nil,function(status,reply)
            if C.pending~=job or job.stage~='claiming' then return end
            job.stage='claimed'
            if status~=200 or AI_MMO.json_get_string(reply or '','action')~='collect_auction' then finish();return end
            local live,mailbox=resolve()
            if not live then receipt('rejected');finish();return end
            local sent,result=pcall(live.SubmitSoulAuctionCollection,live,id,mailbox,auction,offer.native_snapshot,deadline)
            receipt(sent and (result==true and 'issued' or 'rejected') or 'unknown')
            finish() -- A lost/uncertain outcome is never replayed.
            if result==true and AI_MMO.owned_auction_trial then
                AI_MMO.owned_auction_trial.reconcileAt=os.time()+2
            end
        end)
        if not claimed then finish() end
    end)
    if not posted then finish();return false end
    CreateLuaEvent(finish,60000,1)
    return true
end
function C.consider(raw,auction)
    if not enabled() or C.pending or C.decisions>=800 or not auction or type(AI_MMO.production_decode)~='function' then return false end
    local ok,journal=pcall(AI_MMO.production_decode,raw)
    if not ok or type(journal)~='table' or type(journal.owner)~='number' or type(journal.decision_id)~='string' then return false end
    local players=GetPlayersInWorld() or {}
    if #players>3200 then return false end
    for _,p in ipairs(players) do
        if p:GetGUIDLow()==journal.owner and AI_MMO.is_playerbot_session(p) then
            for i,box in ipairs(p:GetGameObjectsInRange(10) or {}) do
                if i>12 then break end
                if C.request(p,box,journal,auction) then return true end
            end
            return false
        end
    end
    return false
end
