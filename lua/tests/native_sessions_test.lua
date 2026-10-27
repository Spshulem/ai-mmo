local hooks,serverHooks,timers,requests,now={},{},{},{},1000
local duelBootBindings=0
function BindSoulDuelBoot(boot)
 assert(boot=='11111111-1111-4111-8111-111111111111')
 duelBootBindings=duelBootBindings+1;return true
end
local realOpen=io.open
io.open=function(path,mode)
 if path=='/proc/sys/kernel/random/uuid' then return {read=function()return '11111111-1111-4111-8111-111111111111'end,close=function()end} end
 return realOpen(path,mode)
end
os.time=function()return now end
os.getenv=function(key)if key=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED' then return '1' elseif key=='LIVING_WORLD_COHORT' then return '7,8' end end
function RegisterPlayerEvent(id,fn)hooks[id]=fn end
function RegisterServerEvent(id,fn)serverHooks[id]=fn end
function CreateLuaEvent(fn,ms,repeats)timers[#timers+1]={fn=fn,ms=ms,repeats=repeats};return #timers end
local function actor(soul,bot)
 return {soul=soul,bot=bot,IsInWorld=function()return true end,GetGUIDLow=function()return soul*10 end}
end
local a,b,human=actor(7,true),actor(8,true),actor(9,false)
function GetPlayersInWorld()return {a,b,human}end
AI_MMO={chat_runtime={MAX_PLAYERS=4096,SCAN_WINDOW=40,actor_kind=function(p)return p.bot and 'playerbot' or 'human'end},cached_playerbot_soul=function(p)return type(p)=='number' and p/10 or p.soul end,
sidecar_post_async=function(path,body,_,cb)requests[#requests+1]={path=path,body=body,cb=cb};return true end}
assert(loadfile('lua/scripts/09_native_sessions.lua'))()
assert(duelBootBindings==1,'native boot invalidates predecessor duel authority immediately')
assert(type(AI_MMO.native_sessions.tick)=='function','bounded tick is available to the meeting coordinator')
assert(type(serverHooks[13])=='function','full-load controller uses ALE world-update hook')
local schedulerTicks=0;AI_MMO.meeting_scheduler={tick=function()schedulerTicks=schedulerTicks+1 end}
local tick=timers[1].fn
tick();assert(#requests==1 and requests[1].path=='/living-world/native/boot' and schedulerTicks==1)
tick();assert(#requests==1,'one request in flight')
requests[1].cb(200);tick();assert(requests[2].body.soul_id==7)
assert(not AI_MMO.native_sessions.confirmed(a),'queued registration is not an acknowledgement')
requests[2].cb(200);tick();assert(requests[3].body.soul_id==8)
assert(AI_MMO.native_sessions.confirmed(a) and not AI_MMO.native_sessions.confirmed(b))
requests[3].cb(200);tick();assert(#requests==3,'humans excluded')
assert(AI_MMO.native_sessions.confirmed(b))
now=1031;assert(not AI_MMO.native_sessions.confirmed(b),'expired acknowledgement cannot authorize a proposal');now=1000
hooks[4](4,a);tick();assert(requests[4].body.online==false and requests[4].body.generation==1)
assert(not AI_MMO.native_sessions.confirmed(a),'logout invalidates prior acknowledgement immediately')
hooks[3](3,a);requests[4].cb(200);tick();assert(requests[5].body.online and requests[5].body.generation==2,'old callback cannot erase relog')
assert(not AI_MMO.native_sessions.confirmed(a),'old generation acknowledgement cannot admit relogged actor')
requests[5].cb(200);assert(AI_MMO.native_sessions.generation(a)==2)
assert(AI_MMO.native_sessions.confirmed(a))
local humanInBotBody=actor(7,false);hooks[3](3,humanInBotBody);tick()
assert(requests[6].body.online==false,'human takeover must retire bot authority')
print('native session reporter: PASS')

-- Registration must warm its own cold mapping cache after a Lua restart.
local mapped,lookups={},{}
AI_MMO.cached_playerbot_soul=function(p)return mapped[type(p)=='number' and p or p:GetGUIDLow()] end
AI_MMO.find_playerbot_soul_async=function(guid,callback)
 assert(type(guid)=='number','never retain player userdata in lookup transport')
 lookups[#lookups+1]={guid=guid,callback=callback};return true
end
timers={};requests={};now=2000
assert(loadfile('lua/scripts/09_native_sessions.lua'))()
tick=timers[1].fn;tick();requests[1].cb(200);tick()
assert(#lookups==2 and #requests==1,'cold native registration initiates bounded lookups')
tick();assert(#lookups==2,'at most two mapping lookups in flight')
for _,lookup in ipairs(lookups) do mapped[lookup.guid]=lookup.guid/10;lookup.callback();lookup.callback() end
now=2011;tick()
assert(#requests==2 and requests[2].body.soul_id==7,'fresh cached body is registered on next scan')
requests[2].cb(200);tick();assert(requests[3].body.soul_id==8)
assert(#lookups==2,'human bodies never enter cache-warming requests')
print('native session cold-cache recovery: PASS')
-- A small native cohort should not wait behind unrelated population lookups.
mapped={};lookups={};timers={};requests={};now=3000
local crowd={};for i=100,199 do crowd[#crowd+1]=actor(i,true) end
crowd[#crowd+1]=a;crowd[#crowd+1]=b;crowd[#crowd+1]=human
GetPlayersInWorld=function()return crowd end
AI_MMO.sidecar_request_async=function(_,path,_,_,cb)
 assert(path:find('/native/cohort?',1,true));cb(200,'{"boot_id":"11111111-1111-4111-8111-111111111111","members":[{"soul_id":7,"character_guid":70},{"soul_id":8,"character_guid":80}]}');return true
end
assert(loadfile('lua/scripts/09_native_sessions.lua'))();tick=timers[1].fn
tick();requests[1].cb(200);tick()
assert(#lookups==2 and lookups[1].guid==70 and lookups[2].guid==80,'cohort hints prioritize enrolled bodies')
assert(#requests==1,'hints alone never register bodies')
print('native cohort lookup prioritization: PASS')
local status=AI_MMO.native_sessions.status()
assert(status.ready and status.targets==2 and status.verified_targets==0 and status.sends==1 and status.accepted==1 and status.failed==0)
status.ready=false;assert(AI_MMO.native_sessions.status().ready,'diagnostic copies cannot change authority')
local originalPlayers=GetPlayersInWorld
GetPlayersInWorld=function()error('fixture callback failure')end
now=3011;tick();assert(AI_MMO.native_sessions.status().tick_errors==1)
GetPlayersInWorld=originalPlayers
local printed;local originalPrint=print;print=function(value)printed=value end
for _,timer in ipairs(timers)do if timer.ms==60000 then timer.fn()end end
print=originalPrint
assert(printed:find('tick_errors=1',1,true) and not printed:find('11111111',1,true))
print('native session diagnostics: copied counters, callback errors and identity-free logs PASS')
mapped[70]=7;mapped[80]=8
for _,lookup in ipairs(lookups)do lookup.callback(lookup.guid/10)end
now=3022;tick()
local last=requests[#requests]
last.cb(0,nil,{error='local_backpressure'});last.cb(0,nil,{error='local_backpressure'})
assert(AI_MMO.native_sessions.status().backpressure==1,'duplicate failure is counted once')
now=3025;tick();requests[#requests].cb(0,nil,{error='timeout'})
assert(AI_MMO.native_sessions.status().timeouts==1)
now=3030;tick();requests[#requests].cb(0,nil,{error='private error must not be logged'})
assert(AI_MMO.native_sessions.status().transport_errors==1)
print('native session failure classification: bounded counters PASS')

-- If the transport queues but its timeout cannot be registered, the shared
-- lane must fail closed immediately rather than freezing all future refreshes.
timers={};requests={};now=4000
local createEvent=CreateLuaEvent
CreateLuaEvent=function(fn,ms,repeats)
 if ms==10000 and repeats==1 then return nil end
 return createEvent(fn,ms,repeats)
end
AI_MMO.sidecar_request_async=nil;GetPlayersInWorld=function()return {a,b}end
assert(loadfile('lua/scripts/09_native_sessions.lua'))();tick=timers[1].fn
tick();assert(#requests==1 and AI_MMO.native_sessions.status().timeouts==1)
now=4002;tick();assert(#requests==2,'missing watchdog must release the native session lane for retry')
CreateLuaEvent=createEvent
print('native session watchdog registration failure: fail-closed retry PASS')

-- A watchdog can be accepted but starved by the host event queue. The already
-- running controller must expire that exact request and ignore its late reply.
timers={};requests={};now=4500;CreateLuaEvent=createEvent
assert(loadfile('lua/scripts/09_native_sessions.lua'))();tick=timers[1].fn
tick();assert(#requests==1);local late=requests[1].cb
now=4515;tick();assert(AI_MMO.native_sessions.status().timeouts==1)
now=4517;tick();assert(#requests==2,'controller watchdog releases a callback-starved lane')
late(200);assert(AI_MMO.native_sessions.status().accepted==0,'late callback cannot alter the replacement lane')
print('native session controller watchdog: callback starvation recovery PASS')

-- Startup backpressure must not permanently disable the prioritized cohort
-- lookup. Recovery remains bounded and hints never register absent bodies.
timers={};requests={};lookups={};now=5000
GetPlayersInWorld=function()return {}end
local attempts=0
AI_MMO.sidecar_request_async=function(_,_,_,_,cb)
 attempts=attempts+1
 if attempts<=3 then cb(0,nil);cb(0,nil);return false end
 cb(200,'{"boot_id":"11111111-1111-4111-8111-111111111111","members":[{"soul_id":7,"character_guid":70},{"soul_id":8,"character_guid":80}]}')
 return true
end
assert(loadfile('lua/scripts/09_native_sessions.lua'))();tick=timers[1].fn
tick();requests[1].cb(200);tick();assert(attempts==1)
now=5010;tick();assert(attempts==2)
now=5020;tick();assert(attempts==3)
for second=5021,5079 do now=second;tick()end
assert(attempts==3,'failed batch observes its full cooldown')
now=5080;tick();assert(attempts==4 and AI_MMO.native_sessions.status().targets==2)
assert(#lookups==2,'target mappings hydrate before their bodies finish logging in')
assert(#requests==1 and AI_MMO.native_sessions.status().fresh_acknowledged==0,'lookup hint is not native presence')
print('native cohort retry recovery: bounded cooldown, duplicate callbacks and no invented presence PASS')

-- Two cold targets must hydrate fairly and remain concurrently fresh among
-- 1,000 unrelated bodies, even when one resolver attempt fails transiently.
timers={};requests={};now=6000;mapped={};lookups={}
local noisy={}
for i=1000,1999 do noisy[#noisy+1]=actor(i,true) end
noisy[#noisy+1]=a;noisy[#noisy+1]=b
GetPlayersInWorld=function()return noisy end
AI_MMO.sidecar_request_async=function(_,path,_,_,cb)
 assert(path:find('/native/cohort?',1,true))
 cb(200,'{"boot_id":"11111111-1111-4111-8111-111111111111","members":[{"soul_id":7,"character_guid":70},{"soul_id":8,"character_guid":80}]}')
 return true
end
AI_MMO.sidecar_post_async=function(path,body,_,cb)
 requests[#requests+1]={path=path,body=body,cb=cb};return true
end
AI_MMO.find_playerbot_soul_async=function(guid,callback)
 lookups[#lookups+1]={guid=guid,callback=callback};return true
end
assert(loadfile('lua/scripts/09_native_sessions.lua'))();tick=timers[1].fn
tick();requests[1].cb(200);tick()
assert(#lookups==2 and lookups[1].guid~=lookups[2].guid,'both cold targets hydrate independently')
local byGuid={};for _,lookup in ipairs(lookups)do byGuid[lookup.guid]=lookup end
mapped[70]=7;byGuid[70].callback(7);byGuid[70].callback(7)
byGuid[80].callback(nil,'lookup_failed')
tick();assert(requests[#requests].body.soul_id==7,'successful target registers while peer backs off')
requests[#requests].cb(200)
now=6002;tick();assert(#lookups==3 and lookups[3].guid==80,'failed target gets its own bounded retry')
mapped[80]=8;lookups[3].callback(8)
tick();requests[#requests].cb(200);tick();requests[#requests].cb(200)
status=AI_MMO.native_sessions.status()
assert(status.verified_targets==2 and status.fresh_acknowledged==2,
 'both target sessions must be identity-verified and concurrently fresh')
print('native targeted hydration: 1000 noisy bodies, fair retry and concurrent freshness PASS')

-- A manifest hint never overrides a contradictory authoritative resolver.
timers={};requests={};now=7000;mapped={};lookups={}
GetPlayersInWorld=function()return {a,b}end
assert(loadfile('lua/scripts/09_native_sessions.lua'))();tick=timers[1].fn
tick();requests[1].cb(200);tick()
for _,lookup in ipairs(lookups)do
 mapped[lookup.guid]=999;lookup.callback(999)
end
now=7005;tick()
status=AI_MMO.native_sessions.status()
assert(status.verified_targets==0 and status.fresh_acknowledged==0 and #requests==1,
 'manifest identity mismatch must fail closed without native registration')
print('native targeted hydration: resolver identity mismatch fails closed PASS')

-- Missing/failed native boot fencing cannot register a supposedly current boot.
for _,binding in ipairs({function()return false end,function()error('binding unavailable')end})do
 BindSoulDuelBoot=binding;timers={};requests={}
 assert(loadfile('lua/scripts/09_native_sessions.lua'))()
 assert(not AI_MMO.native_sessions.enabled and not AI_MMO.native_sessions.ready and #timers==0 and #requests==0)
end
print('native duel boot binding precedes registration and fails closed PASS')
