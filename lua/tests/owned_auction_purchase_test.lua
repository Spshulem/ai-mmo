local enabled=true
os.getenv=function(key)return key=='AI_MMO_SOUL_AUCTION_PURCHASE_ENABLED' and enabled and '1' or nil end
local now,boot=100,'00000000-0000-4000-8000-000000000001'
os.time=function()return now end
local hooks,timers={},{}
function RegisterPlayerEvent(id,fn)hooks[id]=fn end
function CreateLuaEvent(fn,interval,repeats)timers[#timers+1]={fn=fn,interval=interval,repeats=repeats} end
AI_MMO={native_sessions={ready=true,boot_id=boot},is_playerbot_session=function(p)return not p.human end}
local p,npc={},{GetGUIDLow=function()return 9 end}
local nearby={npc}
function p:GetGUIDLow()return 10 end
function p:GetName()return 'Fixture' end
function p:IsInWorld()return not self.gone end
function p:GetCreaturesInRange()return nearby end
function GetPlayerByName()return p end
function GetPlayersInWorld()return {p} end
assert(loadfile('lua/scripts/01_chat_runtime.lua'))()
local quote,dispatches,claims,receipts='boot-body-scope-lot-wallet-need',0,0,{}
function p:ReadSoulAuctionPurchaseOffer()
    if self.noOffer then return nil end
    return {source='native_recipe_deficit_and_auction',boot_id=boot,character_guid=10,auction_id=30,
        seller_character_guid=11,item_guid=20,quantity=2,buyout_copper=80,reserve_copper=1000,
        native_snapshot=quote,observed_at_ms=now*1000,wallet_copper=2000,deficit_count=1,excess_quantity=1}
end
local uncertain,rejected=false,false
function p:SubmitSoulAuctionPurchase(id,vendor,auction,snapshot,deadline)
    assert(type(id)=='string' and vendor==npc and auction==30 and snapshot==quote and deadline>now*1000)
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
        assert(body.purchase_observation.listing_decision_id=='00000000-0000-4000-8000-000000000002')
        assert(body.options[1].action=='buy_auction' and body.options[1].description:match('1 purchased units are excess'))
        lastDecision=callback
        if deferDecision then return end
        callback(200,{choice=choice,action=choice=='accept' and 'buy_auction' or nil})
    elseif path:match('/claim$') then
        claims=claims+1;lastClaim=callback
        if deferClaim then return end
        callback(200,{action='buy_auction'})
    elseif path:match('/auction%-purchase%-reconcile$') then
        projections=projections+1;callback(200,{phase='buyer_paid_mail_delivered'})
    else
        assert(path:match('/receipt$'));receipts[#receipts+1]=body.outcome;callback(200,{})
    end
end
local journal={owner=11,item=20,count=2,buyout=80,decision_id='00000000-0000-4000-8000-000000000002'}
local function fresh()
    assert(loadfile('lua/scripts/04_owned_auction_purchase.lua'))()
    enabled=true;p.human=nil;p.gone=nil;p.noOffer=nil;now=100;quote='boot-body-scope-lot-wallet-need';nearby={npc}
    deferDecision=false;deferClaim=false;uncertain=false;rejected=false;choice='accept';receipts={};timers={}
    AI_MMO.native_sessions.ready=true;AI_MMO.native_sessions.boot_id=boot
    return AI_MMO.owned_auction_purchase
end
local B=fresh()
enabled=false;assert(not B.request(p,npc,journal,30));enabled=true
p.human=true;assert(not B.request(p,npc,journal,30));p.human=nil
AI_MMO.native_sessions.ready=false;assert(not B.request(p,npc,journal,30));AI_MMO.native_sessions.ready=true
assert(not B.request(p,npc,{owner=10},30));assert(dispatches==0)
B=fresh();choice='decline';assert(B.request(p,npc,journal,30));assert(dispatches==0 and claims==0 and not B.pending)
assert(not B.request(p,npc,journal,30),'unchanged need is not permission to repeatedly ask')
B=fresh();assert(B.request(p,npc,journal,30));assert(dispatches==1 and receipts[1]=='issued')
lastDecision(200,{choice='accept',action='buy_auction'});lastClaim(200,{action='buy_auction'});assert(dispatches==1)
for _,change in ipairs({function()p.gone=true end,function()nearby={} end,function()quote='changed-wallet-or-need' end,
    function()AI_MMO.native_sessions.boot_id='other-boot' end,function()enabled=false end,
    function()hooks[4](4,p)end,function()now=161 end}) do
    B=fresh();deferDecision=true;assert(B.request(p,npc,journal,30));local before=dispatches
    change();lastDecision(200,{choice='accept',action='buy_auction'});assert(dispatches==before and not B.pending)
    B=fresh();deferClaim=true;assert(B.request(p,npc,journal,30));before=dispatches
    change();lastClaim(200,{action='buy_auction'});assert(dispatches==before and not B.pending and receipts[1]=='rejected')
end
B=fresh();uncertain=true;assert(B.request(p,npc,journal,30));assert(receipts[1]=='unknown')
local before=dispatches;lastClaim(200,{action='buy_auction'});assert(not B.request(p,npc,journal,30));assert(dispatches==before)
B=fresh();rejected=true;assert(B.request(p,npc,journal,30));assert(receipts[1]=='rejected')
B=fresh();deferDecision=true;assert(B.request(p,npc,journal,30));timers[#timers].fn();before=dispatches
lastDecision(200,{choice='accept',action='buy_auction'});assert(dispatches==before and not B.pending)
B=fresh();B.decisions=8;assert(not B.request(p,npc,journal,30))
B=fresh()
function p:ReadSoulAuctionPurchaseWitness(auction)
    return {boot_id=boot,character_guid=10,auction_id=auction,seller_character_guid=11,
        purchase_decision_id='00000000-0000-4000-8000-000000000003'}
end
assert(B.request(p,npc,journal,30));before=dispatches
assert(timers[1].interval==5000 and timers[1].repeats==60)
timers[1].fn();timers[1].fn();assert(projections==1 and dispatches==before)
print('PASS auction purchase: independent whole-lot choice, stale callbacks, exact need/price, uncertainty, bounded read-only reconciliation')
