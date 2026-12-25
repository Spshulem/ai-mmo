local trial='11111111-1111-4111-8111-111111111111'
local mode,timers,posts,removed,claimed,serial,group='ok',{},{},0,false,0,{}
os.getenv=function(k)
    if k=='LIVING_WORLD_QUEST_ABANDON_TRIAL_ID' then return mode=='disabled' and '' or trial end
    if k=='LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED' then return mode=='focus_enabled' and '1' or '0' end
    return '1'
end
os.time=function()return 1000 end
os.rename=function(a)
    if a:find('quest%-focus') then
        if mode=='focus_sent' then return true end
        return nil,'unavailable',mode=='io_error' and 13 or 2
    end
    return true
end
os.execute=function()if claimed or mode=='claimed' then return false end;claimed=true;return true end
io.open=function()serial=serial+1;return {read=function()return string.format('22222222-2222-4222-8222-%012d',serial)end,close=function()end}end
function CreateLuaEvent(fn,ms)timers[#timers+1]={fn=fn,ms=ms}end
function GetGUIDLow(id)return id end
group={GetGUID=function()return mode=='other_group' and 51 or 50 end,GetMembersCount=function()return mode=='outsider' and 3 or 2 end}
local function player(id)
    return {id=id,GetGUIDLow=function()return id*10 end,GetGroup=function()return removed==0 and group or nil end,
        GetGroupInvite=function()return mode=='invited' and group or nil end,
        IsInWorld=function()return true end,IsAlive=function()return true end,IsInCombat=function()return mode=='combat' end,
        GetQuestStatus=function()return mode=='complete' and 1 or 3 end,GetQuestRewardStatus=function()return false end,
        GetMapId=function()return 0 end,GetInstanceId=function()return 0 end,GetPhaseMask=function()return 1 end,
        GetX=function()return 0 end,GetY=function()return 0 end,GetZ=function()return 0 end,
        RemoveFromGroup=function()assert(posts[#posts].action=='uncertain','persist before mutation');removed=removed+1 end}
end
local a,b=player(7),player(8)
function GetPlayersInWorld()return {a,b}end
local function setup(value)
    mode=value;timers={};posts={};removed=0;claimed=false
    AI_MMO={native_sessions={ready=true,boot_id=trial,enrolled=function()return true end,generation=function()return mode=='generation' and 2 or 1 end},
        chat_runtime={MAX_PLAYERS=3200,SCAN_WINDOW=1200,capture=function(p)return p end,resolve=function(p)return p end,actor_kind=function()return mode=='human' and 'human' or 'playerbot' end},
        cached_playerbot_soul=function(p)return p.id end,
        json_get_string=function(s,key)return s:match('"'..key..'":"([^"]+)"')end,
        sidecar_request_async=function(_,_,_,_,callback)
            callback(200,'{"abandonment_authorized":true,"commitment_id":"'..trial..'","boot_id":"'..trial..'","state":"executing","version":5,"quest_id":12,"group_id":50,"deadline_ms":1,"terms_hash":"'..string.rep('a',64)..'","first_guid":70,"second_guid":80,"first_soul":7,"second_soul":8,"first_generation":1,"second_generation":1}')
            return true
        end,
        sidecar_post_async=function(path,body,_,callback)
            posts[#posts+1]=body
            if mode=='timeout' then callback(0,nil);return true end
            callback(200,path:find('quest%-evidence') and '{}' or '{"state":"'..(body.action=='fail' and 'failed' or 'indeterminate')..'","version":'..(body.expected_version+1)..'}')
            return true
        end}
    assert(loadfile('lua/scripts/14_quest_abandonment.lua'))()
    if timers[1] then timers[1].fn() end
    for _,timer in ipairs(timers) do if timer.ms==1000 then timer.fn() end end
end
setup('ok');assert(removed==1 and #posts==4 and posts[4].action=='fail')
assert(posts[3].members[1].group_id==0 and posts[3].members[1].pending_group_invite==false)
assert(posts[3].resolution.focus_never_dispatched)
timers[1].fn();assert(removed==1,'no repeated removal')
for _,value in ipairs({'disabled','focus_enabled','focus_sent','io_error','claimed','other_group','outsider','invited','combat','complete','generation','human','timeout'}) do
    setup(value);assert(removed==0,'must not remove group for '..value)
end
print('bounded native abandonment: PASS')
