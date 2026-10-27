AI_MMO={};dofile('lua/scripts/25_profession_readiness.lua')
local alive,combat,moving,flight,casting,group=true,false,false,false,false,nil
local p={IsAlive=function()return alive end,IsInCombat=function()return combat end,IsMoving=function()return moving end,
 HasUnitState=function(_,mask)assert(mask==0x100);return flight end,IsCasting=function()return casting end,GetGroup=function()return group end}
assert(AI_MMO.profession_body_ready(p,true))
alive=false;assert(not AI_MMO.profession_body_ready(p,false));alive=true
combat=true;assert(not AI_MMO.profession_body_ready(p,false));combat=false
moving=true;assert(not AI_MMO.profession_body_ready(p,false));moving=false
flight=true;assert(not AI_MMO.profession_body_ready(p,false));flight=false
casting=true;assert(not AI_MMO.profession_body_ready(p,false));casting=false
group={};assert(not AI_MMO.profession_body_ready(p,true));assert(AI_MMO.profession_body_ready(p,false))
p.HasUnitState=nil;assert(not AI_MMO.profession_body_ready(p,false))
assert(not AI_MMO.profession_body_ready(nil,true))
print('PASS profession readiness: exact flight state, movement, combat, casting, group policy and missing methods')
