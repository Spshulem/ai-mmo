-- Short-lived intentions, not commitments, reservations or trade authority.
local J={};AI_MMO.supply_jobs=J
local selected={}
local function integer(n,lo,hi)return type(n)=='number' and n%1==0 and n>=lo and n<=hi end
local function uuid(v)return type(v)=='string' and #v==36 and v:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$')end
local function identity(p)
 local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
 if not p or not N or not C or not N.ready or not N.confirmed(p) or C.actor_kind(p)~='playerbot' then return end
 local soul=AI_MMO.cached_playerbot_soul(p)
 if soul and N.enrolled(soul) then return soul,N.boot_id,N.generation(p) end
end
function J.clear(p)
 local soul=AI_MMO.cached_playerbot_soul(p);if soul then selected[soul]=nil end
end
function J.consider(p,raw,version,reserves)
 local soul,boot,generation=identity(p);if not soul then return false end
 selected[soul]=nil
 if type(raw)~='string' or #raw>65536 or type(reserves)~='table' or type(AI_MMO.production_decode)~='function' then return false end
 local ok,job=pcall(function()
  local plan=AI_MMO.production_decode(raw)
  assert(type(plan)=='table' and plan.soul_id==soul and plan.boot_id==boot and plan.generation==generation
   and plan.preference_version==version and integer(version,1,9007199254740991)
   and plan.demand_source=='native_store' and plan.command_authorized==false and plan.completion_certified==false
   and type(plan.supply_candidates)=='table' and #plan.supply_candidates<=100)
  local now=os.time()*1000
  for _,v in ipairs(plan.supply_candidates)do
   local r=v.demand_revision
   if v.kind=='supply' and uuid(v.demand_id) and integer(v.item_id,1,4294967295) and integer(v.count,1,20)
    and v.command_authorized==false and v.completion_certified==false
    and integer(v.capabilities_observed_ms,1,9007199254740991) and v.capabilities_observed_ms<=now+999
    and integer(v.valid_until_ms,now+1,now+30000) and v.valid_until_ms<=v.capabilities_observed_ms+30000
    and type(r)=='table' and r.demand_id==v.demand_id and integer(r.version,1,9007199254740991)
    and integer(r.soul_id,1,4294967295) and r.soul_id~=soul and AI_MMO.native_sessions.enrolled(r.soul_id)
    and integer(reserves[v.item_id],0,100000) then
    return {state='considering_supply',soul_id=soul,character_guid=p:GetGUIDLow(),boot_id=boot,generation=generation,
     preference_version=version,recipient_soul_id=r.soul_id,demand_id=v.demand_id,demand_version=r.version,
     item_id=v.item_id,count=v.count,reserve=reserves[v.item_id],expires_ms=v.valid_until_ms,
     command_authorized=false,recipient_accepted=false,completion_certified=false}
   end
  end
 end)
 if not ok or not job then return false end
 local size=0;for id,v in pairs(selected)do
  if v.expires_ms<=os.time()*1000 then selected[id]=nil else size=size+1 end
 end
 if size>=50 then return false end
 selected[soul]=job;return true
end
function J.current(p)
 local soul,boot,generation=identity(p);if not soul then return end
 local job=selected[soul]
 if not job then return end
 if job.boot_id~=boot or job.generation~=generation or job.character_guid~=p:GetGUIDLow()
  or job.expires_ms<=os.time()*1000 then selected[soul]=nil;return end
 -- Re-read tradeable, non-quest bag stock before exposing the intention.
 local snapshot=AI_MMO.profession_observation.snapshot(p,{}, {[job.item_id]=job.reserve},{job.item_id})
 local count=0
 for _,v in ipairs(snapshot and snapshot.inventory or {})do if v.item_id==job.item_id then count=v.count end end
 if count-job.reserve<job.count then selected[soul]=nil;return end
 local copy={};for k,v in pairs(job)do copy[k]=v end;return copy
end
