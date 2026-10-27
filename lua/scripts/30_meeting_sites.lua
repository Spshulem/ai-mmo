-- Advisory selection only: no timers, HTTP, movement, consent or reservations.
local F={};AI_MMO.meeting_sites=F
function F.choose(first,second)
 local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
 if os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1' or not N or not N.ready or not C then return end
 local stage='actor_scope'
 local ok,result=pcall(function()
  assert(first~=second and first:GetMapId()==second:GetMapId() and first:GetInstanceId()==0 and second:GetInstanceId()==0)
  local boot=N.boot_id;local refs={};local players={first,second}
  for i,p in ipairs(players)do
   local soul=AI_MMO.cached_playerbot_soul(p)
   assert(C.actor_kind(p)=='playerbot' and N.confirmed(p) and N.enrolled(soul))
   refs[i]={guid=p:GetGUIDLow(),generation=N.generation(p),soul=soul}
  end
  stage='native_site'
  local candidates,seen={},{}
  local configured=tonumber(os.getenv('AI_MMO_MEETING_ANCHOR_SPAWN_ID') or '')
  if configured and configured%1==0 and configured>0 and configured<=4294967295 then
   seen[configured]=true;candidates[#candidates+1]={spawn=configured,score=-1}
  end
  -- Native range queries are limited to local grids, never a realm-wide scan.
  for _,p in ipairs(players)do
   -- Meeting anchors may be neutral to both actors. Do not apply a reaction
   -- filter here: the native reader still validates map, phase, spawn and both
   -- distances before the anchor can become a plan.
   local nearby=p:GetCreaturesInRange(100) or {}
   for i=1,math.min(#nearby,32)do
    local creature=nearby[i];local spawn=creature:GetDBTableGUIDLow()
    if type(spawn)=='number' and spawn%1==0 and spawn>0 and spawn<=4294967295 and not seen[spawn]then
     seen[spawn]=true;local x,y,z=creature:GetHomePosition()
     local function distance(actor)return ((actor:GetX()-x)^2+(actor:GetY()-y)^2+(actor:GetZ()-z)^2)^0.5 end
     local score=math.max(distance(first),distance(second))
     if score==score and score<math.huge then candidates[#candidates+1]={spawn=spawn,score=score}end
    end
   end
  end
  table.sort(candidates,function(a,b)return a.score==b.score and a.spawn<b.spawn or a.score<b.score end)
  local best
  for i=1,math.min(#candidates,8)do
   local s=first:ReadMeetingSite(second,candidates[i].spawn)
   if type(s)=='table' and s.spawn_id==candidates[i].spawn and s.first_guid==refs[1].guid and s.second_guid==refs[2].guid
    and type(s.observed_ms)=='number' and s.observed_ms< (os.time()+1)*1000 and s.observed_ms>=os.time()*1000-4000
    and type(s.first_distance)=='number' and type(s.second_distance)=='number'
    and s.first_distance>=0 and s.first_distance<=5000 and s.second_distance>=0 and s.second_distance<=5000 then
    local score=math.max(s.first_distance,s.second_distance)
    if not best or score<best.score or (score==best.score and s.spawn_id<best.site.spawn_id)then best={score=score,site=s}end
   end
  end
  if not best then return end
  stage='identity_revalidation'
  for i,p in ipairs(players)do
   assert(N.ready and N.boot_id==boot and N.confirmed(p) and p:GetGUIDLow()==refs[i].guid
    and N.generation(p)==refs[i].generation and AI_MMO.cached_playerbot_soul(p)==refs[i].soul)
  end
  return {site=best.site,boot_id=boot,command_authorized=false,path_verified=false,scope='bounded_nearby_candidates'}
 end)
 local nextOutcome=ok and result and 'site_selected' or stage
 if F.outcome~=nextOutcome then F.outcome=nextOutcome;print('[ai-mmo] meeting_site_selection outcome='..nextOutcome)end
 if ok then return result end
end
