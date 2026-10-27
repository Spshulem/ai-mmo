local hooks,timers,requests,players,now,cancels = {},{},{},{},1000,0
local audited={}
os.time=function() return now end
function RegisterPlayerEvent(id,fn) hooks[id]=fn end
function GetPlayerByName(name) for _,p in ipairs(players) do if p.name==name then return p end end end
function GetPlayersInWorld() return players end
function CreateLuaEvent(fn,ms,repeats) timers[#timers+1]={fn=fn,ms=ms,repeats=repeats} end
AI_MMO={ENABLE_PLAYERBOT_AMBIENT_LFG=true,ENABLE_PLAYERBOT_OVERNIGHT_CHAT=true,
 soul_progress={describe=function()return 'No measurable objective yet.' end},
 community_audit={record=function(e)audited[#audited+1]=e end},
 client_text=function(s) return s end,is_playerbot_session=function(p) return p.bot end,
 cached_playerbot_soul=function(p) return p.bot and p.guid or nil end,
 json_get_string=function(_,key) return key=='say' and 'yeah, heading that way too' or 'delivery-fixture' end,
 sidecar_post_async=function(path,body,_,fn)
   if path=='/playerbot/chat-cancel' then cancels=cancels+1;fn(200);return true end
   if path=='/playerbot/chat-delivery' then return true end
   requests[#requests+1]={body=body,fn=fn};return true
 end}
local function actor(name,guid,bot,member)
 local p={name=name,guid=guid,bot=bot,member=member,valid=true}
 function p:IsInWorld() assert(self.valid);return true end
 function p:GetName() assert(self.valid);return self.name end
 function p:GetGUIDLow() assert(self.valid);return self.guid end
 function p:GetClass() return 1 end
 function p:GetRace() return 1 end
 function p:GetLevel() return 2 end
 function p:GetMapId() return 0 end
 function p:GetInstanceId() return 0 end
 function p:GetPhaseMask() return 1 end
 function p:GetTeam() return 0 end
 function p:GetZoneId() return 1 end
 function p:GetGroup() return nil end
 function p:SharesChatChannel(other,id) return self.member and other.member and id==1 end
 function p:SendChatMessageToChannel() self.sent=(self.sent or 0)+1;return true end
 players[#players+1]=p;return p
end
local human=actor('Human',1,false,true)
local excluded=actor('Excluded',2,true,false)
local a,b=actor('Alpha',3,true,true),actor('Beta',4,true,true)
assert(loadfile('lua/scripts/01_chat_runtime.lua'))()
assert(AI_MMO.chat_runtime.actor_kind({})=='unknown')
assert(AI_MMO.chat_runtime.actor_kind({IsBot=function() return true end})=='playerbot')
assert(AI_MMO.chat_runtime.actor_kind({IsBot=function() return false end})=='human')
assert(AI_MMO.chat_runtime.actor_kind({IsBot=function() error('stale') end})=='unknown')
assert(AI_MMO.chat_runtime.actor_kind({IsBot=function() return nil end})=='unknown')
assert(loadfile('lua/scripts/bot_alive_chat.lua'))()
local ambientTick=timers[1].fn
timers={}
hooks[22](22,human,'anyone around?',0,0,2)
assert(#requests==0,'Trade must not enter General context')
hooks[22](22,human,'anyone around?',0,0,1)
assert(#requests==1)
assert(requests[1].body.character_guid==3,'non-member must not be selected')
assert(requests[1].body.original_msg=='anyone around?')
assert(requests[1].body.activity_context=='No measurable objective yet.','replies carry native activity')
assert(#requests[1].body.context_lines==1)
a.valid=false
local fresh=actor('Alpha',3,true,true);players[3]=fresh;players[#players]=nil
requests[1].fn(200,'{}')
assert(fresh.sent==1,'must emit through fresh actor')
assert(#audited==1 and audited[1].safe==false,'human-derived public reply must be excluded from capture')
assert(#timers==1)
now=now+23;timers[1].fn()
assert(#requests==2 and requests[2].body.character_guid==4)
assert(#requests[2].body.context_lines==2,'second bot sees actual prior reply')
timers={};requests[2].fn(200,'{}')
assert(b.sent==1 and #timers==0,'two replies end chain')
assert(excluded.sent==nil,'non-member never speaks or observes')
now=now+301
hooks[22](22,human,'still around?',0,0,1)
assert(#requests==3)
requests[3].fn(429,'{}')
assert(fresh.sent==1 and b.sent==1,'suppression must not cause native output')
now=now+301
hooks[22](22,human,'trying again',0,0,1)
assert(#requests==4,'failed public generation must release in-flight slot')
requests[4].fn(0,nil)
assert(fresh.sent==1 and b.sent==1,'transport failure must not cause native output')
now=now+301
hooks[22](22,human,'group?',0,0,1)
fresh.member=false
requests[5].fn(200,'{}')
assert(cancels==1,'lost channel membership must release reservation')
fresh.member=true
now=now+301
hooks[22](22,human,'another question',0,0,1)
function fresh:SendChatMessageToChannel() return false end
requests[6].fn(200,'{}')
assert(cancels==2,'native rejection must release reservation')
assert(#timers==0,'failed sends must not start synthetic reply chains')
-- A held global generation must defer a queued human reply, then stop after
-- two retries rather than accumulating timers or emitting an ungrounded line.
now=now+301
hooks[22](22,human,'first queued question',0,0,1)
local before=#requests
hooks[22](22,human,'followup while busy',0,0,1)
assert(#timers==1)
for i=1,3 do
 local t=table.remove(timers,1);assert(t)
 now=now+math.ceil(t.ms/1000);t.fn()
 assert(#requests==before,'busy retries must not call the model')
end
assert(#timers==0,'busy reply retry limit must terminate')
requests[before].fn(0,nil)
-- A two-bot audience can finish A -> B -> A despite ambient cooldown.
now=now+301;requests={};timers={};players={fresh,b}
function fresh:SendChatMessageToChannel() self.sent=(self.sent or 0)+1;return true end
math.random=function() return 1 end
ambientTick();assert(#requests==1 and requests[1].body.character_guid==3)
requests[1].fn(200,'{}')
now=now+23;table.remove(timers,1).fn()
assert(#requests==2 and requests[2].body.character_guid==4)
requests[2].fn(200,'{}')
now=now+23;table.remove(timers,1).fn()
assert(#requests==3 and requests[3].body.character_guid==3,'original speaker gets one return turn')
requests[3].fn(200,'{}')
for i=#audited-2,#audited do assert(audited[i].safe==true and audited[i].text and audited[i].root_id,'bot-only delivered chain is eligible for private audit') end
assert(#timers==0,'return reply must end chain')
ambientTick();assert(#requests==3,'return reply must not weaken ambient cooldown')
print('public chat loop tests: PASS')
-- A lone speaker cannot manufacture a reply. Diagnose the missing peer without
-- leaking names or message bodies, and without adding timers/model calls.
now=now+301;requests={};timers={};players={fresh}
ambientTick();assert(#requests==1)
requests[1].fn(200,'{}')
local realPrint,diagnostic=print,nil
print=function(line) diagnostic=line end
now=now+23;table.remove(timers,1).fn()
print=realPrint
assert(#requests==1 and #timers==0)
assert(diagnostic=='[ai-mmo] public reply skipped reason=no_mapped_peer depth=0 mapped=0 audience=0 shared=0')
print('public reply diagnostic tests: PASS')
now=now+301;requests={};timers={}
local isolated=actor('Isolated',99,true,true)
function isolated:GetZoneId() return 99 end
players={isolated,fresh,b}
ambientTick()
assert(requests[1].body.character_guid==3,'prefer shared audience over first isolated candidate')
