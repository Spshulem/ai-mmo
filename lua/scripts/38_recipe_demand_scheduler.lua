-- Sustained, bounded observation of inputs for one known craft. No production.
local D={enabled=false,attempts=0};AI_MMO.recipe_demand_scheduler=D
local recipes,cursors={},{}
local function integer(n,lo,hi)return type(n)=='number' and n%1==0 and n>=lo and n<=hi end
function D.configure(ids)
 if D.enabled or type(ids)~='table' or #ids<1 or #ids>16 then return false end
 local copy,seen={},{}
 for _,id in ipairs(ids)do
  if not integer(id,1,4294967295) or seen[id] then return false end
  seen[id]=true;copy[#copy+1]=id
 end
 recipes=copy;D.enabled=true;return true
end
function D.begin(p)
 local F,N,C=AI_MMO.item_demand,AI_MMO.native_sessions,AI_MMO.chat_runtime
 if not D.enabled or not F or F.busy or not N or not N.ready or not C or not p
  or not N.confirmed(p) or C.actor_kind(p)~='playerbot' then return false end
 local soul=AI_MMO.cached_playerbot_soul(p)
 if not soul or not N.enrolled(soul) then return false end
 local ok,needs=pcall(function()
  local counts={}
  for _,id in ipairs(recipes)do
   local recipe=p:ReadCraftRecipe(id)
   if recipe then
    assert(recipe.spell_id==id and integer(recipe.skill_id,1,4294967295)
     and integer(recipe.required_rank,1,450) and type(recipe.reagents)=='table' and #recipe.reagents<=8)
    if p:GetSkillValue(recipe.skill_id)>=recipe.required_rank then
     for _,r in ipairs(recipe.reagents)do
      assert(integer(r.item_id,1,4294967295) and integer(r.count,1,100000))
      -- One craft, not the sum of alternative recipes. Oversized needs are
      -- unsupported rather than truncated into a misleading complete request.
      if r.count<=20 then counts[r.item_id]=math.max(counts[r.item_id] or 0,r.count) end
     end
    end
   end
  end
  local rows={};for id,count in pairs(counts)do rows[#rows+1]={item_id=id,count=count} end
  table.sort(rows,function(a,b)return a.item_id<b.item_id end)
  -- The durable per-actor catalog has a 16-item limit; do not silently select
  -- an arbitrary subset when the configured recipe set exceeds it.
  assert(#rows<=16);return rows
 end)
 if not ok or #needs==0 then return false end
 local i=(cursors[soul] or 0)%#needs+1;local need=needs[i]
 local started=F.publish(p,need.item_id,need.count,function()end)
 if started then cursors[soul]=i;D.attempts=D.attempts+1 end
 return started==true,true -- A rejected transport attempt still consumes this tick.
end
local raw=os.getenv('LIVING_WORLD_RECIPE_DEMAND_POLICY') or ''
if #raw>0 and #raw<=4096 and type(AI_MMO.production_decode)=='function' then
 local ok,ids=pcall(AI_MMO.production_decode,raw);if ok then D.configure(ids)end
end
local cursor=0
CreateLuaEvent(function()
 if not D.enabled or not AI_MMO.item_demand or AI_MMO.item_demand.busy then return end
 local players=GetPlayersInWorld() or {};local count=math.min(#players,1200)
 -- Unenrolled bodies must not consume seconds of a 30-second demand lease.
 -- Scan at most the realm bound, but publish only one observation per tick.
 -- Each observation still requires fresh identity, a learned recipe and stock.
 for _=1,count do
  cursor=cursor%count+1
  local ok,started,attempted=pcall(D.begin,players[cursor])
  if ok and (started or attempted) then return end
 end
end,250,0)
