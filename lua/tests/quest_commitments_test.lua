local originalOpen=io.open
local now,serial,requests,sends,claims,mode=1000,0,{},0,0,'ok'
local timers,group={},nil
os.time=function()return now end
os.getenv=function(key)
    if key=='LIVING_WORLD_QUEST_TRIAL_ID' then return '99999999-9999-4999-8999-999999999999' end
    return mode=='disabled' and '0' or '1'
end
os.execute=function()claims=claims+1;return mode~='claimed' end
io.open=function(path,kind)
    if path=='/proc/sys/kernel/random/uuid' then
        serial=serial+1;local id=string.format('11111111-1111-4111-8111-%012d',serial)
        return {read=function()return id end,close=function()end}
    end
    return originalOpen(path,kind)
end
function CreateLuaEvent(fn,ms,repeats)if ms==5000 and repeats==24 then timers[#timers+1]=fn end end
function GetGUIDLow(guid)return guid end
local function actor(id)
    return {soul=id,GetGUIDLow=function()return id*10 end,GetMapId=function()return 0 end,
        GetInstanceId=function()return 0 end,GetPhaseMask=function()return 1 end,
        GetX=function()return 0 end,GetY=function()return 0 end,GetZ=function()return 0 end,
        GetGroup=function()return group end,GetGUID=function()return id*10 end,
        IsInWorld=function()return true end,GetQuestStatus=function()return 3 end,GetQuestRewardStatus=function()return false end,
        GroupInvite=function()sends=sends+1;return true end}
end
local a,b=actor(7),actor(8)
local candidate={a=a,b=b,quest_id=12}
local id='11111111-1111-4111-8111-111111111111'
local input={opportunity_id=id,boot_id=id,quest_id=12,observed_ms=1000000,
    members={{soul_id=7,character_guid=70,generation=1},{soul_id=8,character_guid=80,generation=1}}}
local response='{"commitment_id":"'..id..'","terms_hash":"'..string.rep('a',64)..'","version":0,"state":"proposed","deadline_ms":1900000}'
local function setup(which)
    mode=which;requests={};sends=0;claims=0;timers={};group=nil
    AI_MMO={chat_runtime={resolve=function(p)return p end,near=function()return true end,actor_kind=function()return 'playerbot' end},cached_playerbot_soul=function(p)return p.soul end,
        native_sessions={ready=true,boot_id=id,generation=function()return mode=='changed' and 2 or 1 end,enrolled=function()return true end},
        quest_pairing={inspect=function()return candidate end},
        json_get_string=function(text,key)return (text or ''):match('"'..key..'"%s*:%s*"([^"]*)"')end,
        sidecar_post_async=function(path,body,_,callback)
            requests[#requests+1]={path=path,body=body}
            if mode=='timeout' then callback(0,nil);return false end
            if path=='/living-world/native/quest-evidence' then callback(200,'{}')
            else
                local state=body.action=='start' and 'executing' or (body.action=='dispatch' and 'indeterminate' or (body.expected_version==0 and 'proposed' or 'accepted'))
                local duplicate=mode=='duplicate' and body.action=='dispatch' and 'true' or 'false'
                if mode=='moved' and body.action=='dispatch' then AI_MMO.quest_pairing.inspect=function()return nil end end
                callback(200,'{"version":'..(body.expected_version+1)..',"state":"'..state..'","duplicate":'..duplicate..'}')
            end
            return true
        end}
    assert(loadfile('lua/scripts/11_quest_commitments.lua'))()
    return AI_MMO.quest_commitments
end
local J=setup('ok');assert(J.begin(input,candidate,response));assert(sends==1 and claims==2)
assert(#requests==6 and requests[1].body.members[1].decision=='accept' and requests[1].body.members[2].decision=='none')
assert(requests[3].body.members[1].decision=='none' and requests[3].body.members[2].decision=='accept')
assert(requests[6].body.action=='dispatch' and J.outcome=='invite_queued')
assert(not J.begin(input,candidate,response) and sends==1,'one trial per runtime')
assert(#timers==1);timers[1]();assert(#requests==6,'invitation is not group presence')
group={GetMembersCount=function()return 2 end,IsLeader=function()return true end,GetGUID=function()return 50 end}
timers[1]();assert(#requests==8 and requests[7].body.members[1].group_id==50 and J.outcome=='native_group_recorded')
timers[1]();assert(#requests==8 and sends==1,'group receipt does not replay invitation')
for _,kind in ipairs({'disabled','changed','timeout','duplicate','claimed','moved'}) do
    local test=setup(kind);test.begin(input,candidate,response);assert(sends==0,'must not send for '..kind)
end
local test=setup('ok');assert(not test.begin(input,candidate,response:gsub('1900000','1')))
print('native quest commitment adapter: PASS')
