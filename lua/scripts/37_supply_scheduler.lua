-- Bounded observation/planning only. Never dispatches movement or trade.
local S={enabled=false,busy=false,attempts=0,planned=0,declined=0};AI_MMO.supply_scheduler=S
local items,reserves,cooldown={}, {}, {}
local function integer(n,lo,hi)return type(n)=='number' and n%1==0 and n>=lo and n<=hi end
function S.configure(policy)
 if S.enabled or type(policy)~='table' or #policy<1 or #policy>16 then return false end
 local ids,protected,seen={}, {}, {}
 for _,row in ipairs(policy)do
  if type(row)~='table' or not integer(row.item_id,1,4294967295) or seen[row.item_id]
   or not integer(row.reserve,0,100000) then return false end
  seen[row.item_id]=true;ids[#ids+1]=row.item_id;protected[row.item_id]=row.reserve
 end
 items,reserves=ids,protected;S.enabled=true;return true
end
function S.begin(p)
 local N,C,F,J=AI_MMO.native_sessions,AI_MMO.chat_runtime,AI_MMO.profession_observation,AI_MMO.supply_jobs
 if not S.enabled or S.busy or not N or not N.ready or not C or not F or F.busy or not J
  or not p or not N.confirmed(p) or C.actor_kind(p)~='playerbot' then return false end
 local soul=AI_MMO.cached_playerbot_soul(p)
 if not soul or not N.enrolled(soul) or os.time()<(cooldown[soul] or 0) then return false end
 local ref=C.capture(p);local boot=N.boot_id;local generation=N.generation(p)
 S.busy=true;S.attempts=S.attempts+1;cooldown[soul]=os.time()+60
 local finished,handled=false,false
 local function finish()if finished then return end;finished=true;S.busy=false end
 local function current()
  local actor=C.resolve(ref)
  if actor and N.boot_id==boot and N.generation(actor)==generation and N.confirmed(actor)
   and C.actor_kind(actor)=='playerbot' and AI_MMO.cached_playerbot_soul(actor)==soul then return actor end
 end
 local function read(code,raw)
  if finished or handled then return end;handled=true
  local actor=current();if not actor then finish();return end
  local ok,preference=pcall(AI_MMO.production_decode,raw)
  if code~=200 or not ok or type(preference)~='table' or preference.soul_id~=soul
   or not integer(preference.version,0,9007199254740991) or type(preference.preferred_skills)~='table' then finish();return end
  if preference.version==0 or #preference.preferred_skills==0 then
   J.clear(actor);S.declined=S.declined+1;finish();return
  end
  local started=F.planSupplyCurrent(actor,items,reserves,preference.version,function()
   if finished then return end
   if current() then S.planned=S.planned+1 end
   finish()
  end)
  if not started then finish() end
 end
 local ok,queued=pcall(AI_MMO.sidecar_request_async,'GET','/living-world/souls/'..soul..'/profession-preferences',nil,nil,
  function(code,raw)if not pcall(read,code,raw)then finish()end end)
 if not ok or not queued then finish() end
 CreateLuaEvent(finish,25000,1)
 return ok and queued==true
end
local raw=os.getenv('LIVING_WORLD_SUPPLY_POLICY') or ''
if #raw>0 and #raw<=4096 and type(AI_MMO.production_decode)=='function' then
 local ok,policy=pcall(AI_MMO.production_decode,raw);if ok then S.configure(policy)end
end
local cursor=0
CreateLuaEvent(function()
 if not S.enabled or S.busy then return end
 local players=GetPlayersInWorld() or {};local count=math.min(#players,1200)
 for _=1,math.min(count,32)do
  cursor=cursor%count+1
  local ok,started=pcall(S.begin,players[cursor]);if ok and started then return end
 end
end,5000,0)
