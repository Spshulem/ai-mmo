local hooks,players,requests,said={}, {}, {}, {}
local now=1000
os.time=function()return now end
function RegisterPlayerEvent(id,fn)hooks[id]=fn end
function CreateLuaEvent()end
function GetPlayerByName(name)return players[name] end
AI_MMO={client_text=function(s)return s end,is_playerbot_session=function(p)return p.bot==true end,
 find_playerbot_soul_async=function(_,fn)fn(7)end,
 json_get_string=function()return 'hey there' end,
 sidecar_post_async=function(path,body,_,fn)
  if path=='/playerbot/whisper-delivery' then fn(200,'{}');return true end
  requests[#requests+1]={body=body,fn=fn};return true
 end}
local function actor(name,id,bot)
 local p={name=name,id=id,bot=bot,map=0,phase=1,distance=3,moving=false,combat=false,alive=true}
 function p:IsInWorld()return true end
 function p:GetName()return self.name end
 function p:GetGUIDLow()return self.id end
 function p:GetMapId()return self.map end
 function p:GetInstanceId()return 0 end
 function p:GetPhaseMask()return self.phase end
 function p:GetTeam()return 0 end
 function p:GetZoneId()return 1 end
 function p:GetDistance(target)return target.distance end
 function p:GetSelection()return self.target end
 function p:ToPlayer()return self end
 function p:IsAlive()return self.alive end
 function p:IsMoving()return self.moving end
 function p:IsInCombat()return self.combat end
 function p:GetClass()return 1 end
 function p:GetLevel()return 80 end
 function p:Say(text)
  said[#said+1]=text
  assert(hooks[18](18,self,text,1,0)==nil,'generated response must not recurse or be suppressed')
 end
 function p:SendWhisperToPlayer(text)said[#said+1]=text;return true end
 players[name]=p;return p
end
assert(loadfile('lua/scripts/01_chat_runtime.lua'))()
local login=hooks[3]
assert(loadfile('lua/scripts/playerbot_bridge.lua'))()
local h,b,other=actor('Human',42,false),actor('Bot',7,true),actor('Other',8,true)
local function speak(text,kind,language)now=now+9;return hooks[18](18,h,text,kind or 1,language or 0)end
assert(speak('hey')==nil and #requests==0,'no arbitrary nearest-bot chorus')
h.target={ToPlayer=function()return nil end};speak('hey');assert(#requests==0,'creature selections are not soul players')
h.target=b
assert(speak('hey',6)==nil and #requests==0,'ignore yell')
assert(speak('payload',1,0xFFFFFFFF)==nil and #requests==0,'ignore addon payload')
b.distance=26;speak('hey');assert(#requests==0);b.distance=3
b.phase=2;speak('hey');assert(#requests==0);b.phase=1
assert(speak('hey')==nil,'human speech must pass through')
assert(#requests==1 and requests[1].body.channel=='say' and requests[1].body.player_guid==42)
assert(requests[1].body.activity_context==nil,'missing native activity remains explicit')
hooks[18](18,h,'rapid repeat',1,0);assert(#requests==1)
requests[1].fn(200,'{}');requests[1].fn(200,'{}');assert(#said==1,'one response per request')
speak('again');h.target=other;requests[2].fn(200,'{}');assert(#said==1,'changed target cancels response')
h.target=b;speak('again');login(3,h);requests[3].fn(200,'{}');assert(#said==1,'old actor epoch cancelled')
b.moving=true;speak('what are you doing');assert(#requests==3 and said[#said]:find('moving'))
b.combat=true;speak('what are you doing?');assert(said[#said]:find('fight'))
b.combat=false;speak('what are you doing right now?');assert(said[#said]:find("can't confirm"))
b.combat=false;b.moving=false
hooks[19](19,h,'what are you doing?',0,0,b);assert(said[#said]:find("can't confirm"))
hooks[19](19,h,'what did I just ask you, and what is your exact current objective in the game?',0,0,b)
assert(said[#said]:find("can't confirm"),'compound objective questions must stay on native activity')
for _,line in ipairs(said)do assert(not line:find('malt') and not line:find('farming'))end
print('directed say selection, privacy and native status tests: PASS')
