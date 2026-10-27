os.getenv=function(key)if key=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED' then return '1' end end
function CreateLuaEvent()return 1 end
AI_MMO={}
dofile('lua/scripts/13_continuous_quest_execution.lua')
local status,reward,take,space,alive,giver,visible=0,false,true,true,true,true,true
local npc={IsAlive=function()return alive end,HasQuest=function(_,id)return giver and id==45 end}
local player={
    GetCreaturesInRange=function(_,distance)assert(distance==80);return {npc}end,
    GetQuestStatus=function()return status end,GetQuestRewardStatus=function()return reward end,
    CanTakeQuest=function(_,q,msg)assert(q.id==45 and not msg);return take end,
    CanAddQuest=function(_,q,msg)assert(q.id==45 and not msg);return space end,
    IsWithinLoS=function(_,object)assert(object==npc);return visible end,
}
function GetQuest(id)return id==45 and {id=id} or nil end
local function offered()return AI_MMO.continuous_quest_execution.available_quests(player,{45})end
assert(offered()[1]==45,'an eligible nearby quest must be offered, not auto accepted')
status=3;assert(#offered()==0);status=0
reward=true;assert(#offered()==0);reward=false
take=false;assert(#offered()==0);take=true
space=false;assert(#offered()==0);space=true
alive=false;assert(#offered()==0);alive=true
giver=false;assert(#offered()==0);giver=true
visible=false;assert(#offered()==0);visible=true
assert(#AI_MMO.continuous_quest_execution.available_quests(player,{999})==0)
assert(#AI_MMO.continuous_quest_execution.available_quests(player,{'45'})==0)
player.CanAddQuest=function()error('native unavailable')end
assert(#offered()==0,'native observation errors fail closed')
print('Native quest acquisition observations preserve eligibility and never perform acceptance PASS')
