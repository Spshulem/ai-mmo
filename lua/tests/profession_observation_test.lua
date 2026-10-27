AI_MMO={native_sessions={confirmed=function()return true end},chat_runtime={actor_kind=function()return 'playerbot' end}}
local function item(count,bound,id)
    return {GetEntry=function()return id or 2840 end,GetCount=function()return count end,
        CanBeTraded=function()return not bound end,IsSoulBound=function()return bound end,IsBoundAccountWide=function()return false end}
end
local calls=0
local p={ReadCraftRecipe=function(_,id)
    if id~=2663 then return end
    return {spell_id=id,skill_id=164,required_rank=1,output={item_id=2853,count=1},reagents={{item_id=2840,count=2}}}
end,GetSkillValue=function()return 25 end,HasQuestForItem=function()return false end,
GetItemByPos=function(_,bag,slot)
    calls=calls+1
    assert(bag==255 and slot>=19 and slot<=38,'only inventory bags/backpack scanned')
    if slot==23 then return item(5,false) end
    if slot==24 then return item(50,true) end
end}
assert(loadfile('lua/scripts/17_profession_observation.lua'))()
local F=AI_MMO.profession_observation
local s=F.snapshot(p,{2663},{[2840]=3})
assert(s and #s.recipes==1 and s.inventory[1].count==5 and s.reserves[1].count==3)
assert(calls==20,'bounded backpack and bag-container observations')
local originalInventory=p.GetItemByPos
p.GetItemByPos=function(self,bag,slot)
    if bag==255 and slot==25 then return item(8,false,2853) end
    if bag==255 and slot==26 then return item(20,true,2853) end
    return originalInventory(self,bag,slot)
end
assert(not F.snapshot(p,{2663},{[2840]=3}),'owned output requires an explicit reserve')
local stocked=F.snapshot(p,{2663},{[2840]=3,[2853]=2})
assert(stocked.inventory[2].item_id==2853 and stocked.inventory[2].count==8,'only tradeable output is observed')
assert(stocked.reserves[2].item_id==2853 and stocked.reserves[2].count==2,'output reserve survives observation')
p.GetItemByPos=originalInventory
assert(not F.snapshot(p,{2663},{}),'missing reserves must not default to spendable')
assert(not F.snapshot(p,{2663,2663},{[2840]=0}),'duplicate recipe input rejected')
p.HasQuestForItem=function()return true end
assert(#F.snapshot(p,{2663},{[2840]=0}).inventory==0,'quest material protected')
p.ReadCraftRecipe=nil;assert(not F.snapshot(p,{2663},{}),'missing native bridge is unavailable')
p.HasQuestForItem=function()return false end
local supply=F.snapshot(p,{}, {[2840]=2},{2840})
assert(supply and #supply.recipes==0 and #supply.skills==0 and supply.inventory[1].count==5,
    'supply-only observation uses real bags without a recipe API')
assert(supply.reserves[1].count==2)
assert(not F.snapshot(p,{}, {},{2840}),'supply requires explicit reserves')
assert(not F.snapshot(p,{}, {[2840]=0},{2840,2840}),'duplicate supply IDs rejected')
assert(not F.snapshot(p,{}, {},{}),'empty observation rejected')
local tooMany={};for i=1,17 do tooMany[i]=i end
assert(not F.snapshot(p,{}, {},tooMany),'bounded supply catalog')
for _,id in ipairs({0,-1,1.5,4294967296,'2840'}) do
    assert(not F.snapshot(p,{}, {[2840]=0},{id}),'invalid supply item rejected')
end
p.HasQuestForItem=function()return true end
assert(#F.snapshot(p,{}, {[2840]=0},{2840}).inventory==0,'supply never exposes quest materials')
AI_MMO.native_sessions.confirmed=function()return false end
assert(not F.snapshot(p,{2663},{}),'unregistered actor rejected')
print('Profession native observation: bounded inventory, protected stock, reserves and readiness PASS')

-- Requests remain bounded and stale callbacks cannot cross body generations.
local generation,delivered,request,timers=1,0,nil,{}
p.GetGUIDLow=function()return 70 end
AI_MMO.native_sessions={confirmed=function()return true end,boot_id='boot',generation=function()return generation end,enrolled=function()return true end}
AI_MMO.chat_runtime.capture=function(actor)return actor end
AI_MMO.chat_runtime.resolve=function(ref)return ref end
AI_MMO.cached_playerbot_soul=function()return 7 end
function CreateLuaEvent(fn)timers[#timers+1]=fn end
F.snapshot=function()return {observed_ms=1000} end
AI_MMO.sidecar_post_async=function(path,body,_,cb)
    assert(path=='/living-world/native/profession-plan' and body.expected_version==2 and body.generation==generation)
    request=cb;return true
end
local function callback(body)delivered=delivered+1;assert(body=='plan') end
assert(F.plan(p,{2663},{},{},2,callback))
assert(not F.plan(p,{2663},{},{},2,callback),'single pending observation plan')
request(200,'plan');request(200,'plan');assert(delivered==1 and not F.busy)
assert(F.plan(p,{2663},{},{},2,callback));generation=2;request(200,'plan')
assert(delivered==1 and not F.busy,'changed generation discards response')
local failures=0
assert(F.plan(p,{2663},{},{},2,function(body)assert(body==nil);failures=failures+1 end))
timers[#timers]();request(200,'late');assert(failures==1 and not F.busy)
print('Profession planning transport: single flight, stale response and timeout PASS')
AI_MMO.sidecar_post_async=function(path,body,_,cb)
    assert(path=='/living-world/native/profession-plan-current' and body.demand==nil)
    request=cb;return true
end
assert(F.planCurrent(p,{2663},{},2,callback))
assert(not F.plan(p,{2663},{},{},2,callback),'stored and preview requests share flight limit')
request(200,'plan');assert(delivered==2)
local observedSupply
F.snapshot=function(_,recipes,reserves,items)
    assert(#recipes==0 and reserves[2840]==2 and items[1]==2840)
    observedSupply=true;return {observed_ms=1000,reserves={{item_id=2840,count=2}}}
end
local considered=false
AI_MMO.supply_jobs={consider=function(actor,raw,version,reserves)
 assert(actor==p and raw=='plan' and version==2 and reserves[2840]==2);considered=true
end}
local reserves={[2840]=2}
assert(F.planSupplyCurrent(p,{2840},reserves,2,callback));reserves[2840]=0
request(200,'plan');assert(delivered==3 and observedSupply)
assert(considered,'current supply callback selects with immutable observed reserves')
print('Profession current-demand planning: no caller demand and shared flight limit PASS')
