local requests,sent,dispatches,timers={}, {}, {}, {}
local phase='accept'
local rejectDispatch,throwDispatch,delayClaim=false,false,false
local continuousEnabled=false
local originalGetenv=os.getenv
os.getenv=function(name)
 if name=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED' then return continuousEnabled and '1' or '0' end
 if name=='AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS' then return '2' end
 return originalGetenv(name)
end
function RegisterPlayerEvent()end
function CreateLuaEvent(fn)timers[#timers+1]=fn end
local function actor(id)
 local a={id=id,combat=false}
 function a:GetGUIDLow()return self.id end
 function a:GetGroup()return nil end
 function a:ReadSoulChatAuthority()return 'chat_only=1' end
 function a:GetSelection()return nil end
 function a:IsAlive()return true end
 function a:IsInCombat()return self.combat end
 function a:SendBroadcastMessage(s)sent[#sent+1]=s end
 return a
end
local p,b=actor(1),actor(2)
AI_MMO={chat_runtime={scope=function()return '0:1:1:1:1'end,near=function()return true end,
 capture=function(a)return {guid=a.id,actor=a}end,resolve=function(ref)return ref.actor end,attend=function()end,context=function()return{}end},
 playerbot_group={snapshot=function()return {grouped=false,bot_in_other_group=false}end,
 plan=function(i)return {chat_command='invite',fanout_limit=1,follow_after_group=false,acknowledgement='invite',intent=i}end,
 dispatch=function(_,_,plan)
  dispatches[#dispatches+1]=plan
  if throwDispatch then error('fixture transport failure') end
  return {status=rejectDispatch and 'rejected' or 'dispatched'}
 end},
 json_get_string=function(raw,key)return raw[key]end,
 sidecar_post_async=function(path,body,_,cb)
  requests[#requests+1]={path=path,body=body,cb=cb}
  assert(body.player_guid==1,'missing or wrong player identity')
  if path:find('/decide') then
   if phase=='delayed' then return end
   if phase=='error' then cb(503,nil);return end
   cb(200,{choice=phase,action=phase=='accept' and 'invite' or nil,say=phase=='accept' and 'sure' or 'no'})
  elseif path:find('/claim') then
   if delayClaim then return end
   if phase=='claim_error' then cb(409,nil) else cb(200,{action='invite'})end
  else cb(200,{})end
 end}
dofile('lua/scripts/02_soul_authority.lua')
assert(AI_MMO.soul_authority.enabled(b),'configured canary lost chat authority')
assert(not AI_MMO.soul_authority.enabled(actor(3)),'default install enabled every mapped soul')
continuousEnabled=true
assert(AI_MMO.soul_authority.enabled(actor(3)),'explicit continuous-soul opt-in did not enable mapped chat authority')
continuousEnabled=false
local function send(_,_,s)
 if s=='sure' then assert(#dispatches>0,'acceptance spoken before native dispatch') end
 sent[#sent+1]=s;return true
end
for _,choice in ipairs({'decline','clarify','continue','error'})do
 phase=choice;AI_MMO.soul_authority.handle(p,b,'invite?','whisper',choice,send)
 assert(#dispatches==0,'refusal or model error dispatched')
end
phase='accept';AI_MMO.soul_authority.handle(p,b,'invite?','whisper','accept',send)
assert(#dispatches==1)
assert(requests[#requests].path=='/soul/authority/receipt')
phase='delayed';AI_MMO.soul_authority.handle(p,b,'invite?','whisper','stale',send)
local old=requests[#requests];p.combat=true
old.cb(200,{choice='accept',action='invite',say='sure'})
assert(#dispatches==1,'stale combat state dispatched')
p.combat=false
AI_MMO.soul_authority.handle(p,b,'invite?','whisper','dup',send)
old=requests[#requests]
AI_MMO.soul_authority.handle(p,b,'invite?','whisper','busy',send)
assert(requests[#requests]==old,'overlapping soul inference admitted')
old.cb(200,{choice='decline',say='no'})
old.cb(200,{choice='accept',action='invite',say='sure'})
assert(#dispatches==1,'duplicate callback dispatched')
for _,throws in ipairs({false,true}) do
 phase='accept';rejectDispatch=true;throwDispatch=throws
 local first=#sent
 AI_MMO.soul_authority.handle(p,b,'invite?','whisper','rejected',send)
 for i=first+1,#sent do assert(sent[i]~='sure','rejected or uncertain dispatch spoke acceptance') end
 assert(sent[#sent]:find('not confirmed'),'missing rejection transport notice')
end
rejectDispatch=false;throwDispatch=false
phase='delayed';AI_MMO.soul_authority.handle(p,b,'invite?','whisper','timeout',send)
old=requests[#requests];local before=#dispatches
timers[#timers]()
assert(sent[#sent]:find('timed out'),'timeout was silently dropped')
old.cb(200,{choice='accept',action='invite',say='sure'})
assert(#dispatches==before,'late callback dispatched after timeout')
phase='delayed';delayClaim=true
AI_MMO.soul_authority.handle(p,b,'invite?','whisper','duplicate-decide',send)
old=requests[#requests];old.cb(200,{choice='accept',action='invite',say='sure'})
local claimed=requests[#requests];local count=#requests
old.cb(200,{choice='accept',action='invite',say='sure'})
assert(#requests==count,'duplicate model callback issued another claim')
claimed.cb(409,nil)
assert(sent[#sent]:find('could not be claimed'),'claim failure was silently dropped')
assert(#dispatches==before)
delayClaim=false
print('PASS soul authority: accept, refusal, failure, stale state, overlap and duplicate callback')

-- Native speech metadata follows the original callback; transport retries must
-- never invoke that callback (or native gameplay) for a second time.
local nativeSnapshot,nativeSends='boot:whisper:2:7:1:8',0
Chat=AI_MMO.chat_runtime
Chat.generation=function()return 3 end
function b:ReadSoulDirectedChatContext(_,channel)
 return {snapshot=nativeSnapshot,channel=channel,observed_at_ms=10000,native_generation=7}
end
local priorPost=AI_MMO.sidecar_post_async
local deliveryRows,deliveryAttempts={},0
timers={}
function CreateLuaEvent(fn,delay)timers[#timers+1]={fn=fn,delay=delay};return #timers end
AI_MMO.sidecar_post_async=function(path,body,unused,cb)
 if path=='/soul/authority/delivery' then
  deliveryAttempts=deliveryAttempts+1;deliveryRows[#deliveryRows+1]=body
  cb(deliveryAttempts==1 and 503 or 200,{})
  return true
 end
 return priorPost(path,body,unused,cb)
end
local function witnessed(_,_,_,context,id)
 nativeSends=nativeSends+1
 assert(context.snapshot==nativeSnapshot and context.actor_generation==3)
 return true,{decision_id=id,boot_id='boot',character_guid=2,recipient_guid=1,snapshot=nativeSnapshot}
end
phase='decline'
AI_MMO.soul_authority.handle(p,b,'hello','whisper','speech-retry',witnessed)
assert(nativeSends==1 and deliveryAttempts==1 and deliveryRows[1].native_witness.actor_generation==3)
local retry
for _,timer in ipairs(timers)do if timer.delay==2000 then retry=timer.fn;break end end
assert(retry);retry()
assert(nativeSends==1 and deliveryAttempts==2 and deliveryRows[1]==deliveryRows[2],'speech replayed or evidence changed')
assert(deliveryRows[1].native_witness.decision_id=='speech-retry')
phase='delayed'
AI_MMO.soul_authority.handle(p,b,'hello','whisper','speech-stale',witnessed)
old=requests[#requests]
assert(old.body.chat_observation.snapshot==nativeSnapshot)
assert(old.body.snapshot:sub(-#nativeSnapshot)==nativeSnapshot)
nativeSnapshot='new-boot:whisper:2:9:1:8'
old.cb(200,{choice='decline',say='no'})
assert(nativeSends==1,'changed native body or boot spoke a stale response')
print('PASS native speech: exact callback attribution, immutable retry without resend and stale-native rejection')
