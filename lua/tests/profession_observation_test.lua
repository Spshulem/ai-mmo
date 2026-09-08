AI_MMO={native_sessions={confirmed=function()return true end},chat_runtime={actor_kind=function()return 'playerbot' end}}
local function item(count,bound)
    return {GetEntry=function()return 2840 end,GetCount=function()return count end,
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
assert(not F.snapshot(p,{2663},{}),'missing reserves must not default to spendable')
assert(not F.snapshot(p,{2663,2663},{[2840]=0}),'duplicate recipe input rejected')
p.HasQuestForItem=function()return true end
assert(#F.snapshot(p,{2663},{[2840]=0}).inventory==0,'quest material protected')
p.ReadCraftRecipe=nil;assert(not F.snapshot(p,{2663},{}),'missing native bridge is unavailable')
AI_MMO.native_sessions.confirmed=function()return false end
assert(not F.snapshot(p,{2663},{}),'unregistered actor rejected')
print('Profession native observation: bounded inventory, protected stock, reserves and readiness PASS')
