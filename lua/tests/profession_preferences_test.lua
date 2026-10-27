local requests,timers={},{}
local flag=true;os.getenv=function()return flag and '1' or '0' end
os.time=function()return 1000 end
io.open=function()return {read=function()return '11111111-1111-4111-8111-111111111111'end,close=function()end}end
function CreateLuaEvent(fn)timers[#timers+1]=fn end
local p={kind='playerbot',GetGUIDLow=function()return 70 end,IsInWorld=function()return true end,
 GetSkillValue=function(_,skill)return (skill==164 or skill==186) and 25 or 0 end}
local function setup()
 requests={};timers={};p.kind='playerbot'
 AI_MMO={cached_playerbot_soul=function()return 7 end,native_sessions={ready=true,boot_id='11111111-1111-4111-8111-111111111111',
  enrolled=function(id)return id==7 end,generation=function()return 1 end},
  chat_runtime={actor_kind=function(a)return a.kind end,capture=function(a)return a end,resolve=function(a)return a end},
  sidecar_request_async=function(_,path,_,_,cb)requests[#requests+1]={path=path,cb=cb};return true end,
  sidecar_post_async=function(path,body,_,cb)requests[#requests+1]={path=path,body=body,cb=cb};return true end}
 assert(loadfile('lua/scripts/16_profession_preferences.lua'))();return AI_MMO.profession_preferences
end
local f=setup();assert(f.begin(p));assert(not f.begin(p))
requests[1].cb(200,'{"soul_id":7,"version":0}')
assert(#requests==2 and requests[2].body.preferred_skills[1]==186 and requests[2].body.preferred_skills[2]==164)
requests[2].cb(200,'{"version":1}');assert(f.done[7] and not f.busy and not f.begin(p))
f=setup();assert(f.begin(p));requests[1].cb(200,'{"soul_id":7,"version":3,"preferred_skills":[]}')
assert(#requests==1 and f.done[7],'restart preserves existing or explicitly empty preferences')
f=setup();assert(f.begin(p));p.kind='human';requests[1].cb(200,'{"soul_id":7,"version":0}')
assert(#requests==1,'human takeover cannot initialize bot preference')
f=setup();for i=1,3 do assert(f.begin(p));timers[#timers]();end
assert(not f.begin(p),'bounded failures do not spin forever')
flag=false;f=setup();assert(not f.begin(p));assert(#requests==0)
print('profession preference native initialization: PASS')
