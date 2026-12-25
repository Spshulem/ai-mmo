local env={
    AI_MMO_OWNED_AUCTION_TRIAL='1',
    AI_MMO_SOUL_AUCTION_PURCHASE_ENABLED='1',
    AI_MMO_SOUL_AUCTION_COLLECTION_ENABLED='1',
    AI_MMO_SOUL_AUCTION_PICKUP_ENABLED='1',
}
os.getenv=function(k)return env[k] end
local now=100
os.time=function()return now end
function CreateLuaEvent()end

local seller={guid=7,name='Seller'}
local buyer={guid=8,name='Buyer'}
for _,actor in ipairs({seller,buyer}) do
    function actor:IsInWorld()return true end
    function actor:GetGUIDLow()return self.guid end
    function actor:GetName()return self.name end
    function actor:GetMapId()return 0 end
    function actor:GetInstanceId()return 0 end
    function actor:GetPhaseMask()return 1 end
    function actor:GetZoneId()return 12 end
end
function GetPlayerByName(name)
    if name=='Seller' then return seller end
    if name=='Buyer' then return buyer end
end
function GetPlayersInWorld()return {seller,buyer} end
function RegisterPlayerEvent()end

AI_MMO={
    is_playerbot_session=function()return true end,
    native_sessions={ready=true,boot_id='00000000-0000-4000-8000-000000000001'},
    production_decode=function()return {owner=7,decision_id='00000000-0000-4000-8000-000000000099'} end,
    json_get_string=function(raw,key)return type(raw)=='table' and raw[key] end,
    owned_auction_trial={reconcileAt=60},
}
assert(loadfile('lua/scripts/01_chat_runtime.lua'))()

local auctioneerTrip,mailboxTrip=nil,nil
local endedAuctioneer,endedMailbox=0,0
function buyer:ReadOwnedAuctioneerForLot(auction)
    assert(auction==30)
    if auctioneerTrip then return nil end
    return {spawn_id=501,distance_yards=42.5,snapshot='0:1:501:10:20:30',quantity=2,buyout_copper=80,wallet_copper=2000,recipe_spell_id=3276}
end
function buyer:StartOwnedAuctionTrip(id,snap)
    assert(snap=='0:1:501:10:20:30')
    auctioneerTrip={id=id,phase='walking',auctioneer_guid=900}
    return true
end
function buyer:ReadOwnedAuctionTrip(id)
    if auctioneerTrip and auctioneerTrip.id==id then return auctioneerTrip end
end
function buyer:EndOwnedAuctionTrip(id)
    assert(auctioneerTrip and auctioneerTrip.id==id)
    endedAuctioneer=endedAuctioneer+1
    auctioneerTrip=nil
    return true
end

function seller:ReadOwnedMailboxForAuction(auction)
    assert(auction==30)
    if mailboxTrip then return nil end
    return {spawn_id=601,distance_yards=18.2,snapshot='mailbox:0:1:601:5:6:7',mail_id=401,role='seller',quantity=0,collect_copper=148}
end
function seller:StartOwnedMailboxTrip(id,snap)
    assert(snap=='mailbox:0:1:601:5:6:7')
    mailboxTrip={id=id,phase='walking',mailbox_guid=700}
    return true
end
function seller:ReadOwnedMailboxTrip(id)
    if mailboxTrip and mailboxTrip.id==id then return mailboxTrip end
end
function seller:EndOwnedMailboxTrip(id)
    assert(mailboxTrip and mailboxTrip.id==id)
    endedMailbox=endedMailbox+1
    mailboxTrip=nil
    return true
end

local receipts={}
local choice='accept'
AI_MMO.sidecar_post_async=function(path,body,_,cb)
    if path=='/soul/authority/decide' then
        local act=body.options[1].action
        cb(200,{choice=choice,action=choice=='accept' and act or nil})
    elseif path=='/soul/authority/claim' then
        local act=body.snapshot:match('^([^|]+)|')
        cb(200,{action=act})
    elseif path=='/soul/authority/receipt' then
        receipts[#receipts+1]=body.outcome
        cb(200,{})
    end
end

assert(loadfile('lua/scripts/04_owned_auction_visit.lua'))()
local V=AI_MMO.owned_auction_visit

-- Buyer walks to auctioneer, lease releases immediately on arrival, reconcileAt resets to 0.
assert(V.consider_auctioneer('{"owner":7}',30))
assert(V.pending and auctioneerTrip and auctioneerTrip.phase=='walking')
assert(not V.drive(now))
auctioneerTrip.phase='arrived'
assert(V.drive(now+5))
assert(endedAuctioneer==1 and not auctioneerTrip and not V.pending)
assert(receipts[#receipts]=='issued' and AI_MMO.owned_auction_trial.reconcileAt==0)

-- Seller walks to mailbox, lease releases immediately on arrival, reconcileAt resets to 0.
AI_MMO.owned_auction_trial.reconcileAt=120
assert(V.consider_mailbox('{"owner":7}',30,'seller'))
assert(V.pending and mailboxTrip and mailboxTrip.phase=='walking')
mailboxTrip.phase='arrived'
assert(V.drive(now+10))
assert(endedMailbox==1 and not mailboxTrip and not V.pending)
assert(receipts[#receipts]=='issued' and AI_MMO.owned_auction_trial.reconcileAt==0)

print('PASS owned auction visit: independent auctioneer/mailbox consent, immediate lease release on arrival, reconcile wakeup')
