local enabled=true
os.getenv=function(key)return key=='AI_MMO_SOUL_AUCTION_COLLECTION_ENABLED' and enabled and '1' or nil end
local now,boot=100,'00000000-0000-4000-8000-000000000001'
os.time=function()return now end
local hooks,timers={},{}
function RegisterPlayerEvent(id,fn)hooks[id]=fn end
function CreateLuaEvent(fn)timers[#timers+1]=fn end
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
local quote,dispatches,claims,receipts='boot-body-scope-mail-wallet',0,0,{}
function p:ReadSoulAuctionCollectionOffer()
    if self.noOffer then return nil end
    return {source='native_auction_mail',boot_id=boot,character_guid=10,auction_id=30,mail_id=41,
        native_snapshot=quote,observed_at_ms=now*1000,collect_copper=86,wallet_copper=1000}
end
local uncertain,rejected=false,false
function p:SubmitSoulAuctionCollection(id,b,auction,snapshot,deadline)
    assert(type(id)=='string' and b==box and auction==30 and snapshot==quote and deadline>now*1000)
    dispatches=dispatches+1
    if uncertain then error('indeterminate handler') end
    return not rejected
end
local choice,deferDecision,deferClaim,lastDecision,lastClaim='accept',nil,nil,nil,nil
AI_MMO.json_get_string=function(body,key)return type(body)=='table' and body[key] end
AI_MMO.sidecar_post_async=function(path,body,_,callback)
    if path:match('/decide$') then
        assert(body.channel=='activity' and body.character_guid==body.player_guid)
        assert(body.collection_observation.listing_decision_id=='00000000-0000-4000-8000-000000000002')
        assert(body.options[1].action=='collect_auction');lastDecision=callback
        if deferDecision then return end
        callback(200,{choice=choice,action=choice=='accept' and 'collect_auction' or nil})
    elseif path:match('/claim$') then
        claims=claims+1;lastClaim=callback
        if deferClaim then return end
        callback(200,{action='collect_auction'})
    else
        assert(path:match('/receipt$'));receipts[#receipts+1]=body.outcome;callback(200,{})
    end
end
local journal={owner=10,decision_id='00000000-0000-4000-8000-000000000002'}
local function fresh()
    assert(loadfile('lua/scripts/04_owned_auction_collection.lua'))()
    enabled=true;p.human=nil;p.gone=nil;p.noOffer=nil;now=100;quote='boot-body-scope-mail-wallet';nearby={box}
    deferDecision=false;deferClaim=false;uncertain=false;rejected=false;choice='accept';receipts={}
    AI_MMO.native_sessions.ready=true;AI_MMO.native_sessions.boot_id=boot
    return AI_MMO.owned_auction_collection
end
local C=fresh()
enabled=false;assert(not C.request(p,box,journal,30));enabled=true
p.human=true;assert(not C.request(p,box,journal,30));p.human=nil
AI_MMO.native_sessions.ready=false;assert(not C.request(p,box,journal,30));AI_MMO.native_sessions.ready=true
assert(not C.request(p,box,{owner=11},30));assert(dispatches==0)
C=fresh();choice='decline';assert(C.request(p,box,journal,30));assert(dispatches==0 and claims==0 and not C.pending)
assert(not C.request(p,box,journal,30),'same opportunity is not consent to ask repeatedly')
C=fresh();assert(C.request(p,box,journal,30));assert(dispatches==1 and receipts[1]=='issued')
lastDecision(200,{choice='accept',action='collect_auction'});lastClaim(200,{action='collect_auction'});assert(dispatches==1)
for _,change in ipairs({function()p.gone=true end,function()nearby={} end,function()quote='changed-wallet' end,
    function()AI_MMO.native_sessions.boot_id='other-boot' end,function()enabled=false end,
    function()hooks[4](4,p)end,function()now=161 end}) do
    C=fresh();deferDecision=true;assert(C.request(p,box,journal,30));local before=dispatches
    change();lastDecision(200,{choice='accept',action='collect_auction'});assert(dispatches==before and not C.pending)
    C=fresh();deferClaim=true;assert(C.request(p,box,journal,30));before=dispatches
    change();lastClaim(200,{action='collect_auction'});assert(dispatches==before and not C.pending and receipts[1]=='rejected')
end
C=fresh();uncertain=true;assert(C.request(p,box,journal,30));assert(receipts[1]=='unknown')
local before=dispatches;lastClaim(200,{action='collect_auction'});assert(not C.request(p,box,journal,30));assert(dispatches==before)
C=fresh();rejected=true;assert(C.request(p,box,journal,30));assert(receipts[1]=='rejected')
C=fresh();deferDecision=true;assert(C.request(p,box,journal,30));timers[#timers]();before=dispatches
lastDecision(200,{choice='accept',action='collect_auction'});assert(dispatches==before and not C.pending)
C=fresh();C.decisions=8;assert(not C.request(p,box,journal,30))
print('PASS auction collection: independent choice, stale callbacks, exact mail/wallet, expiry, uncertainty and bounded dispatch')
