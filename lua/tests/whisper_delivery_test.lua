local hooks, requests, players, outcomes = {}, {}, {}, {}
function RegisterPlayerEvent(id,fn) hooks[id]=fn end
function GetPlayerByName(name) return players[name] end
function CreateLuaEvent() end
AI_MMO={client_text=function(s) return s end,cached_playerbot_soul=function() return 7 end,
 is_playerbot_session=function(p) return p.bot end,
 find_playerbot_soul_async=function(_,fn) fn(7) end,
 json_get_string=function(_,key) if key=='say' then return 'yeah, sounds good' end end,
 sidecar_post_async=function(path,body,_,fn)
   if path=='/playerbot/whisper-delivery' then outcomes[#outcomes+1]=body; fn(200,'{}');return true end
   requests[#requests+1]={body=body,fn=fn}; return true
 end}
local function actor(name,guid,bot)
 local p={name=name,guid=guid,bot=bot,valid=true}
 function p:IsInWorld() assert(self.valid,'expired userdata');return true end
 function p:GetName() assert(self.valid);return self.name end
 function p:GetGUIDLow() assert(self.valid);return self.guid end
 function p:GetClass() return 1 end
 function p:GetLevel() return 2 end
 function p:GetMapId() return 0 end
 function p:GetInstanceId() return 0 end
 function p:GetPhaseMask() return 1 end
 function p:GetTeam() return 0 end
 function p:GetZoneId() return 1 end
 function p:SendWhisperToPlayer(text,target) assert(self.valid and target.valid);self.delivered=(self.delivered or 0)+1;return true end
 players[name]=p;return p
end
assert(loadfile('lua/scripts/01_chat_runtime.lua'))()
local logout,login=hooks[4],hooks[3]
assert(loadfile('lua/scripts/playerbot_bridge.lua'))()
local h,b=actor('Human',42,false),actor('Bot',7,true)
local ready='|cffffffff[Hp]|cff00ff00x5, |cffffffff[Food]|cff00ff00x20, |cffffffff[Mp]|cff00ff00x5, |cffffffff[Water]|cff00ff00x20'
assert(hooks[19](19,b,ready,0,0,h)==false,'native ready-check inventory chatter must be suppressed')
assert(#requests==0,'native ready-check chatter must never invoke the model')
assert(hooks[19](19,b,'normal native bot whisper',0,0,h)==nil,'ordinary bot whispers must remain untouched')
assert(#requests==0,'bot-originated whispers must not enter human-to-soul conversation')
hooks[19](19,h,'hey',0,0,b)
h.valid=false;b.valid=false
h,b=actor('Human',42,false),actor('Bot',7,true)
requests[1].fn(200,'{}')
assert(b.delivered==1,'reply must resolve fresh actors')
assert(outcomes[1].outcome=='native_accepted')
requests[1].fn(200,'{}'); assert(b.delivered==1,'duplicate callback cannot redeliver')
hooks[19](19,h,'again',0,0,b)
logout(4,h);login(3,h)
requests[2].fn(200,'{}')
assert(b.delivered==1,'old session reply must be cancelled')
assert(outcomes[2].outcome=='actor_unavailable')
hooks[19](19,h,'timeout',0,0,b)
requests[3].fn(0,nil)
assert(b.delivered==2,'timeout must deliver an honest fallback')
assert(outcomes[3].outcome=='fallback_accepted')
local prior=#requests
for i=1,5 do hooks[19](19,h,'queued '..i,0,0,b) end
assert(#requests==prior+1,'one active request per conversation')
assert(b.delivered==3,'overflow returns bounded fallback')
for i=prior+1,prior+4 do requests[i].fn(200,'{}') end
assert(#requests==prior+4,'queue drains its four admitted requests')
print('whisper delivery tests: PASS')
