local hooks,timers,requests,now={},{},{},1000
local realOpen=io.open
io.open=function(path,mode)
 if path=='/proc/sys/kernel/random/uuid' then return {read=function()return '11111111-1111-4111-8111-111111111111'end,close=function()end} end
 return realOpen(path,mode)
end
os.time=function()return now end
os.getenv=function(key)if key=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED' then return '1' elseif key=='LIVING_WORLD_COHORT' then return '7,8' end end
function RegisterPlayerEvent(id,fn)hooks[id]=fn end
function CreateLuaEvent(fn,ms,repeats)timers[#timers+1]={fn=fn,ms=ms,repeats=repeats}end
local function actor(soul,bot)
 return {soul=soul,bot=bot,IsInWorld=function()return true end,GetGUIDLow=function()return soul*10 end}
end
local a,b,human=actor(7,true),actor(8,true),actor(9,false)
function GetPlayersInWorld()return {a,b,human}end
AI_MMO={chat_runtime={actor_kind=function(p)return p.bot and 'playerbot' or 'human'end},cached_playerbot_soul=function(p)return p.soul end,
sidecar_post_async=function(path,body,_,cb)requests[#requests+1]={path=path,body=body,cb=cb};return true end}
assert(loadfile('lua/scripts/09_native_sessions.lua'))()
local tick=timers[1].fn
tick();assert(#requests==1 and requests[1].path=='/living-world/native/boot')
tick();assert(#requests==1,'one request in flight')
requests[1].cb(200);tick();assert(requests[2].body.soul_id==7)
requests[2].cb(200);tick();assert(requests[3].body.soul_id==8)
requests[3].cb(200);tick();assert(#requests==3,'humans excluded')
hooks[4](4,a);tick();assert(requests[4].body.online==false and requests[4].body.generation==1)
hooks[3](3,a);requests[4].cb(200);tick();assert(requests[5].body.online and requests[5].body.generation==2,'old callback cannot erase relog')
requests[5].cb(200);assert(AI_MMO.native_sessions.generation(a)==2)
local humanInBotBody=actor(7,false);hooks[3](3,humanInBotBody);tick()
assert(requests[6].body.online==false,'human takeover must retire bot authority')
print('native session reporter: PASS')
