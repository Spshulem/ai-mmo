local now,generation,stock=100,2,8
os.time=function()return now end
local uuid='11111111-1111-4111-8111-111111111111'
local response
AI_MMO={native_sessions={ready=true,boot_id=uuid,confirmed=function()return true end,
 generation=function()return generation end,enrolled=function(id)return id==7 or id==8 end},
 chat_runtime={actor_kind=function()return 'playerbot' end},cached_playerbot_soul=function()return 7 end,
 production_decode=function()return response end,profession_observation={snapshot=function()
 return {inventory={{item_id=100,count=stock}}}end}}
local p={GetGUIDLow=function()return 70 end}
local function plan()
 return {soul_id=7,boot_id=uuid,generation=2,preference_version=1,demand_source='native_store',
 command_authorized=false,completion_certified=false,supply_candidates={{kind='supply',demand_id=uuid,item_id=100,count=5,
 capabilities_observed_ms=100000,valid_until_ms=120000,command_authorized=false,completion_certified=false,
 demand_revision={demand_id=uuid,version=4,soul_id=8}}}}
end
dofile('lua/scripts/36_supply_jobs.lua')
local J=AI_MMO.supply_jobs
response=plan();assert(J.consider(p,'json',1,{[100]=3}))
local job=J.current(p);assert(job and job.state=='considering_supply' and job.recipient_soul_id==8)
assert(job.command_authorized==false and job.recipient_accepted==false)
job.count=99;assert(J.current(p).count==5,'callers cannot mutate retained intention')
stock=7;assert(not J.current(p),'inventory loss invalidates intention');stock=8
assert(J.consider(p,'json',1,{[100]=3}));generation=3;assert(not J.current(p));generation=2
for _,change in ipairs({function(r)r.supply_candidates[1].demand_revision.soul_id=7 end,
 function(r)r.supply_candidates[1].demand_revision.soul_id=9 end,
 function(r)r.preference_version=2 end,function(r)r.command_authorized=true end,
 function(r)r.supply_candidates[1].valid_until_ms=100000 end,
 function(r)r.supply_candidates[1].count=21 end,function(r)r.demand_source='caller' end})do
 response=plan();change(response);assert(not J.consider(p,'json',1,{[100]=3}));assert(not J.current(p))
end
response=plan();assert(not J.consider(p,'json',1,{}))
assert(J.consider(p,'json',1,{[100]=3}));now=120;assert(not J.current(p));now=100
assert(J.consider(p,'json',1,{[100]=3}));dofile('lua/scripts/36_supply_jobs.lua')
assert(not AI_MMO.supply_jobs.current(p),'restart never replays intentions')
print('PASS supply job selection: scoped intent, no consent, stock recheck, expiry, generation and restart')
