-- Real transport, JSON, observation, selector and scheduler together. Native
-- inventory and network are doubles; this does not certify a live trade.
local now=100
os.time=function()return now end
os.getenv=function()return nil end
local requests={}
function CreateLuaEvent()return 1 end
function GetPlayersInWorld()return {}end
function HttpRequest(...)
 local args={...};requests[#requests+1]=args
end
dofile('lua/scripts/00_bootstrap.lua')
dofile('lua/scripts/25_production_json.lua')
AI_MMO.SIDECAR_TOKEN='test-fixture'
local id='11111111-1111-4111-8111-111111111111'
local stock=8
local item={GetEntry=function()return 100 end,GetCount=function()return stock end,
 CanBeTraded=function()return true end,IsSoulBound=function()return false end,IsBoundAccountWide=function()return false end}
local p={GetGUIDLow=function()return 70 end,HasQuestForItem=function()return false end,
 GetItemByPos=function(_,bag,slot)if bag==255 and slot==23 then return item end end}
AI_MMO.native_sessions={ready=true,boot_id=id,confirmed=function()return true end,
 generation=function()return 1 end,enrolled=function(soul)return soul==7 or soul==8 end}
AI_MMO.chat_runtime={capture=function(a)return a end,resolve=function(a)return a end,actor_kind=function()return 'playerbot'end}
AI_MMO.cached_playerbot_soul=function()return 7 end
dofile('lua/scripts/17_profession_observation.lua')
dofile('lua/scripts/36_supply_jobs.lua')
dofile('lua/scripts/37_supply_scheduler.lua')
local S,J=AI_MMO.supply_scheduler,AI_MMO.supply_jobs
assert(S.configure({{item_id=100,reserve=3}}))
local function begin()
 assert(S.begin(p))
 local get=table.remove(requests,1)
 assert(get[1]=='GET' and get[2]:match('/living%-world/souls/7/profession%-preferences$'))
 get[#get](200,'{"soul_id":7,"version":1,"preferred_skills":[197],"updated_ms":90000,"command_authorized":false}',{})
 local post=table.remove(requests,1)
 assert(post and post[1]=='POST' and post[2]:match('/native/profession%-plan%-current$'))
 local body=AI_MMO.production_decode(post[3])
 assert(body.soul_id==7 and body.boot_id==id and body.generation==1 and body.expected_version==1)
 assert(#body.snapshot.recipes==0 and #body.snapshot.skills==0 and body.snapshot.inventory[1].count==stock)
 assert(body.snapshot.reserves[1].count==3 and body.demand==nil)
 return post[#post]
end
local reply={available=false,reason='no_supported_funded_demand',soul_id=7,boot_id=id,generation=1,
 preference_version=1,demand_source='native_store',command_authorized=false,completion_certified=false,
 supply_candidates={{kind='supply',demand_id=id,item_id=100,count=5,capabilities_observed_ms=100000,
 valid_until_ms=120000,command_authorized=false,completion_certified=false,
 demand_revision={demand_id=id,version=1,soul_id=8}}}}
local function wire()
 -- Exact nullable top-level field returned when no craft candidate was selected.
 return AI_MMO.json_encode(reply):gsub('}$',',"demand_revision":null}')
end
local callback=begin();callback(200,wire(),{})
assert(S.planned==1 and S.selected==1 and S.failed==0 and not S.busy)
local job=J.current(p)
assert(job and job.count==5 and job.recipient_soul_id==8 and not job.recipient_accepted and not job.command_authorized)
stock=7;assert(not J.current(p),'real stock loss invalidates the selected job')
now=160;reply.supply_candidates={};callback=begin();callback(200,wire(),{})
assert(S.planned==2 and S.selected==1 and S.no_candidate==1 and S.failed==0)
now=220;callback=begin();callback(503,'{"error":"unavailable"}',{})
assert(S.failed==1 and S.planned==2 and not S.busy and AI_MMO.HTTP_INFLIGHT==0)
-- A large deficit is planned as a supported twenty-unit batch, not an
-- oversized candidate silently discarded by the game-side selector.
now=280;stock=65
reply.supply_candidates={{kind='supply',demand_id=id,item_id=100,count=20,
 capabilities_observed_ms=280000,valid_until_ms=300000,command_authorized=false,completion_certified=false,
 demand_revision={demand_id=id,version=2,soul_id=8}}}
callback=begin();callback(200,wire(),{})
job=J.current(p);assert(job and job.count==20 and job.demand_version==2)
assert(not job.command_authorized and not job.recipient_accepted and S.selected==2)
stock=22;assert(not J.current(p),'twenty-unit offer cannot consume the protected reserve')
print('PASS supply pipeline: real HTTP/JSON contracts, nullable craft revision, selection, stock loss and failed requests')
