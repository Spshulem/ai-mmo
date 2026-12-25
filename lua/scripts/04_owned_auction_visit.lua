-- Independently chosen travel to an auctioneer or mailbox for an already
-- observed auction opportunity. Arrival releases the movement lease and never
-- automatically buys, collects proceeds, or picks up mail without a new choice.
local V={pending=nil,decisions=0,sequence=0,seen={}}
AI_MMO.owned_auction_visit=V
local Chat=AI_MMO.chat_runtime

local function enabled()
    return os.getenv('AI_MMO_OWNED_AUCTION_TRIAL')=='1'
end

local function busy()
    return (AI_MMO.HTTP_INFLIGHT or 0)>=6
end

local function valid_route(route)
    return type(route)=='table' and type(route.snapshot)=='string' and #route.snapshot>0
        and #route.snapshot<=200 and type(route.spawn_id)=='number' and route.spawn_id>=1
        and route.spawn_id%1==0 and type(route.distance_yards)=='number'
        and route.distance_yards>5 and route.distance_yards<=1500
end

local function start_visit(p,auction,kind,wantRole,route,readMethod,startMethod,readTripMethod,endTripMethod)
    local N=AI_MMO.native_sessions
    if not enabled() or V.pending or V.decisions>=800 or busy() or not N or not N.ready or not Chat
        or not AI_MMO.is_playerbot_session(p) then return false end
    local actor=Chat.capture(p)
    if not actor then return false end
    local guid=p:GetGUIDLow()
    local generation=Chat.generation(p)
    local action=kind=='auctioneer' and 'visit_auctioneer' or 'visit_mailbox'
    local snapshot=table.concat({action,N.boot_id,guid,generation,auction,wantRole or 'buyer',route.snapshot},'|')
    local now=os.time()
    if V.seen[snapshot] and now-V.seen[snapshot]<25 then return false end
    V.seen[snapshot]=now;V.decisions=V.decisions+1;V.sequence=V.sequence+1
    local id=string.format('%08x-%04x-4001-8000-%012x',now%0x100000000,V.sequence%0x10000,guid)
    local job={stage='deciding',id=id,actor=actor,guid=guid,generation=generation,boot=N.boot_id,
        kind=kind,wantRole=wantRole,routeSnapshot=route.snapshot,readTrip=readTripMethod,endTrip=endTripMethod}
    V.pending=job
    local function stop_native(live)
        if live and type(live[endTripMethod])=='function' then
            pcall(live[endTripMethod],live,id)
        end
    end
    local function finish(live)
        if V.pending~=job then return end
        if job.stage=='travelling' or job.stage=='travel_finished' then
            stop_native(live or Chat.resolve(actor))
        end
        V.pending=nil
    end
    local function receipt(outcome)
        pcall(AI_MMO.sidecar_post_async,'/soul/authority/receipt',{
            decision_id=id,character_guid=guid,player_guid=guid,outcome=outcome,
        },nil,function()end)
    end
    local function current()
        if V.pending~=job or not enabled() or not N.ready or N.boot_id~=job.boot then return end
        local live=Chat.resolve(actor)
        if not live or Chat.generation(live)~=generation or not AI_MMO.is_playerbot_session(live)
            or type(live[readMethod])~='function' or type(live[startMethod])~='function' then return end
        local ok,fresh=pcall(live[readMethod],live,auction)
        if not ok or not valid_route(fresh) or fresh.snapshot~=route.snapshot then return end
        if kind=='mailbox' and fresh.role~=wantRole then return end
        return live
    end
    local dist=math.floor(route.distance_yards)
    local message=kind=='auctioneer'
        and 'An observed Linen Cloth auction matches an unfulfilled bandage recipe deficit, and a reachable auctioneer is known. Decide whether to walk there first or continue your work.'
        or (wantRole=='seller'
            and 'Delivered sale proceeds from your auction are waiting at a reachable mailbox. Decide whether to walk to the mailbox first or continue your work.'
            or 'Your already-paid auction item is waiting at a reachable mailbox. Decide whether to walk to the mailbox first or continue your work.')
    local detail=kind=='auctioneer'
        and string.format('Walk about %d yards toward auctioneer spawn %d (at most five minutes) to inspect auction %d (%d linen, %d copper buyout, %d copper wallet). Arrival does not buy; buying requires a separate choice.',
            dist,route.spawn_id,auction,tonumber(route.quantity) or 0,tonumber(route.buyout_copper) or 0,tonumber(route.wallet_copper) or 0)
        or (wantRole=='seller'
            and string.format('Walk about %d yards toward mailbox spawn %d (at most five minutes) for auction %d mail %d (%d copper proceeds). Arrival does not collect money; collection requires a separate choice.',
                dist,route.spawn_id,auction,tonumber(route.mail_id) or 0,tonumber(route.collect_copper) or 0)
            or string.format('Walk about %d yards toward mailbox spawn %d (at most five minutes) for auction %d mail %d (%d linen). Arrival does not take mail; pickup requires a separate choice.',
                dist,route.spawn_id,auction,tonumber(route.mail_id) or 0,tonumber(route.quantity) or 0))
    local posted=pcall(AI_MMO.sidecar_post_async,'/soul/authority/decide',{
        decision_id=id,character_guid=guid,player_guid=guid,channel='activity',snapshot=snapshot,
        message=message,
        context=('Source: native auction/mail state and pathfinder route. Walking never commits a purchase or mail action. Current activity: '..
            (AI_MMO.soul_progress and AI_MMO.soul_progress.describe(p) or 'unknown')):sub(1,4000),
        options={{action=action,description=detail:sub(1,500)}},
    },nil,function(code,body)
        if V.pending~=job or job.stage~='deciding' then return end
        job.stage='decided'
        if code==0 then V.seen[snapshot]=nil;V.decisions=math.max(0,V.decisions-1);finish();return end
        local preCheck,livePre=pcall(current)
        if not preCheck or not livePre or code~=200 or AI_MMO.json_get_string(body or '','choice')~='accept'
            or AI_MMO.json_get_string(body or '','action')~=action then finish();return end
        job.stage='claiming'
        local claimed=pcall(AI_MMO.sidecar_post_async,'/soul/authority/claim',{
            decision_id=id,character_guid=guid,player_guid=guid,snapshot=snapshot,
        },nil,function(status,reply)
            if V.pending~=job or job.stage~='claiming' then return end
            job.stage='claimed'
            if status~=200 or AI_MMO.json_get_string(reply or '','action')~=action then finish();return end
            local okLive,live=pcall(current)
            if not okLive or not live then receipt('rejected');finish();return end
            local started,accepted=pcall(live[startMethod],live,id,route.snapshot)
            if not started or accepted~=true then
                receipt(started and 'rejected' or 'unknown');finish(live);return
            end
            job.stage='travelling';job.deadline=os.time()+300
        end)
        if not claimed then finish() end
    end)
    if not posted then finish();return false end
    CreateLuaEvent(function()if V.pending==job and job.stage~='travelling' then finish() end end,60000,1)
    return true
end

function V.drive(now)
    local job=V.pending
    if not job or job.stage~='travelling' then return false end
    local N=AI_MMO.native_sessions
    local live=Chat and Chat.resolve(job.actor) or nil
    if not live or not N or not N.ready or N.boot_id~=job.boot or Chat.generation(live)~=job.generation then
        job.stage='travel_finished'
        pcall(AI_MMO.sidecar_post_async,'/soul/authority/receipt',{
            decision_id=job.id,character_guid=job.guid,player_guid=job.guid,outcome='unknown',
        },nil,function()end)
        if live and type(live[job.endTrip])=='function' then pcall(live[job.endTrip],live,job.id) end
        V.pending=nil
        return true
    end
    local ok,progress=pcall(live[job.readTrip],live,job.id)
    if ok and type(progress)=='table' and progress.phase=='walking' and now<job.deadline then return false end
    job.stage='travel_finished'
    local arrived=ok and type(progress)=='table' and progress.phase=='arrived' and now<job.deadline
    if type(live[job.endTrip])=='function' then pcall(live[job.endTrip],live,job.id) end
    V.pending=nil
    pcall(AI_MMO.sidecar_post_async,'/soul/authority/receipt',{
        decision_id=job.id,character_guid=job.guid,player_guid=job.guid,outcome=arrived and 'issued' or 'rejected',
    },nil,function()end)
    if arrived and AI_MMO.owned_auction_trial then
        AI_MMO.owned_auction_trial.reconcileAt=0
    end
    return true
end

function V.consider_auctioneer(raw,auction)
    if not enabled() or V.pending or V.decisions>=800 or busy() or not auction
        or os.getenv('AI_MMO_SOUL_AUCTION_PURCHASE_ENABLED')~='1'
        or type(AI_MMO.production_decode)~='function' then return false end
    local ok,journal=pcall(AI_MMO.production_decode,raw)
    if not ok or type(journal)~='table' or type(journal.owner)~='number' then return false end
    local players=GetPlayersInWorld() or {}
    if #players>3200 then return false end
    for _,p in ipairs(players) do
        local guid=p:GetGUIDLow()
        if guid>=100000 and guid<100100 and guid~=journal.owner and AI_MMO.is_playerbot_session(p)
            and type(p.ReadOwnedAuctioneerForLot)=='function' and type(p.StartOwnedAuctionTrip)=='function'
            and type(p.ReadOwnedAuctionTrip)=='function' and type(p.EndOwnedAuctionTrip)=='function' then
            local okRoute,route=pcall(p.ReadOwnedAuctioneerForLot,p,auction)
            if okRoute and valid_route(route) then
                if start_visit(p,auction,'auctioneer','buyer',route,'ReadOwnedAuctioneerForLot',
                    'StartOwnedAuctionTrip','ReadOwnedAuctionTrip','EndOwnedAuctionTrip') then return true end
            end
        end
    end
    return false
end

function V.consider_mailbox(raw,auction,wantRole)
    if not enabled() or V.pending or V.decisions>=800 or busy() or not auction
        or (wantRole~='seller' and wantRole~='buyer')
        or (wantRole=='seller' and os.getenv('AI_MMO_SOUL_AUCTION_COLLECTION_ENABLED')~='1')
        or (wantRole=='buyer' and os.getenv('AI_MMO_SOUL_AUCTION_PICKUP_ENABLED')~='1')
        or type(AI_MMO.production_decode)~='function' then return false end
    local ok,journal=pcall(AI_MMO.production_decode,raw)
    if not ok or type(journal)~='table' or type(journal.owner)~='number' then return false end
    local players=GetPlayersInWorld() or {}
    if #players>3200 then return false end
    for _,p in ipairs(players) do
        local guid=p:GetGUIDLow()
        local roleMatch=guid>=100000 and guid<100100 and ((wantRole=='seller' and guid==journal.owner)
            or (wantRole=='buyer' and guid~=journal.owner))
        if roleMatch and AI_MMO.is_playerbot_session(p)
            and type(p.ReadOwnedMailboxForAuction)=='function' and type(p.StartOwnedMailboxTrip)=='function'
            and type(p.ReadOwnedMailboxTrip)=='function' and type(p.EndOwnedMailboxTrip)=='function' then
            local okRoute,route=pcall(p.ReadOwnedMailboxForAuction,p,auction)
            if okRoute and valid_route(route) and route.role==wantRole then
                if start_visit(p,auction,'mailbox',wantRole,route,'ReadOwnedMailboxForAuction',
                    'StartOwnedMailboxTrip','ReadOwnedMailboxTrip','EndOwnedMailboxTrip') then return true end
            end
        end
    end
    return false
end
