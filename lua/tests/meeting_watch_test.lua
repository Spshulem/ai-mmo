local id='11111111-1111-4111-8111-111111111111';local event='22222222-2222-4222-8222-222222222222'
local original=io.open;io.open=function(path,mode)if path=='/proc/sys/kernel/random/uuid'then return {read=function()return event end,close=function()end}end return original(path,mode)end
local first={GetGUIDLow=function()return 70 end};local second={GetGUIDLow=function()return 80 end}
local expected,timers,samples,posts,outcomes,now,live
os.getenv=function()return '1'end;os.time=function()return now end
local function reset()
 timers={};samples={};posts={};outcomes={};now=10;live=true
 expected={operation_id=id,expires_ms=300000,scope={commitment_id=id,boot_id=id,terms={meeting={spawn_id=30}},
  supplier={soul_id=7,character_guid=70,generation=1},recipient={soul_id=8,character_guid=80,generation=1}}}
 AI_MMO={native_sessions={ready=true,boot_id=id,confirmed=function()return true end,generation=function()return 1 end},
  cached_playerbot_soul=function(p)return p==first and 7 or 8 end,
  chat_runtime={capture=function(p)return p:GetGUIDLow()end,resolve=function(ref)if live then return ref==70 and first or second end end},
  production_decode=function(raw)return raw end,
  rendezvous_results={publishDiscovered=function(a,b,operation,commitment,spawn,cb)
   assert(a==first and b==second and operation==id and commitment==id and spawn==30);samples[#samples+1]=cb;return true end},
  sidecar_post_async=function(path,body,headers,cb)posts[#posts+1]={path,body,cb};return true end}
 CreateLuaEvent=function(fn,delay)timers[#timers+1]={fn,delay};return #timers end
 assert(loadfile('lua/scripts/36_meeting_watch.lua'))()
end
local function start()return AI_MMO.meeting_watch.start(first,second,expected,function(status,e)outcomes[#outcomes+1]={status,e}end)end
local function tick()local t=table.remove(timers,1);assert(t);t[1]()end
reset();assert(start() and not start());tick();samples[1]('observation_recorded',event,'meeting_observed')
assert(outcomes[1][1]=='meeting_observed' and AI_MMO.meeting_watch.handoffConfirmed(id,event));tick()
assert(outcomes[2][1]=='meeting_handed_off' and AI_MMO.meeting_watch.active==0)
reset();assert(start());tick();samples[1]('observation_recorded',event,'both_legs_ended')
assert(posts[1][1]=='/living-world/native/meeting-rendezvous/fail' and posts[1][2].expected_version==3)
posts[1][3](200,{state='failed',version=4,duplicate=false});assert(outcomes[1][1]=='meeting_failed_reconciled')
reset();assert(start());live=false;tick();assert(outcomes[1][1]=='actor_changed')
reset();CreateLuaEvent=function()return nil end;assert(not start() and AI_MMO.meeting_watch.active==0)
reset();AI_MMO.meeting_watch.active=20;assert(not start())
reset();AI_MMO.meeting_watch.count=1000;assert(not start())
print('PASS discovered meeting watch: per-operation observation, handoff boundary, terminal reconciliation and bounded no-retry behavior')
