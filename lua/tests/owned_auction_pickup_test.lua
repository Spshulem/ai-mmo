local enabled=true
os.getenv=function(key)return key=='AI_MMO_SOUL_AUCTION_PICKUP_ENABLED' and enabled and '1' or nil end
local now,boot=100,'00000000-0000-4000-8000-000000000001'
os.time=function()return now end
local hooks,timers={},{}
function RegisterPlayerEvent(id,fn)hooks[id]=fn end
function CreateLuaEvent(fn,interval,repeats)timers[#timers+1]={fn=fn,interval=interval,repeats=repeats} end
AI_MMO={native_sessions={ready=true,boot_id=boot},is_playerbot_session=function(p)return not p.human end}
local p,box={},{GetGUIDLow=function()return 9 end}
local nearby={box}
function p:GetGUIDLow()return 10 end
function p:GetName()return 'Fixture' end
function p:IsInWorld()return not self.gone end
function p:GetGameObjectsInRange()return nearby end
function GetPlayerByName()return p end
function GetPlayersInWorld()return {p} end
assert(loadfile('lua/scripts/01_chat_runtime.lua'))()
local quote,dispatches,claims,receipts='boot-body-mail-item-slot',0,0,{}
function p:ReadSoulAuctionPickupOffer()
    if self.noOffer then return nil end
    return {source='native_auction_item_mail',boot_id=boot,character_guid=10,auction_id=30,mail_id=40,
        seller_character_guid=11,item_guid=20,quantity=2,buyout_copper=80,
        native_snapshot=quote,observed_at_ms=now*1000,wallet_copper=1920,carried_before=0,bag_guid=0,slot=23}
end
local uncertain,rejected=false,false
function p:SubmitSoulAuctionPickup(id,mailbox,auction,snapshot,deadline)
    assert(type(id)=='string' and mailbox==box and auction==30 and snapshot==quote and deadline>now*1000)
    dispatches=dispatches+1
    if uncertain then error('indeterminate handler') end
    return not rejected
end
local choice,deferDecision,deferClaim,lastDecision,lastClaim='accept',nil,nil,nil,nil
AI_MMO.json_get_string=function(body,key)return type(body)=='table' and body[key] end
local projections=0
AI_MMO.sidecar_post_async=function(path,body,_,callback)
    if path:match('/decide$') then
        assert(body.channel=='activity' and body.character_guid==body.player_guid)
        assert(body.pickup_observation.listing_decision_id=='00000000-0000-4000-8000-000000000002')
        assert(body.options[1].action=='take_auction_item')
        lastDecision=callback
        if deferDecision then return end
        callback(200,{choice=choice,action=choice=='accept' and 'take_auction_item' or nil})
    elseif path:match('/claim$') then
        claims=claims+1;lastClaim=callback
        if deferClaim then return end
        callback(200,{action='take_auction_item'})
    elseif path:match('/auction%-pickup%-reconcile$') then
        projections=projections+1;callback(200,{phase='buyer_usable_inventory'})
    else
        assert(path:match('/receipt$'));receipts[#receipts+1]=body.outcome;callback(200,{})
    end
end
local journal={owner=11,item=20,count=2,buyout=80,decision_id='00000000-0000-4000-8000-000000000002'}
local function fresh()
    assert(loadfile('lua/scripts/04_owned_auction_pickup.lua'))()
    enabled=true;p.human=nil;p.gone=nil;p.noOffer=nil;now=100;quote='boot-body-mail-item-slot';nearby={box}
    deferDecision=false;deferClaim=false;uncertain=false;rejected=false;choice='accept';receipts={};timers={}
    AI_MMO.native_sessions.ready=true;AI_MMO.native_sessions.boot_id=boot
    return AI_MMO.owned_auction_pickup
end
local P=fresh()
enabled=false;assert(not P.request(p,box,journal,30));enabled=true
p.human=true;assert(not P.request(p,box,journal,30));p.human=nil
AI_MMO.native_sessions.ready=false;assert(not P.request(p,box,journal,30));AI_MMO.native_sessions.ready=true
assert(not P.request(p,box,{owner=10},30));assert(dispatches==0)
P=fresh();choice='decline';assert(P.request(p,box,journal,30));assert(dispatches==0 and claims==0 and not P.pending)
assert(not P.request(p,box,journal,30),'unchanged mail cannot repeatedly purchase another choice')
P=fresh();assert(P.request(p,box,journal,30));assert(dispatches==1 and receipts[1]=='issued')
lastDecision(200,{choice='accept',action='take_auction_item'});lastClaim(200,{action='take_auction_item'});assert(dispatches==1)
for _,change in ipairs({function()p.gone=true end,function()nearby={} end,function()quote='changed-item-or-slot' end,
    function()AI_MMO.native_sessions.boot_id='other-boot' end,function()enabled=false end,
    function()hooks[4](4,p)end,function()now=161 end}) do
    P=fresh();deferDecision=true;assert(P.request(p,box,journal,30));local before=dispatches
    change();lastDecision(200,{choice='accept',action='take_auction_item'});assert(dispatches==before and not P.pending)
    P=fresh();deferClaim=true;assert(P.request(p,box,journal,30));before=dispatches
    change();lastClaim(200,{action='take_auction_item'});assert(dispatches==before and not P.pending and receipts[1]=='rejected')
end
P=fresh();uncertain=true;assert(P.request(p,box,journal,30));assert(receipts[1]=='unknown')
local before=dispatches;lastClaim(200,{action='take_auction_item'});assert(not P.request(p,box,journal,30));assert(dispatches==before)
P=fresh();rejected=true;assert(P.request(p,box,journal,30));assert(receipts[1]=='rejected')
P=fresh();deferDecision=true;assert(P.request(p,box,journal,30));timers[#timers].fn();before=dispatches
lastDecision(200,{choice='accept',action='take_auction_item'});assert(dispatches==before and not P.pending)
P=fresh();P.decisions=8;assert(not P.request(p,box,journal,30))
P=fresh()
function p:ReadSoulAuctionPickupWitness(auction)
    return {boot_id=boot,character_guid=10,auction_id=auction,seller_character_guid=11,
        pickup_decision_id='00000000-0000-4000-8000-000000000003'}
end
assert(P.request(p,box,journal,30));before=dispatches
assert(timers[1].interval==5000 and timers[1].repeats==60)
timers[1].fn();timers[1].fn();assert(projections==1 and dispatches==before and P.completed[30])
print('PASS auction pickup: independent choice, exact mail/slot, stale callbacks, uncertainty, bounded custody reconciliation')
