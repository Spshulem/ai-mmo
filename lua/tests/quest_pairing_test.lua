local now=1000
os.time=function()return now end
AI_MMO={chat_runtime={}}
local C=AI_MMO.chat_runtime
function C.actor_kind(p)return p and p.kind or 'unknown' end
function AI_MMO.cached_playerbot_soul(p)return p.mapped and p.id end
function C.near(a,b,range)return a.scope==b.scope and a.distance<=range and b.distance<=range end
function C.capture(p)return {id=p.id,epoch=p.epoch} end
local players={}
function C.resolve(r)local p=players[r.id];return p and p.epoch==r.epoch and p or nil end
local function actor(id)
 local p={id=id,kind='playerbot',mapped=true,alive=true,scope=1,distance=10,level=4,quests={[0]=10},status=3,epoch=1,reads=0}
 function p:GetGUIDLow()return self.id end
 function p:IsInWorld()return true end
 function p:IsAlive()return self.alive end
 function p:IsInCombat()return self.combat end
 function p:GetGroup()return self.group end
 function p:GetGroupInvite()return self.invite end
 function p:IsUsingLfg()return self.lfg end
 function p:InBattleground()return self.pvp end
 function p:InBattlegroundQueue()return self.pvp_queue end
 function p:GetMap()return {IsDungeon=function()return self.dungeon end} end
 function p:GetLevel()return self.level end
 function p:GetQuestSlotQuestId(slot)assert(slot>=0 and slot<25);self.reads=self.reads+1;return self.quests[slot] or 0 end
 function p:GetQuestStatus()return self.status end
 function p:GetQuestRewardStatus()return self.rewarded end
 players[id]=p;return p
end
assert(loadfile('lua/scripts/02_quest_pairing.lua'))()
local P=AI_MMO.quest_pairing
local a,b=actor(1),actor(2)
local c=P.inspect(a,b);assert(c and c.quest_id==10 and a.reads+b.reads<=50)
assert(P.revalidate(c))
local originalEnv=os.getenv
for _,pair in ipairs({'1,2','2,1','1,3','1,1','01,2','1,2,3','1,4294967296','invalid'}) do
 os.getenv=function(key)if key=='AI_MMO_QUEST_ACTIVITY_GUIDS' then return pair end;return originalEnv(key)end
 assert((P.inspect(a,b)~=nil)==(pair=='1,2' or pair=='2,1'),'selected activity pair '..pair)
end
os.getenv=originalEnv
for _,leader in ipairs({'1','2','invalid','01'}) do
 os.getenv=function(key)if key=='AI_MMO_BOT_PARTY_LEADER_GUID' then return leader end;return originalEnv(key)end
 assert((P.inspect(a,b)~=nil)==(leader=='1'),'only configured native leader may initiate')
 assert((P.inspect(b,a)~=nil)==(leader=='2'),'reverse invitation must match native leader')
end
os.getenv=originalEnv
for _,entry in ipairs({{'kind','human'},{'mapped',false},{'alive',false},{'combat',true},{'group',true},{'invite',true},{'lfg',true},{'dungeon',true},{'distance',61},{'scope',2},{'level',8},{'status',1},{'rewarded',true}}) do
 local key,value=entry[1],entry[2];local old=b[key];b[key]=value
 assert(not P.inspect(a,b),'must reject '..key);b[key]=old
end
b.quests={[24]=11};a.reads=0;b.reads=0
assert(not P.inspect(a,b) and a.reads+b.reads==50)
b.quests={[24]=10};assert(P.inspect(a,b))
b.pvp=true;assert(not P.inspect(a,b));b.pvp=false
b.pvp_queue=true;assert(not P.inspect(a,b));b.pvp_queue=false
local getenv=os.getenv
os.getenv=function(key)if key=='LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED' then return '1' end;return getenv(key)end
a.quests={[0]=10,[1]=12};b.quests={[0]=10,[1]=12}
assert(not P.inspect(a,b),'missing focus catalog fails closed')
AI_MMO.quest_focus_catalog={supported=function(id)return id==12 end}
assert(P.inspect(a,b).quest_id==12,'skip unsupported common quest and select later eligible quest')
os.getenv=getenv;a.quests={[0]=10};b.quests={[24]=10}
assert(not P.inspect(a,a))
b.epoch=2;assert(not P.revalidate(c));b.epoch=1
now=1016;assert(not P.revalidate(c))
b.GetQuestStatus=function()error('stale handle')end;assert(not P.inspect(a,b))
now=1000;b.GetQuestStatus=function()return 3 end
os.getenv=function(key)
 if key=='AC_AI_PLAYERBOT_SUMMON_WHEN_GROUP' then return '0' end
 if key=='LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED' or key=='LIVING_WORLD_QUEST_RENDEZVOUS_ENABLED' then return '1' end
 return getenv(key)
end
for _,p in ipairs({a,b}) do
 p.team=0;p.map=571;p.instance=0;p.phase=1
 function p:GetTeam()return self.team end
 function p:GetMapId()return self.map end
 function p:GetInstanceId()return self.instance end
 function p:GetPhaseMask()return self.phase end
end
AI_MMO.quest_focus_catalog={supported=function()return true end,onMap=function()return true end}
b.distance=5000
assert(not P.inspect(a,b),'ordinary pairing still requires nearby actors')
local remote=P.inspect(a,b,{rendezvous=true});assert(remote and remote.rendezvous)
assert(P.revalidate(remote),'revalidation preserves rendezvous contract')
local safeEnv=os.getenv
for _,unsafe in ipairs({'1',''}) do
 os.getenv=function(key)if key=='AC_AI_PLAYERBOT_SUMMON_WHEN_GROUP' then return unsafe end;return safeEnv(key)end
 assert(not P.inspect(a,b,{rendezvous=true}),'unknown or enabled summoning must deny rendezvous')
end
os.getenv=safeEnv
for _,field in ipairs({'team','map','instance','phase'}) do
 local old=b[field];b[field]=old+1;assert(not P.inspect(a,b,{rendezvous=true}));b[field]=old
end
AI_MMO.quest_focus_catalog.onMap=function()return false end
assert(not P.inspect(a,b,{rendezvous=true}),'cannot rendezvous at objective on another map')
print('quest pairing eligibility tests: PASS')
