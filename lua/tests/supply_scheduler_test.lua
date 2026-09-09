local now,gen=100,1
os.time=function()return now end
os.getenv=function()return nil end
local timers,request,plans,clears={},nil,0,0
function CreateLuaEvent(fn)timers[#timers+1]=fn;return #timers end
function GetPlayersInWorld()return {}end
local p={}
AI_MMO={native_sessions={ready=true,boot_id='boot',confirmed=function()return true end,
 generation=function()return gen end,enrolled=function(id)return id==7 end},
 chat_runtime={capture=function(a)return a end,resolve=function(a)return a end,actor_kind=function()return 'playerbot'end},
 cached_playerbot_soul=function()return 7 end,
 production_decode=function(raw)return raw end,
 supply_jobs={clear=function()clears=clears+1 end},
 profession_observation={planSupplyCurrent=function(actor,ids,reserves,version,cb)
  assert(actor==p and ids[1]==100 and reserves[100]==3 and version==2);plans=plans+1;cb();return true end},
 sidecar_request_async=function(method,path,_,__,cb)assert(method=='GET');request=cb;return true end}
dofile('lua/scripts/37_supply_scheduler.lua')
local S=AI_MMO.supply_scheduler
assert(not S.begin(p))
assert(not S.configure({{item_id=100}}))
assert(not S.configure({{item_id=100,reserve=0},{item_id=100,reserve=0}}))
assert(S.configure({{item_id=100,reserve=3}}))
assert(S.begin(p));assert(not S.begin(p),'single flight')
request(200,{soul_id=7,version=2,preferred_skills={164}})
assert(plans==1 and S.planned==1 and not S.busy)
request(200,{soul_id=7,version=2,preferred_skills={164}});assert(plans==1,'duplicate ack')
assert(not S.begin(p),'cooldown');now=160;assert(S.begin(p))
request(200,{soul_id=7,version=2,preferred_skills={}});assert(plans==1 and clears==1 and S.declined==1)
now=220;assert(S.begin(p));gen=2;request(200,{soul_id=7,version=2,preferred_skills={164}})
assert(plans==1 and not S.busy,'changed generation')
now=280;assert(S.begin(p));timers[#timers]();assert(not S.busy)
request(200,{soul_id=7,version=2,preferred_skills={164}});assert(plans==1,'late preference after timeout')
print('PASS supply scheduler: explicit policy, bounded single flight, cooldown, refusal, identity and timeout')
