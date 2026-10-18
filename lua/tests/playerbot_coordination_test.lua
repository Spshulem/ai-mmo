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
 function p:GetMapId()return self.map or opt.map or 529 end
 function p:GetInstanceId()return self.instance or opt.instance or 2 end
 function p:GetMap()return {IsDungeon=function()return opt.dungeon==true end}end
 function p:InBattleground()return opt.battleground~=false end
 function p:GetGroup()return self.group end
 function p:GetX()return self.x end
 function p:GetY()return self.y or 0 end
 function p:GetZ()return self.z or 0 end
 function p:IsInCombat()return false end
 function p:HasAura(spell)return opt.aura==spell end
 function p:GetSelection()return nil end
 function p:GetDistance()return 5 end
 function p:GetQuestStatus()return self.quest end
 function p:Whisper(command)
  commands[#commands+1]={bot=self.id,command=command}
  local x,y,z=command:match('^go ([%d.-]+);([%d.-]+);([%d.-]+)$')
  if x then self.x,self.y,self.z=tonumber(x),tonumber(y),tonumber(z)
  else self.x=self.x+3 end
 end
 function p:ReadSoulCoordinationContext(peer,command)
  if not opt.bound then return nil,nil,false end
  if self.unavailable then return nil,nil,true end
  local target=peer.selected or 0
  return table.concat({self.id,peer.id,self:GetMapId(),self:GetInstanceId(),
   self.generation or 1,peer.generation or 1,target,command},':'),1000,true
 end
 function p:IssueSoulCoordinationCommand(peer,command,id,snapshot,observed,expires)
  local current=self:ReadSoulCoordinationContext(peer,command)
  assert(peer~=self and id and snapshot==current and observed==1000)
  self.bound_calls=(self.bound_calls or 0)+1
  if opt.native_denied or expires~=46000 then return false end
  commands[#commands+1]={bot=self.id,command=command,bound_peer=peer.id,target=peer.selected}
  self.x=self.x+3
  return true
 end
 function p:RegisterEvent(fn,_delay,repeats)for i=1,repeats do fn(0,0,repeats-i,self)end end
 if opt.follow_witness then
  function p:ReadSoulCoordinationFollow(peer,id)
   self.witness_reads=(self.witness_reads or 0)+1
   return {format='native-consented-follow-arrival-v1',decision_id=id,player_guid=peer.id,arrived_at_ms=2500}
  end
 end
 if opt.attack_witness then
  function p:ReadSoulCoordinationAttack(peer,id)
   self.witness_reads=(self.witness_reads or 0)+1
   if opt.no_damage then return nil end
   return {format='native-consented-target-damage-v1',decision_id=id,player_guid=peer.id,damage_at_ms=2500}
  end
 end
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
 chat_runtime={observe_group=function()end,group_context=function()return{}end,capture=function(p)return p end,resolve=function(p)return p end,generation=function()return 3 end},
 is_playerbot_session=function(p)return p.bot end,
 cached_playerbot_soul=function(p)return p.bot and p.id or nil end,
 client_text=function(s)return s end,
 json_get_string=function(body,key)return body[key]end,
 json_get_number=function(body,key)return type(body[key])=='number' and body[key] or nil end,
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
-- Real-model authority protocol fixtures; no provider calls or gameplay claims.
local originalGetenv=os.getenv
os.getenv=function(name)
 if name=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED'then return '1'end
 return originalGetenv(name)
end
local authorityRequests,delayed={},{}
local mode='independent'
local followPosts={}
local attackPosts={}
AI_MMO.sidecar_post_async=function(path,body,_,callback)
 if path=='/playerbot/coordination-event'then receipts[#receipts+1]=body;callback(200,{});return end
 authorityRequests[#authorityRequests+1]={path=path,body=body}
 if path=='/soul/authority/coordination-attack'then
  attackPosts[#attackPosts+1]=body
  callback(mode=='attack_delivery_retry' and #attackPosts==1 and 503 or 200,{})
  return
 end
 if path=='/soul/authority/coordination-follow'then
  followPosts[#followPosts+1]=body
  callback(mode=='follow_delivery_retry' and #followPosts==1 and 503 or 200,{})
  return
 end
 if path=='/soul/authority/decide'then
  if mode=='failure'then callback(503,nil);return end
  if mode=='delay'then delayed[#delayed+1]=callback;return end
  local accept=body.character_guid%2==0
  callback(200,{choice=accept and 'accept' or 'decline',action=accept and 'coordinate' or nil,
   say=accept and 'I can try that node.' or 'I am staying with my current task.'})
 elseif path=='/soul/authority/claim'then
  if mode=='stale'then group.leader=b2 end
  if mode=='target_change'then human.selected=(human.selected or 0)+1 end
  local response={action='coordinate',expires_at_ms=mode~='missing_deadline' and 46000 or nil}
  callback(200,response)
  callback(200,response) -- A duplicate callback must never dispatch twice.
 else callback(200,{})end
end
local function trial(base)
 commands,receipts,lines,authorityRequests,delayed={},{},{},{},{}
 human,b1,b2=make(base+1),make(base+2,{bot=true}),make(base+3,{bot=true})
 group=make_group({human,b1,b2},human)
 hooks[20](20,human,'go LM',44,0,group)
end
trial(100)
assert(#commands==1 and commands[1].bot==102,'each soul must independently accept before native action')
assert(#lines==3 and lines[1].text=='I can try that node.','only model speech, not canned acknowledgement')
local decisions,claims=0,0
for _,request in ipairs(authorityRequests)do
 if request.path=='/soul/authority/decide'then
  decisions=decisions+1
  assert(request.body.message=='go LM' and request.body.options[1].action=='coordinate')
 elseif request.path=='/soul/authority/claim'then claims=claims+1 end
end
assert(decisions==2 and claims==1,'one soul acceptance cannot authorize its peer')
assert(receipts[1].correlation_id==authorityRequests[1].body.decision_id,'native evidence must correlate to the model decision')
mode='failure';trial(200)
assert(#commands==0 and #lines==0,'provider failure cannot fall back to deterministic commands or canned speech')
mode='stale';trial(300)
assert(#commands==0,'leadership changed during claim must revoke the pending proposal')
mode='delay';trial(400)
assert(#commands==0 and #lines==0,'no command or reply may precede model response')
b1.group=nil
delayed[1](200,{choice='accept',action='coordinate',say='I can try.'})
assert(#commands==0,'departed soul cannot act on an old group message')
mode='delay';commands,receipts,lines,authorityRequests,delayed={},{},{},{},{}
human,b1,b2=make(501),make(502,{bot=true,quest=6}),make(503,{bot=true,quest=3})
group=make_group({human,b1,b2},human)
hooks[20](20,human,'help with |Hquest:123:1|h[Test]|h','2'+0,0,group)
assert(#authorityRequests[1].body.options==0 and authorityRequests[1].body.context:find('log status: 6'),
 'rewarded quest must be visible to the model without an executable help proposal')
assert(authorityRequests[2].body.options[1].action=='coordinate' and authorityRequests[2].body.context:find('log status: 3'),
 'incomplete quest can offer bounded following with factual log context')
mode='independent';commands,receipts,lines,authorityRequests={},{},{},{}
lead=make(601,{dungeon=true,instance=7,battleground=false})
tank=make(602,{bot=true,class=1,tree=2,dungeon=true,instance=7,battleground=false})
heal=make(603,{bot=true,class=5,dungeon=true,instance=7,battleground=false})
group=make_group({lead,tank,heal},lead)
hooks[20](20,lead,'tank lead please',2,0,group)
assert(group.leader==tank,'tank consent still permits the existing native leadership transfer')
assert(#lines==3 and lines[1].text=='I can try that node.','opted-in tank response must come from its model fixture, not a canned line')

-- Fixed100 leader-relative dispatch must retain the independently observed
-- native binding and the database claim deadline. Generic self whisper is not
-- a substitute: native Playerbots normally targets its AI master instead.
local function bound_trial(base,message,opt)
 commands,receipts,lines,authorityRequests,delayed={},{},{},{},{}
 human,b1,b2=make(base+1),make(base+2,opt or {bot=true,bound=true}),make(base+3,{bot=true,bound=true})
 human.selected=9001
 function human:GetSelection()return {GetGUIDLow=function()return self.selected end}end
 function b1:Whisper()error('bound dispatch must not use generic Lua whisper')end
 group=make_group({human,b1,b2},human)
 hooks[20](20,human,message,2,0,group)
 return b1
end
mode='independent'
local bound=bound_trial(800,'attack my target')
assert(bound.bound_calls==1 and #commands==1 and commands[1].bound_peer==801 and commands[1].target==9001,
 'one consent must reach the exact observed leader target through native binding exactly once')
assert(authorityRequests[1].body.snapshot:find('do attack my target',1,true),
 'native context must be part of the independently approved and claimed snapshot')
bound=bound_trial(810,'follow me')
assert(bound.bound_calls==1 and #commands==1 and commands[1].bound_peer==811,
 'follow must bind the consenting callout leader, not an unrelated native formation/master')
mode='missing_deadline';bound=bound_trial(820,'attack my target')
assert(not bound.bound_calls and #commands==0,'missing database lease deadline fails closed')
mode='independent';bound=bound_trial(830,'attack my target',{bot=true,bound=true,native_denied=true})
assert(bound.bound_calls==1 and #commands==0 and receipts[1].outcome=='rejected',
 'native permission rejection must not fall back to a self-command or claim issuance')
mode='target_change';bound=bound_trial(840,'attack my target')
assert(not bound.bound_calls and #commands==0,'changed leader target during claim invalidates consent')
mode='failure';bound=bound_trial(850,'attack my target')
assert(not bound.bound_calls and #commands==0,'model failure cannot borrow the native binding')
mode='follow_delivery_retry';followPosts={}
bound=bound_trial(860,'follow me',{bot=true,bound=true,follow_witness=true})
assert(bound.bound_calls==1 and bound.witness_reads==1 and #followPosts==2,
 'transport failure retries only the frozen witness, never the action or the native observation')
assert(followPosts[1]==followPosts[2] and followPosts[1].native_witness.actor_generation==3,
 'same original Lua body generation and native arrival are retained across retry')
mode='independent';followPosts={}
bound=bound_trial(870,'follow me',{bot=true,bound=true,follow_witness=true,native_denied=true})
assert(not bound.witness_reads and #followPosts==0,'failed dispatch cannot be converted into a movement witness')
mode='attack_delivery_retry';attackPosts={}
bound=bound_trial(880,'attack my target',{bot=true,bound=true,attack_witness=true})
assert(bound.bound_calls==1 and bound.witness_reads==1 and #attackPosts==2,
 'native impact transport retries the frozen receipt, never redispatches the attack')
assert(attackPosts[1]==attackPosts[2] and attackPosts[1].native_witness.actor_generation==3,
 'native damage and original generation are immutable during retry')
mode='independent';attackPosts={}
bound=bound_trial(890,'attack my target',{bot=true,bound=true,attack_witness=true,no_damage=true})
assert(bound.bound_calls==1 and #attackPosts==0,'dispatch or target selection without native health loss cannot become evidence')
bound=bound_trial(900,'attack my target',{bot=true,bound=true,attack_witness=true,native_denied=true})
assert(not bound.witness_reads and #attackPosts==0,'rejected command cannot produce attack witness')
mode='independent'
os.getenv=originalGetenv

-- Movement is not destination completion: normal native roaming can occur
-- while a command is queued, rejected or pathing to an unrelated objective.
local function objective_trial(base,change)
 commands,receipts,lines={},{},{}
 local speaker,actor=make(base),make(base+1,{bot=true})
 make_group({speaker,actor},speaker)
 local poll
 function actor:RegisterEvent(fn)poll=fn end
 function actor:Whisper(command)commands[#commands+1]={bot=self.id,command=command} end
 hooks[20](20,speaker,'go LM',44,0,speaker.group)
 assert(#commands==1 and #receipts==1 and receipts[1].outcome=='issued')
 change(actor,speaker)
 for _=1,12 do poll(0,0,0,actor) end
 return receipts
end
local observed=objective_trial(701,function(actor)actor.x=-100 end)
assert(observed[2].outcome=='timeout','unrelated movement cannot complete a named native BG destination')
observed=objective_trial(711,function(actor)actor.x,actor.y,actor.z=857.674,1146.16,11.529 end)
assert(observed[2].outcome=='completed','actual same-scope native destination arrival is observed')
observed=objective_trial(721,function(actor)actor.x,actor.y,actor.z=857.674,1146.16,11.529;actor.instance=3 end)
assert(observed[2].outcome~='completed','arrival in a replacement match cannot settle an old callout')
observed=objective_trial(731,function(actor)actor.x,actor.y,actor.z=857.674,1146.16,11.529;actor.group=nil end)
assert(observed[2].outcome~='completed','departed actor cannot settle the old group callout')
print('playerbot coordination tests: PASS')
