local now,gen=100,1
os.time=function()return now end
os.getenv=function()return nil end
local timers,request,plans,clears={},nil,0,0
local selected=true
local planResponse={soul_id=7,boot_id='boot',generation=1,preference_version=2,
 demand_source='native_store',command_authorized=false,completion_certified=false,supply_candidates={}}
function CreateLuaEvent(fn)timers[#timers+1]=fn;return #timers end
function GetPlayersInWorld()return {}end
local p={}
AI_MMO={native_sessions={ready=true,boot_id='boot',confirmed=function()return true end,
 generation=function()return gen end,enrolled=function(id)return id==7 end},
 chat_runtime={capture=function(a)return a end,resolve=function(a)return a end,actor_kind=function()return 'playerbot'end},
 cached_playerbot_soul=function()return 7 end,
 production_decode=function(raw)return raw end,
 supply_jobs={clear=function()clears=clears+1 end,current=function()return selected and {} or nil end},
 profession_observation={planSupplyCurrent=function(actor,ids,reserves,version,cb)
  assert(actor==p and ids[1]==100 and reserves[100]==3 and version==2);plans=plans+1;cb(planResponse);return true end},
 sidecar_request_async=function(method,path,_,__,cb)assert(method=='GET');request=cb;return true end}
dofile('lua/scripts/37_supply_scheduler.lua')
local S=AI_MMO.supply_scheduler
assert(not S.begin(p))
assert(not S.configure({{item_id=100}}))
assert(not S.configure({{item_id=100,reserve=0},{item_id=100,reserve=0}}))
assert(S.configure({{item_id=100,reserve=3}}))
assert(S.begin(p));assert(not S.begin(p),'single flight')
request(200,{soul_id=7,version=2,preferred_skills={164}})
assert(plans==1 and S.planned==1 and S.selected==1 and not S.busy)
request(200,{soul_id=7,version=2,preferred_skills={164}});assert(plans==1,'duplicate ack')
assert(not S.begin(p),'cooldown');now=160;assert(S.begin(p))
request(200,{soul_id=7,version=2,preferred_skills={}});assert(plans==1 and clears==1 and S.declined==1)
now=220;assert(S.begin(p));gen=2;request(200,{soul_id=7,version=2,preferred_skills={164}})
assert(plans==1 and not S.busy,'changed generation')
now=280;assert(S.begin(p));timers[#timers]();assert(not S.busy)
request(200,{soul_id=7,version=2,preferred_skills={164}});assert(plans==1,'late preference after timeout')
assert(S.stale==1 and S.timed_out==1)
gen=1;now=340;planResponse=nil;assert(S.begin(p))
request(200,{soul_id=7,version=2,preferred_skills={164}})
assert(S.failed==1 and S.planned==1 and not S.busy,'nil callback is failure, not a plan')
now=400;planResponse={soul_id=7};assert(S.begin(p))
request(200,{soul_id=7,version=2,preferred_skills={164}})
assert(S.failed==2 and S.planned==1,'malformed success is failure')
now=460;selected=false
planResponse={soul_id=7,boot_id='boot',generation=1,preference_version=2,
 demand_source='native_store',command_authorized=false,completion_certified=false,supply_candidates={}}
assert(S.begin(p));request(200,{soul_id=7,version=2,preferred_skills={164}})
assert(S.planned==2 and S.selected==1 and S.no_candidate==1,'plan without selection counted separately')
local status=S.status();status.selected=99
assert(S.status().selected==1 and status.command_authorized==false and status.completion_certified==false)
for _,timer in ipairs(timers)do timer()end
assert(S.timed_out==1,'completed attempts cannot time out again')
assert(S.attempts==S.selected+S.no_candidate+S.declined+S.failed+S.timed_out+S.stale)
print('PASS supply scheduler: truthful counters, policy, single flight, cooldown, refusal, identity and timeout')
