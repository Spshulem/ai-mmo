local enabled=false
os.getenv=function()return enabled and '1' or nil end
local hooks,timers={},{}
function RegisterPlayerEvent(id,fn)hooks[id]=fn end
function CreateLuaEvent(fn)timers[#timers+1]=fn end
AI_MMO={is_playerbot_session=function(p)return not p.human end}
local p={money=2000}
function p:IsInWorld()return true end
function p:GetName()return 'Fixture' end
function GetPlayerByName()return p end
assert(loadfile('lua/scripts/01_chat_runtime.lua'))()
local item={count=3,guid=77}
function p:GetGUIDLow()return 7 end
function p:GetGUID()return 7 end
function p:IsAlive()return true end
function p:IsInCombat()return false end
function p:HasSkill()return self.profession end
function p:HasQuestForItem()return self.quest end
function p:GetItemByPos()return item end
function p:GetCoinage()return self.money end
local calls=0
function p:SubmitOwnedAuction()calls=calls+1;if self.fail then error('uncertain') end;return true end
function item:GetEntry()return 2589 end
function item:GetCount()return self.count end
function item:GetGUIDLow()return self.guid end
function item:GetOwnerGUID()return 7 end
function item:GetBagSlot()return 255 end
function item:GetSlot()return 23 end
function item:GetSellPrice()return 13 end
local auctioneer={GetNPCFlags=function()return 128 end}
function p:GetCreaturesInRange()return {auctioneer} end
local function fresh()assert(loadfile('lua/scripts/04_owned_auction_trial.lua'))();return AI_MMO.owned_auction_trial end
local T=fresh()
assert(not T.attempt(p,auctioneer,1,function()error('unobserved')end))
p.human=true;assert(not T.observe(p,item,3,1));p.human=nil
p.profession=true;assert(not T.observe(p,item,3,1));p.profession=nil
p.quest=true;assert(not T.observe(p,item,3,1));p.quest=nil
assert(not T.observe(p,item,2,1)) -- preexisting merged stack
assert(T.observe(p,item,3,1))
item.count=4;assert(not T.attempt(p,auctioneer,2));item.count=3
assert(T.observe(p,item,3,1));assert(not T.attempt(p,auctioneer,3602))
assert(T.observe(p,item,3,1));p.money=100;assert(not T.attempt(p,auctioneer,2));p.money=2000
local claimed=false
local function claim(r)assert(r.money==2000 and r.buyout==156);if claimed then return false end;claimed=true;return true end
assert(T.attempt(p,auctioneer,2,claim));assert(calls==1)
assert(not T.attempt(p,auctioneer,3,claim))
T=fresh();assert(T.observe(p,item,3,1));assert(not T.attempt(p,auctioneer,2,claim));assert(calls==1)
T=fresh();assert(T.observe(p,item,3,1));p.fail=true
assert(not T.attempt(p,auctioneer,2,function()return true end));assert(calls==2)
assert(not T.attempt(p,auctioneer,3,function()error('retry')end));assert(calls==2)
p.fail=nil
T=fresh();assert(T.observe(p,item,3,10))
T.poll(11,function()return true end);assert(calls==3,'poll must resolve captured actor and submit once')
T.poll(12,function()error('retry')end);assert(calls==3)
T=fresh();assert(T.observe(p,item,3,10));hooks[4](4,p);hooks[3](3,p)
T.poll(11,function()error('old session')end);assert(calls==3 and next(T.seen)==nil,'relogin invalidates loot evidence')
T=fresh();assert(T.observe(p,item,3,10));T.poll(3611,function()error('expired')end)
assert(next(T.seen)==nil and calls==3)
-- Exercise the registered production timer, not just a direct attempt helper.
enabled=true;T=fresh();os.time=function()return 100 end
local claims=0
os.execute=function()claims=claims+1;return false end -- never write real trial markers
hooks[32](32,p,item,3);assert(type(T.seen[7].actor)=='table')
timers[#timers]();assert(claims==1 and T.done and calls==3)
timers[#timers]();assert(claims==1,'failed claim stays consumed in-process')
print('earned auction one-shot trial tests: PASS')
