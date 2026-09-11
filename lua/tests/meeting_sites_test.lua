local first,second,calls,nearby,ready,boot,generation,allow,stale,anchor
os.getenv=function(k)if k=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED'then return '1'elseif k=='AI_MMO_MEETING_ANCHOR_SPAWN_ID'then return anchor end end
os.time=function()return 10 end
local function creature(id,x)return {GetDBTableGUIDLow=function()return id end,GetHomePosition=function()return x,0,0 end}end
local function reset()
 calls=0;ready=true;boot='current';generation=1;allow=true;stale=false;anchor=nil
 nearby={creature(30,50),creature(40,3950)}
 local function player(guid,x)
  return {GetGUIDLow=function()return guid end,GetMapId=function()return 0 end,GetInstanceId=function()return 0 end,
   GetX=function()return x end,GetY=function()return 0 end,GetZ=function()return 0 end,
   GetCreaturesInRange=function(_,range,entry)assert(range==100 and entry==nil);return nearby end}
 end
 first=player(70,0);second=player(80,4000)
 first.ReadMeetingSite=function(_,peer,spawn)
  assert(peer==second);calls=calls+1;if not allow then return nil end
  return {spawn_id=spawn,first_guid=70,second_guid=80,observed_ms=stale and 1 or 10000,
   map_id=0,phase_mask=1,x=50,y=0,z=0,first_distance=spawn==30 and 50 or 3950,second_distance=spawn==30 and 3950 or 50}
 end
 AI_MMO={native_sessions={ready=true,boot_id=boot,confirmed=function()return ready end,enrolled=function(s)return s==7 or s==8 end,generation=function()return generation end},
  chat_runtime={actor_kind=function()return 'playerbot'end},cached_playerbot_soul=function(p)return p==first and 7 or 8 end,
  sidecar_post_async=function()error('selector must not publish or move')end}
 assert(loadfile('lua/scripts/30_meeting_sites.lua'))()
end
reset();local result=AI_MMO.meeting_sites.choose(first,second)
assert(result.site.spawn_id==30 and result.command_authorized==false and result.path_verified==false and calls==2)
reset();allow=false;assert(AI_MMO.meeting_sites.choose(first,second)==nil)
reset();stale=true;assert(AI_MMO.meeting_sites.choose(first,second)==nil)
reset();ready=false;assert(AI_MMO.meeting_sites.choose(first,second)==nil and calls==0)
reset();second.GetInstanceId=function()return 1 end;assert(AI_MMO.meeting_sites.choose(first,second)==nil and calls==0)
reset();first.ReadMeetingSite=nil;assert(AI_MMO.meeting_sites.choose(first,second)==nil)
reset();local old=first.ReadMeetingSite;first.ReadMeetingSite=function(...)generation=2;return old(...)end
assert(AI_MMO.meeting_sites.choose(first,second)==nil)
reset();nearby={};for i=1,100 do nearby[i]=creature(i,i)end
assert(AI_MMO.meeting_sites.choose(first,second)~=nil and calls==8)
reset();anchor='99';nearby={};local anchored=AI_MMO.meeting_sites.choose(first,second)
assert(anchored.site.spawn_id==99 and calls==1,'configured anchor remains natively validated and bounded')
reset();anchor='99,100';assert(AI_MMO.meeting_sites.choose(first,second).site.spawn_id==30,'malformed anchor selects nobody')
print('PASS meeting sites: bounded candidate ranking, deduplication, native rejection, stale/session/instance gates; no movement or transport')
