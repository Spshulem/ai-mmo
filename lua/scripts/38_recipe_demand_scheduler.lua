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
function D.begin(p,preferredItem)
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
 if preferredItem then
  need=nil;for _,row in ipairs(needs)do if row.item_id==preferredItem then need=row;break end end
  if not need then return false end -- A hint cannot invent a recipe requirement.
 end
 local started=F.publish(p,need.item_id,need.count,function()end)
 if started then if not preferredItem then cursors[soul]=i end;D.attempts=D.attempts+1 end
 return started==true,true -- A rejected transport attempt still consumes this tick.
end
local raw=os.getenv('LIVING_WORLD_RECIPE_DEMAND_POLICY') or ''
if #raw>0 and #raw<=4096 and type(AI_MMO.production_decode)=='function' then
 local ok,ids=pcall(AI_MMO.production_decode,raw);if ok then D.configure(ids)end
end
local cursor,turn,priorityCursor,priorityPlayerCursor=0,0,0,0
local hints,hintBoot,hintExpiry,hintPending,nextHints={},nil,0,false,0
local function refreshHints()
 local N=AI_MMO.native_sessions
 if not N or not N.ready or hintPending or os.time()<nextHints
  or type(AI_MMO.sidecar_request_async)~='function' or type(AI_MMO.production_decode)~='function'then return end
 local boot=N.boot_id;if type(boot)~='string' then return end
 hintPending=true;nextHints=os.time()+30;local done=false
 local function finish(status,raw)
  if done then return end;done=true;hintPending=false
  local ok,result=pcall(AI_MMO.production_decode,raw)
  if status~=200 or not ok or type(result)~='table' or result.boot_id~=boot or N.boot_id~=boot
   or result.observation_only~=true or result.command_authorized~=false or type(result.hints)~='table' or #result.hints>50 then return end
  local fresh,seen={},{}
  for _,h in ipairs(result.hints)do
   if type(h)~='table' or not integer(h.soul_id,1,4294967295) or not N.enrolled(h.soul_id)
    or not integer(h.item_id,1,4294967295)then return end
   local key=h.soul_id..':'..h.item_id;if seen[key]then return end;seen[key]=true
   fresh[#fresh+1]={soul_id=h.soul_id,item_id=h.item_id}
  end
  hints,hintBoot,hintExpiry=fresh,boot,os.time()+60
 end
 local ok,queued=pcall(AI_MMO.sidecar_request_async,'GET','/living-world/native/owed-demand-hints?boot_id='..boot,nil,nil,finish)
 if not ok or not queued then finish(0,nil)end
 CreateLuaEvent(function()finish(0,nil)end,10000,1)
end
CreateLuaEvent(function()
 if not D.enabled or not AI_MMO.item_demand or AI_MMO.item_demand.busy then return end
 refreshHints()
 local players=GetPlayersInWorld() or {}
 local scanLimit=tonumber(AI_MMO.chat_runtime.MAX_PLAYERS) or #players
 local total=math.min(#players,scanLimit)
 if total==0 then return end
 local scanWindow=tonumber(AI_MMO.chat_runtime.SCAN_WINDOW) or total
 local count=math.min(total,scanWindow)
 turn=(turn+1)%4
 -- At most one of four available observation turns prioritizes an owed item;
 -- normal recipe discovery retains capacity. Hints grant no stock or authority.
 if turn==0 and #hints>0 and AI_MMO.native_sessions and AI_MMO.native_sessions.ready
  and hintBoot==AI_MMO.native_sessions.boot_id and os.time()<hintExpiry then
  priorityCursor=priorityCursor%#hints+1;local wanted=hints[priorityCursor]
  for _=1,count do
   priorityPlayerCursor=priorityPlayerCursor%total+1;local p=players[priorityPlayerCursor]
   if AI_MMO.cached_playerbot_soul(p)==wanted.soul_id then
    local ok,started,attempted=pcall(D.begin,p,wanted.item_id)
    if ok and (started or attempted) then return end
    break
   end
  end
 end
 -- Unenrolled bodies must not consume seconds of a 30-second demand lease.
 -- Scan at most the realm bound, but publish only one observation per tick.
 -- Each observation still requires fresh identity, a learned recipe and stock.
 for _=1,count do
  cursor=cursor%total+1
  local ok,started,attempted=pcall(D.begin,players[cursor])
  if ok and (started or attempted) then return end
 end
end,250,0)
