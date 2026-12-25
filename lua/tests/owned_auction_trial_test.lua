local enabled=false
os.getenv=function(key)if key=='AI_MMO_FIXED_COHORT_SIZE' then return nil end;return enabled and '1' or nil end
local hooks,timers={},{}
function RegisterPlayerEvent(id,fn)hooks[id]=fn end
function CreateLuaEvent(fn)timers[#timers+1]=fn end
AI_MMO={is_playerbot_session=function(p)return not p.human end}
local p={money=2000,linen=43,skills={}}
function p:IsInWorld()return true end
function p:GetName()return 'Fixture' end
function GetPlayerByName()return p end
assert(loadfile('lua/scripts/01_chat_runtime.lua'))()
local item={count=3,guid=77}
function p:GetGUIDLow()return 7 end
function p:GetGUID()return 7 end
function p:GetTeam()return 0 end
function p:GetMapId()return 0 end
function p:GetInstanceId()return 0 end
function p:GetPhaseMask()return 1 end
function p:GetZoneId()return 12 end
function p:IsAlive()return true end
function p:IsInCombat()return self.combat==true end
function p:HasSkill(id)return self.skills[id]~=nil end
function p:GetSkillValue(id)return self.skills[id] end
function p:HasQuestForItem()return self.quest end
local fullBags=false
function p:GetItemByPos(bag,slot)
    if bag==255 and slot>=23 and slot<=38 and (slot==23 or fullBags) then return item end
end
function p:GetCoinage()return self.money end
function p:GetItemCount()return self.linen end
local calls,claims,receipts=0,0,0
function p:SubmitOwnedAuction(_,stack)assert(stack==item);calls=calls+1;if self.fail then error('uncertain') end;return true end
function item:GetEntry()return 2589 end
function item:GetCount()return self.count end
function item:GetGUIDLow()return self.guid end
function item:GetOwnerGUID()return 7 end
function item:GetBagSlot()return 255 end
function item:GetSlot()return 23 end
function item:GetSellPrice()return 13 end
local auctioneer={GetNPCFlags=function()return 128 end,GetGUIDLow=function()return 90 end}
local nearby={auctioneer}
function p:GetCreaturesInRange()return nearby end
local now,choice,claimCode,decisionCode,delayed=10,'accept',200,200,nil
local delayedClaim=nil
os.time=function()return now end
AI_MMO.json_get_string=function(raw,key)return type(raw)=='table' and raw[key] end
AI_MMO.sidecar_post_async=function(path,body,_,callback)
    if path:match('/decide$') then
        assert(body.channel=='activity' and body.character_guid==body.player_guid)
        assert(body.options[1].action=='list_auction')
        assert(body.economic_observation.bag_slots==16)
        assert(body.economic_observation.free_slots==(fullBags and 0 or 15))
        assert(body.economic_observation.retained_count==40)
        assert(body.economic_observation.buyer_demand=='unknown')
        if delayed then delayed.callback=callback;return end
        callback(decisionCode,{choice=choice,action=choice=='accept' and 'list_auction' or nil})
    elseif path:match('/claim$') then
        if delayedClaim then delayedClaim.callback=callback;return end
        callback(claimCode,{action='list_auction'})
    else
        assert(path:match('/receipt$'));receipts=receipts+1;callback(200,{})
    end
end
local claimed=false
local function claim(r)
    claims=claims+1;assert(r.money==2000 and r.buyout==156)
    if claimed then return false end
    claimed=true;return true
end
local function fresh()
    assert(loadfile('lua/scripts/04_owned_auction_trial.lua'))()
    claimed=false;choice='accept';claimCode=200;decisionCode=200;delayed=nil;delayedClaim=nil;nearby={auctioneer}
    return AI_MMO.owned_auction_trial
end
local T=fresh()
p.human=true;assert(not T.observe(p,item,3,now));p.human=nil
p.skills={[197]=74};assert(T.observe(p,item,3,now))
assert(not T.request(p,auctioneer,now,claim),'linen-stage tailoring protection is checked at decision time')
for _,skill in ipairs({164,165,171,202,333,755,773}) do
    p.skills={[skill]=80};assert(T.observe(p,item,3,now),'non-linen professions must not exclude seller')
end
p.skills={[129]=79};assert(T.observe(p,item,3,now));assert(not T.request(p,auctioneer,now,claim))
p.skills={[129]=80,[197]=75,[182]=50,[186]=100,[393]=90}
assert(T.observe(p,item,3,now),'gathering, non-linen tailoring and advanced First Aid must not exclude seller')
p.quest=true;assert(T.observe(p,item,3,now));assert(not T.request(p,auctioneer,now,claim));p.quest=nil
assert(not T.observe(p,item,2,now),'merged preexisting stack is not freshly earned')
assert(not T.attempt(p,auctioneer,now,claim),'attempt requires accepted, claimed decision')
item.count=4;assert(not T.request(p,auctioneer,now,claim));item.count=3
T=fresh();T.observe(p,item,3,now);now=3611;assert(not T.request(p,auctioneer,now,claim));now=10
T=fresh();T.observe(p,item,3,now);p.linen=4;assert(not T.request(p,auctioneer,now,claim));p.linen=43
T=fresh();item.count=1;T.observe(p,item,1,now);assert(not T.request(p,auctioneer,now,claim));item.count=3
p.money=100;assert(not T.request(p,auctioneer,now,claim));p.money=2000
for _,refusal in ipairs({'decline','clarify','continue'}) do
    T=fresh();T.observe(p,item,3,now);choice=refusal;T.poll(now,claim)
    assert(calls==0 and claims==0)
end
fullBags=true;T=fresh();T.observe(p,item,3,now);choice='decline';T.poll(now,claim)
assert(calls==0 and claims==0,'a full bag does not override the soul refusing to sell')
fullBags=false
T=fresh();p.combat=true
assert(T.observe(p,item,3,now),'combat loot must retain earned-stock evidence')
assert(not T.request(p,auctioneer,now,claim),'observation cannot authorize selling during combat')
assert(T.decisions==0 and calls==0 and claims==0)
p.combat=false;choice='decline';T.poll(now,claim)
assert(T.decisions==1 and calls==0 and claims==0,'the soul can refuse after combat ends')
T=fresh();T.observe(p,item,3,now);delayed={};T.poll(now,claim)
local combatCallback=delayed.callback;p.combat=true
combatCallback(200,{choice='accept',action='list_auction'})
assert(calls==0 and claims==0,'combat beginning during inference invalidates execution')
p.combat=false
T=fresh();T.observe(p,item,3,now);delayed={};T.poll(now,claim)
local bagCallback=delayed.callback;fullBags=true
bagCallback(200,{choice='accept',action='list_auction'})
assert(calls==0 and claims==0,'changed bag pressure invalidates the earlier choice')
fullBags=false
T=fresh();T.observe(p,item,3,now);decisionCode=503;T.poll(now,claim);assert(calls==0)
T=fresh();T.observe(p,item,3,now);claimCode=409;T.poll(now,claim);assert(calls==0)
T=fresh();T.observe(p,item,3,now);delayed={};T.poll(now,claim)
local callback=delayed.callback;p.money=1999;callback(200,{choice='accept',action='list_auction'})
assert(calls==0 and claims==0,'changed funds invalidate approval');p.money=2000
T=fresh();T.observe(p,item,3,now);delayed={};T.poll(now,claim)
callback=delayed.callback;hooks[4](4,p);hooks[3](3,p);callback(200,{choice='accept',action='list_auction'})
assert(calls==0 and claims==0,'relogin invalidates loot evidence')
T=fresh();T.observe(p,item,3,now);delayed={};T.poll(now,claim)
callback=delayed.callback
nearby={}
local oldFlags=auctioneer.GetNPCFlags
auctioneer.GetNPCFlags=function()error('stale auctioneer dereference')end
callback(200,{choice='accept',action='list_auction'})
assert(calls==0 and claims==0 and not T.pending,'despawn must abort before native access')
auctioneer.GetNPCFlags=oldFlags
T=fresh();T.observe(p,item,3,now);delayedClaim={};T.poll(now,claim)
nearby={};delayedClaim.callback(200,{action='list_auction'})
assert(calls==0 and claims==0 and not T.pending,'departure during claim must abort')
T=fresh();T.observe(p,item,3,now);T.poll(now,claim)
assert(calls==1 and claims==1 and receipts==1 and T.done)
T.poll(now,claim);assert(calls==1,'no native retry')
T=fresh();T.observe(p,item,3,now);claimed=true;T.poll(now,claim);assert(calls==1 and T.done)
T=fresh();T.observe(p,item,3,now);p.fail=true;T.poll(now,claim);p.fail=nil
assert(calls==2 and T.done);T.poll(now,claim);assert(calls==2,'ambiguous dispatch never retries')
T=fresh();choice='decline'
for i=1,12 do T.observe(p,item,3,now);T.poll(now,claim) end
assert(T.decisions==8,'bounded inference per runtime trial')
enabled=true;T=fresh();os.execute=function()return false end
hooks[32](32,p,item,3);timers[#timers]()
assert(T.done and calls==2,'production timer uses decision and durable claim')
T=fresh();T.observe(p,item,3,now)
local originalPrint=print
local reports={}
print=function(line)reports[#reports+1]=line end
p.money=100;T.poll(now,claim);p.money=2000
assert(not T.report(now+299),'audit output is rate limited')
assert(T.report(now+300))
assert(#reports==1 and reports[1]:match('reserve_blocked=1'))
assert(reports[1]:match('observed=1') and reports[1]:match('requested=0'))
assert(not reports[1]:match('Fixture') and not reports[1]:match('owner='),'aggregate only')
assert(not T.report(now+300),'same interval is not repeated')
assert(T.report(now+600) and reports[2]:match('reserve_blocked=0') and reports[2]:match('observed=0'),'interval counters reset')
assert(calls==2 and not T.done,'reporting does not dispatch or consume the trial')
print=originalPrint
T=fresh();reports={}
p.human=true;assert(not T.observe(p,item,3,now));p.human=nil
local originalEntry=item.GetEntry
item.GetEntry=function()return 1 end
assert(not T.observe(p,item,3,now));item.GetEntry=originalEntry
assert(not T.observe(p,item,2,now))
assert(T.observe(p,item,3,now))
print=function(line)reports[#reports+1]=line end
assert(T.report(now+300))
assert(reports[1]:match('loot_events=4') and reports[1]:match('loot_ineligible=1'))
assert(reports[1]:match('loot_other_item=1') and reports[1]:match('loot_stack_rejected=1'))
assert(reports[1]:match('observed=1') and T.decisions==0 and not T.done)
assert(T.report(now+600) and reports[2]:match('loot_events=0'),'input counters reset per interval')
print=originalPrint
T=fresh();T.observe(p,item,3,now);delayed={};delayedClaim={};T.poll(now,claim)
callback=delayed.callback
local newAuctioneer={GetNPCFlags=oldFlags,GetGUIDLow=function()return 90 end}
nearby={newAuctioneer}
auctioneer.GetNPCFlags=function()error('captured auctioneer used instead of fresh lookup')end
callback(200,{choice='accept',action='list_auction'})
local nativeBefore=calls
callback(200,{choice='accept',action='list_auction'})
delayedClaim.callback(200,{action='list_auction'})
delayedClaim.callback(200,{action='list_auction'})
assert(calls==nativeBefore+1,'duplicate callbacks must submit exactly once with fresh auctioneer')
auctioneer.GetNPCFlags=oldFlags
print('earned auction consent, surplus, stale/session fences, bounded inference, no replay PASS')

-- Read-only outcome observation is restart-safe and cannot execute an auction.
local originalPost=AI_MMO.sidecar_post_async
local readCalls,reply=0,nil
AI_MMO.sidecar_post_async=function(path,body,_,callback)
    assert(path=='/soul/authority/auction-reconcile' and body.intent_json=='{"fixture":true}')
    readCalls=readCalls+1;reply=callback
end
local R=fresh()
local beforeNative=calls
assert(not R.reconcile(1,function()return string.rep('x',2049)end))
assert(R.reconcile(61,function()return '{"fixture":true}'end))
local oldReply=reply
assert(not R.reconcile(62,function()error('pending must not read journal')end))
assert(R.reconcile(121,function()return '{"fixture":true}'end),'lost callback must recover with read-only reconciliation')
oldReply(200,{phase='sale_mail_verified'})
assert(not R.reconcileEnded,'stale callback cannot end the newer read')
reply(200,{phase='listing_verified'})
assert(not R.reconcileEnded,'a listing is not settlement')
assert(R.reconcile(181,function()return '{"fixture":true}'end))
reply(200,{phase='sale_mail_verified'})
assert(not R.reconcileEnded,'available sale mail is not collected proceeds')
assert(R.reconcile(241,function()return '{"fixture":true}'end))
R.reconcileAuctionId=30
AI_MMO.owned_auction_pickup={completed={},consider=function()return false end}
reply(200,{phase='seller_wallet_collected'})
assert(not R.reconcileEnded,'seller collection must not suppress the buyer pickup')
AI_MMO.owned_auction_pickup.completed[30]=true
assert(R.reconcile(301,function()return '{"fixture":true}'end))
reply(200,{phase='seller_wallet_collected'})
assert(R.reconcileEnded and not R.reconcile(361,function()error('terminal must stop polling')end))
assert(calls==beforeNative and readCalls==5,'outcome observation cannot retry native auction submission')
AI_MMO.owned_auction_pickup=nil
local native={boot_id='current-boot',character_guid=7,auction_id=30}
AI_MMO.native_sessions={ready=true,boot_id='current-boot'}
AI_MMO.production_decode=function(raw)return type(raw)=='table' and raw or {owner=7} end
function GetPlayersInWorld()return {p} end
function p:ReadSoulAuctionCollectionWitness(id)assert(id==30);return native end
R=fresh();R.reconcileAuctionId=30
local sent
AI_MMO.sidecar_post_async=function(path,body,_,callback)
    assert(path=='/soul/authority/auction-reconcile');sent=body;reply=callback
end
assert(R.reconcile(1,function()return '{"fixture":true}'end))
assert(sent.native_collection.character_guid==7 and type(sent.native_collection.actor_generation)=='number')
assert(native.actor_generation==nil,'do not decorate a cached native table in place')
reply(409,{reason='auction_collection_actor_not_current'})
assert(not R.reconcileEnded,'stale receipt does not terminate original listing reconciliation')
native.boot_id='retired-boot'
assert(R.reconcile(61,function()return '{"fixture":true}'end))
assert(sent.native_collection==nil,'old-boot native evidence is not rebound on Lua reload')
reply(200,{phase='sale_mail_verified',auction_id=30})
assert(not R.reconcileEnded and R.reconcileAuctionId==30)
assert(calls==beforeNative,'the reader must not dispatch mail collection or another listing')
AI_MMO.sidecar_post_async=originalPost
print('earned auction outcome read restart, lost/stale callbacks and no execution replay PASS')

-- New earned-stock evidence binds the body at loot time and cannot be rebound
-- after a native generation change, even when its character GUID is unchanged.
local exactBoot='00000000-0000-4000-8000-000000000001'
AI_MMO.native_sessions={ready=true,boot_id=exactBoot}
local nativeGeneration=7
function p:ReadSoulRecovery()return {native_generation=nativeGeneration}end
T=fresh();assert(T.observe(p,item,3,now))
assert(T.seen[7].native_origin.native_generation==7)
nativeGeneration=8
local beforeChanged=calls
assert(not T.request(p,auctioneer,now,claim) and calls==beforeChanged)
nativeGeneration=7
local oldOpen,oldExecute=io.open,os.execute
local savedJournal
io.open=function(_,mode)
    assert(mode=='w')
    return {write=function(self,raw)savedJournal=raw;return self end,close=function()return true end}
end
os.execute=function()return true end
T=fresh();assert(T.observe(p,item,3,now));T.poll(now)
assert(savedJournal:match('"native_origin"') and savedJournal:find(exactBoot,1,true))
assert(savedJournal:match('"native_generation":7') and savedJournal:match('"observed_at_ms":10000'))
io.open,os.execute=oldOpen,oldExecute
local witness={boot_id=exactBoot,character_guid=7,item_guid=77,native_generation=7}
function p:ReadSoulAuctionListingWitness(guid)assert(guid==77);return witness end
AI_MMO.production_decode=function()return {owner=7,item=77,native_origin={boot_id=exactBoot,
    native_generation=7,actor_generation=AI_MMO.chat_runtime.generation(p)}}end
AI_MMO.sidecar_post_async=function(path,body,_,callback)sent=body;reply=callback end
R=fresh();assert(R.reconcile(1,function()return '{"fixture":true}'end))
assert(sent.native_listing.item_guid==77 and witness.actor_generation==nil)
reply(409,{reason='auction_listing_actor_not_current'});assert(not R.reconcileEnded)
witness.native_generation=8
assert(R.reconcile(61,function()return '{"fixture":true}'end));assert(sent.native_listing==nil)
AI_MMO.sidecar_post_async=originalPost
print('earned listing original body, native epoch fence, durable origin and read-only witness PASS')
