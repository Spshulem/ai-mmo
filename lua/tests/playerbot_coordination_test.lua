local hooks,commands,receipts,lines={},{},{},{}
function RegisterPlayerEvent(id,fn)hooks[id]=fn end
local function make(id,opt)
 opt=opt or {};local p={id=id,bot=opt.bot==true,x=opt.x or 0,quest=opt.quest,group=nil}
 function p:IsInWorld()return true end
 function p:IsBot()return self.bot end
 function p:GetGUIDLow()return self.id end
 function p:GetGUID()return {GetCounter=function()return self.id end}end
 function p:GetName()return 'P'..self.id end
 function p:GetRace()return 1 end
 function p:GetClass()return opt.class or 1 end
 function p:GetMostPointsTalentTree()return opt.tree or 0 end
 function p:GetLevel()return 80 end
 function p:GetTeam()return 0 end
 function p:GetMapId()return opt.map or 529 end
 function p:GetInstanceId()return opt.instance or 2 end
 function p:GetMap()return {IsDungeon=function()return opt.dungeon==true end}end
 function p:InBattleground()return opt.battleground~=false end
 function p:GetGroup()return self.group end
 function p:GetX()return self.x end
 function p:GetY()return 0 end
 function p:GetZ()return 0 end
 function p:IsInCombat()return false end
 function p:HasAura(spell)return opt.aura==spell end
 function p:GetSelection()return nil end
 function p:GetDistance()return 5 end
 function p:GetQuestStatus()return self.quest end
 function p:Whisper(command)commands[#commands+1]={bot=self.id,command=command};self.x=self.x+3 end
 function p:RegisterEvent(fn,_delay,repeats)for i=1,repeats do fn(0,0,repeats-i,self)end end
 function p:SendChatMessageToPlayer(chatType,_lang,text,recipient)lines[#lines+1]={from=self.id,to=recipient.id,text=text,chat_type=chatType}end
 return p
end
local function make_group(members,leader)
 local g={leader=leader}
 function g:GetMembers()return members end
 function g:GetMembersCount()return #members end
 function g:IsLeader(guid)return guid:GetCounter()==self.leader.id end
 function g:GetLeaderGUID()return self.leader:GetGUID() end
 function g:SetLeader(guid)for _,p in ipairs(members)do if p.id==guid:GetCounter()then self.leader=p;return end end end
 function g:IsRaidGroup()return false end
 function g:IsBGGroup()return false end
 for _,p in ipairs(members)do p.group=g end
 return g
end
AI_MMO={
 chat_runtime={observe_group=function()end,group_context=function()return{}end,capture=function(p)return p end,resolve=function(p)return p end},
 is_playerbot_session=function(p)return p.bot end,
 cached_playerbot_soul=function(p)return p.bot and p.id or nil end,
 client_text=function(s)return s end,
 json_get_string=function(body,key)return body[key]end,
 sidecar_post_async=function(path,body,_,callback)
  if path=='/playerbot/chat'then callback(200,{say='go mines'});return end
  assert(path=='/playerbot/coordination-event');receipts[#receipts+1]=body;callback(200,{})
 end,
}
dofile('lua/scripts/06_playerbot_coordination.lua')
local lm=AI_MMO.playerbot_coordination.classify('go LM','battleground')
assert(lm.kind=='battleground_tactics' and lm.objective=='lumber_mill')
assert(AI_MMO.playerbot_coordination.classify('help with |Hquest:123:1|h[Test]|h','party').quest_id==123)
assert(AI_MMO.playerbot_coordination.classify('nice heal','party')==nil)
assert(AI_MMO.playerbot_coordination.classify('let the tank lead','party').kind=='tank_lead')

local human,b1,b2=make(1),make(2,{bot=true}),make(3,{bot=true})
local group=make_group({human,b1,b2},human)
hooks[20](20,human,'go LM',44,0,group)
assert(#commands==2 and commands[1].command=='go 857.674;1146.16;11.529' and commands[2].command==commands[1].command)
assert(#receipts==4,'each actor must persist issued and one completed receipt')
assert(receipts[1].reader_count==2 and receipts[1].actor_count==2 and receipts[1].speaker_is_playerbot==false)
assert(#lines==3 and lines[1].chat_type==44,'one grounded battleground response is delivered to every group member')

commands,receipts,lines={},{},{}
local nonleader=make(4);group=make_group({human,nonleader,b1,b2},human)
hooks[20](20,nonleader,'follow me',2,0,group)
assert(#commands==0 and #lines==0,'non-leader party commands must not execute')

commands,receipts,lines={},{},{}
b1.quest=6;b2.quest=3;group=make_group({human,b1,b2},human)
hooks[20](20,human,'help with |Hquest:123:1|h[Test]|h',2,0,group)
assert(#commands==1 and commands[1].bot==3 and commands[1].command=='do follow')
assert(receipts[1].intent=='quest_help' and receipts[1].outcome=='rejected' and receipts[1].command==nil)
assert(#lines==3 and lines[1].text=='already finished that quest')

commands,receipts,lines={},{},{}
hooks[20](20,human,'where to folks?',44,0,group)
assert(#commands==0 and #lines==3 and lines[1].text=='go mines','one soul may propose but not unilaterally command')
hooks[20](20,b1,'go mines',44,0,group)
assert(#commands==0,'generated dialogue must not count as a native-command consensus vote')
hooks[20](20,b2,'go mines',44,0,group)
assert(#commands==1 and commands[1].bot==2 and commands[1].command=='go 1144.9;850.049;-110.522',
 'a second independent soul turns the bounded proposal into native action')

commands,receipts,lines={},{},{}
local h2,c1,c2=make(10),make(11,{bot=true}),make(12,{bot=true})
group=make_group({h2,c1,c2},h2)
hooks[20](20,h2,'should we run a dungeon?',51,0,group)
assert(#commands==0 and #lines==3 and lines[1].from==11 and lines[1].text=='go mines' and lines[1].chat_type==2,
 'party-leader questions receive one soul reply through native party chat')
commands,receipts,lines={},{},{}
local h3,r1=make(20),make(21,{bot=true});group=make_group({h3,r1},h3)
hooks[20](20,h3,'what is the plan?',3,0,group)
assert(#lines==2 and lines[1].chat_type==3,'raid questions remain in native raid chat')

commands,receipts,lines={},{},{}
local lead=make(30,{dungeon=true,instance=7,battleground=false})
local tank=make(31,{bot=true,class=1,tree=2,dungeon=true,instance=7,battleground=false})
local heal=make(32,{bot=true,class=5,tree=0,dungeon=true,instance=7,battleground=false})
local dps1=make(33,{bot=true,class=8,dungeon=true,instance=7,battleground=false})
local dps2=make(34,{bot=true,class=4,dungeon=true,instance=7,battleground=false})
group=make_group({lead,tank,heal,dps1,dps2},lead)
hooks[20](20,lead,'tank lead please',2,0,group)
assert(group.leader==tank,'verified tank becomes the native party leader')
assert(#receipts==2 and receipts[1].intent=='tank_lead' and receipts[1].outcome=='issued' and
 receipts[2].outcome=='completed' and receipts[2].target_guid==tank.id,
 'tank-lead handoff persists issued and observed completion')
assert(#lines==5 and lines[1].from==tank.id and lines[1].text=='lead transferred to P31 - /follow P31',
 'one observed party line names the exact follow target')

commands,receipts,lines={},{},{}
local split=make(35,{bot=true,class=8,dungeon=true,instance=8,battleground=false})
group=make_group({lead,tank,heal,dps1,split},lead)
hooks[20](20,lead,'make the tank leader',2,0,group)
assert(group.leader==lead and #receipts==1 and receipts[1].outcome=='rejected',
 'split parties fail closed instead of transferring leadership')
print('playerbot coordination tests: PASS')
