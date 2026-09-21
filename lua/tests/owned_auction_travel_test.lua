-- Consent -> bounded native trip -> fresh exact NPC/stock -> one submission.
os.getenv=function()return nil end
local now=1000
os.time=function()return now end
local timers,nearby,choice,phase,starts,ends,submits,receipts,events,claims,delayed,routeSnapshot
function CreateLuaEvent(fn)timers[#timers+1]=fn end
local p={money=2000,linen=43,combat=false,epoch=7}
local item={}
function p:GetGUIDLow()return 7 end
function p:GetGUID()return 7 end
function p:IsAlive()return true end
function p:IsInCombat()return self.combat end
function p:HasSkill()return false end
function p:HasQuestForItem()return false end
function p:GetItemByPos(bag,slot)if bag==255 and slot==23 then return item end end
function p:GetCoinage()return self.money end
function p:GetItemCount()return self.linen end
function p:GetCreaturesInRange()return nearby end
function item:GetEntry()return 2589 end
function item:GetCount()return 3 end
function item:GetGUIDLow()return 77 end
function item:GetOwnerGUID()return 7 end
function item:GetBagSlot()return 255 end
function item:GetSlot()return 23 end
function item:GetSellPrice()return 13 end
local npc={GetGUIDLow=function()return 90 end,GetNPCFlags=function()return 128 end}
function p:ReadOwnedAuctioneer()
    return {spawn_id=99,distance_yards=100,snapshot=routeSnapshot}
end
function p:StartOwnedAuctionTrip(id,snapshot)
    assert(claims==1 and snapshot==routeSnapshot)
    starts=starts+1;self.trip=id;phase='walking';return true
end
function p:ReadOwnedAuctionTrip(id)
    assert(id==self.trip);return {phase=phase,auctioneer_guid=90}
end
function p:EndOwnedAuctionTrip(id)if id==self.trip then ends=ends+1;phase='finished' end end
function p:SubmitOwnedAuction(liveNpc,stack,bid,buyout)
    assert(liveNpc==npc and stack==item and bid==78 and buyout==156)
    submits=submits+1;return true
end
AI_MMO={is_playerbot_session=function()return true end,
    cached_playerbot_soul=function()return 42 end,
    chat_runtime={capture=function(player)return {epoch=player.epoch} end,
        resolve=function(ref)if ref.epoch==p.epoch then return p end end,scope=function()return 'fixed-scope' end},
    json_get_string=function(raw,key)return raw[key] end,
    soul_progress={describe=function()return 'No active task observed' end,enqueue_native_event=function(_,_,kind,_,payload)
        events[#events+1]={kind=kind,payload=payload};return true
    end}}
AI_MMO.sidecar_post_async=function(path,body,_,done)
    if path:match('/decide$') then
        assert(body.options[1].description:match('First walk') and #body.options[1].description<=500)
        assert(body.options[1].action=='list_auction' and body.economic_observation.buyer_demand=='unknown')
        if delayed then delayed.callback=done else done(200,{choice=choice,action=choice=='accept' and 'list_auction' or nil}) end
    elseif path:match('/claim$') then
        claims=claims+1;done(200,{action='list_auction'})
    elseif path:match('/receipt$') then receipts[#receipts+1]=body.outcome;done(200,{})
    else error('unexpected endpoint') end
end
local function claim()return true end
local function fresh()
    timers,nearby,choice,phase,starts,ends,submits,receipts,events,claims,delayed,routeSnapshot={}, {},'accept','idle',0,0,0,{}, {},0,nil,'native-route'
    p.money=2000;p.combat=false;p.trip=nil
    dofile('lua/scripts/04_owned_auction_trial.lua')
    local t=AI_MMO.owned_auction_trial;assert(t.observe(p,item,3,now));return t
end
local T=fresh();choice='decline';T.poll(now,claim)
assert(starts==0 and submits==0 and claims==0,'no goal assigned on refusal')
T=fresh();delayed={};T.poll(now,claim);p.epoch=p.epoch+1
delayed.callback(200,{choice='accept',action='list_auction'})
assert(starts==0 and claims==0,'a new session cannot reuse earned provenance or approval')
T=fresh();delayed={};T.poll(now,claim);routeSnapshot='changed-route'
delayed.callback(200,{choice='accept',action='list_auction'})
assert(starts==0,'changed native target invalidates consent')
T=fresh();T.poll(now,claim)
assert(starts==1 and submits==0 and T.pending,'walking is not a listing')
timers[1]();assert(T.pending,'the model callback timeout must not release an active trip')
T.poll(now,claim);assert(starts==1 and submits==0,'walking never replays admission')
phase='arrived';nearby={npc};T.poll(now,claim)
assert(submits==1 and ends==1 and T.done and not T.pending)
assert(receipts[1]=='issued' and events[1].kind=='auction.travel.completed')
assert(events[1].payload.listing_verified==false and events[1].payload.sale_verified==false)
T.poll(now,claim);assert(submits==1,'native submission is one-shot')
for _,change in ipairs({'wallet','combat','npc','deadline','failed'}) do
    T=fresh();T.poll(now,claim);phase='arrived';nearby={npc}
    if change=='wallet' then p.money=1999 end
    if change=='combat' then p.combat=true end
    if change=='npc' then nearby={} end
    if change=='deadline' then now=now+301 end
    if change=='failed' then phase='failed' end
    T.poll(now,claim)
    assert(submits==0 and not T.pending and ends==1,'changed state must abort the exact sale: '..change)
end
print('Soul-owned auction trip consent, fresh arrival, exact quote and one-shot submission PASS')
