AI_MMO={native_sessions={confirmed=function()return true end}}
local realOpen=io.open
io.open=function(path,mode)
    if path=='/proc/sys/kernel/random/uuid' then return {read=function()return '11111111-1111-4111-8111-111111111111' end,close=function()end} end
    return realOpen(path,mode)
end
os.time=function()return 1000 end
local owned=2
local p={CanUseItem=function(_,id)return id==118 end,GetItemCount=function(_,id,bank)assert(bank and id==118);return owned end}
assert(loadfile('lua/scripts/17_profession_observation.lua'))()
local F=AI_MMO.profession_observation
local targets={{item_id=118,desired_count=5},{item_id=999,desired_count=2}}
local demand=F.replenishment(p,targets)
assert(#demand==1 and demand[1].item_id==118 and demand[1].remaining==3 and demand[1].expires_ms==1030000)
assert(demand[1].inventory_already_credited==true,'planner must not subtract owned stock twice')
owned=5;assert(#F.replenishment(p,targets)==0)
owned=8;assert(#F.replenishment(p,targets)==0,'surplus is not demand')
assert(not F.replenishment(p,{{item_id=118,desired_count=21}}))
assert(not F.replenishment(p,{{item_id=118,desired_count=2},{item_id=118,desired_count=3}}))
owned=2;local planned=0
F.plan=function(_,_,_,needs,version)assert(needs[1].remaining==3 and version==4);planned=planned+1;return true end
assert(F.planReplenishment(p,{1},{},targets,4,function()end) and planned==1)
owned=5;assert(not F.planReplenishment(p,{1},{},targets,4,function()end) and planned==1)
AI_MMO.native_sessions.confirmed=function()return false end
assert(not F.replenishment(p,targets))
print('Profession replenishment: usability, owned/banked stock, bounded targets and funded-planner connection PASS')
