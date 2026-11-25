local requests,timers={},{}
local id='11111111-1111-4111-8111-111111111111'
os.time=function()return 1000 end
os.getenv=function()return '1' end
local realOpen=io.open
io.open=function(path,mode)if path=='/proc/sys/kernel/random/uuid' then return {read=function()return id end,close=function()end}end;return realOpen(path,mode)end
function CreateLuaEvent(fn,ms,repeats)timers[#timers+1]={fn=fn,ms=ms,repeats=repeats}end
local function player(soul)
 return {soul=soul,GetGUIDLow=function()return soul*10 end,GetMapId=function()return 0 end,GetInstanceId=function()return 0 end,
 GetPhaseMask=function()return 1 end,GetX=function()return 0 end,GetY=function()return 0 end,GetZ=function()return 0 end}
end
local a,b=player(7),player(8)
local candidate={a=a,b=b,quest_id=12}
AI_MMO={native_sessions={ready=true,boot_id=id,generation=function()return 1 end,confirmed=function()return true end,enrolled=function(s)return s==7 or s==8 end},
 chat_runtime={MAX_PLAYERS=3200,SCAN_WINDOW=1200,resolve=function(p)return p end},quest_pairing={revalidate=function(c)return c end},
 cached_playerbot_soul=function(p)return p.soul end,
 json_get_string=function(body,key)return body=='valid' and id or nil end,
 sidecar_post_async=function(path,body,_,fn)requests[#requests+1]={path=path,body=body,fn=fn};return true end}
assert(loadfile('lua/scripts/10_quest_opportunities.lua'))()
local O=AI_MMO.quest_opportunities
AI_MMO.native_sessions.confirmed=function(p)return p==a end
assert(not O.propose(candidate) and not O.done and #requests==0,'pending partner must not consume proposal')
AI_MMO.native_sessions.confirmed=function()return true end
assert(O.propose(candidate));assert(#requests==1 and requests[1].body.quest_id==12)
assert(requests[1].body.members[1].decision=='none','proposal must not fabricate consent')
assert(not O.propose(candidate),'one proposal at a time')
requests[1].fn(0,nil)
for _,t in ipairs(timers)do if t.ms==2000 then t.fn();break end end
assert(#requests==2 and requests[1].body==requests[2].body,'retry must keep exact identity and terms')
requests[2].fn(200,'valid');assert(O.commitment_id==id and not O.active)
assert(not O.propose(candidate),'success must not mint another proposal')
O.done=false;O.enabled=false;assert(not O.propose(candidate),'flag gates manual callers too')
print('native quest opportunities: PASS')
-- Selected rendezvous partner must not be starved by earlier cohort entries.
requests={};timers={}
local population={}
for i=1,16 do population[i]=player(i);population[i].GetTeam=function()return 0 end end
function GetPlayersInWorld()return population end
AI_MMO.native_sessions.enrolled=function()return true end
local inspections=0
AI_MMO.quest_pairing.inspect=function(x,y)
 inspections=inspections+1
 if x.soul==15 and y.soul==16 then return {a=x,b=y,quest_id=12,rendezvous=true} end
end
assert(loadfile('lua/scripts/10_quest_opportunities.lua'))()
timers[1].fn()
assert(#requests==1 and requests[1].body.members[2].soul_id==16,'scan reaches selected partner after first twelve')
assert(inspections<=32*50,'rendezvous inspection work stays capped')
-- A small cohort at the end of a thousand-body roster is still discovered
-- on the first tick. Unmapped/unselected bodies must not become candidates.
requests={};timers={};population={};inspections=0
for i=1,1000 do population[i]=player(i);population[i].GetTeam=function()return 0 end end
AI_MMO.native_sessions.enrolled=function(s)return s==999 or s==1000 end
AI_MMO.quest_pairing.inspect=function(x,y)
 inspections=inspections+1;assert(x.soul>=999 and y.soul>=999)
 if x.soul==999 and y.soul==1000 then return {a=x,b=y,quest_id=12,rendezvous=true} end
end
assert(loadfile('lua/scripts/10_quest_opportunities.lua'))()
timers[1].fn()
assert(#requests==1 and requests[1].body.members[2].soul_id==1000)
assert(inspections<=4,'candidate work depends on cohort, not total population')
