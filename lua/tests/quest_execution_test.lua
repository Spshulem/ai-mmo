local realOpen=io.open
local serial,requests,commands,timers,mode,count,now=0,{},{},{},'ok',0,1000
os.time=function()return now end
os.getenv=function(key)
    if (key=='LIVING_WORLD_QUEST_ACTIVITY_TRIAL_ID' or key=='LIVING_WORLD_QUEST_TRIAL_ID') and mode=='activity' then return '22222222-2222-4222-8222-222222222222' end
    return mode=='disabled' and '0' or '1'
end
os.execute=function()return mode~='claimed' end
io.open=function(path,access)
    if path=='/proc/sys/kernel/random/uuid' then
        serial=serial+1;return {read=function()return string.format('11111111-1111-4111-8111-%012d',serial)end,close=function()end}
    end
    return realOpen(path,access)
end
function CreateLuaEvent(fn,ms)if ms==30000 then timers[#timers+1]=fn end end
function WorldDBQuery(sql)
    assert(sql:match('WHERE ID=12$'))
    return {GetInt32=function(_,i)return i==0 and 123 or 0 end}
end
function GetGUIDLow(id)return id end
local group={GetMembersCount=function()return mode=='outsider' and 3 or 2 end,IsLeader=function()return true end,GetGUID=function()return 50 end}
local function player(id)
    return {id=id,GetGroup=function()return group end,GetGUID=function()return id*10 end,GetGUIDLow=function()return id*10 end,
        GetTeam=function()return 0 end,
        GetGroupInvite=function()return nil end,InBattleground=function()return mode=='pvp' end,InBattlegroundQueue=function()return false end,
        IsUsingLfg=function()return false end,GetMap=function()return {IsDungeon=function()return false end}end,
        IsInWorld=function()return true end,IsAlive=function()return true end,IsInCombat=function()return mode=='combat' end,
        GetQuestRewardStatus=function()return false end,GetQuestStatus=function()return mode=='absent' and 0 or (mode=='complete' and 1 or 3) end,
        GetReqKillOrCastCurrentCount=function()return count end,GetMapId=function()return 0 end,GetInstanceId=function()return 0 end,
        GetPhaseMask=function()return 1 end,GetX=function()return 0 end,GetY=function()return 0 end,GetZ=function()return 0 end,
        Whisper=function(_,text)commands[#commands+1]=text end}
end
local a,b=player(7),player(8)
local input={opportunity_id='11111111-1111-4111-8111-111111111111',boot_id='11111111-1111-4111-8111-111111111111',quest_id=12,
    members={{soul_id=7,character_guid=70,generation=1},{soul_id=8,character_guid=80,generation=1}}}
local function setup(value)
    mode=value;requests={};commands={};timers={};count=0;now=1000
    AI_MMO={chat_runtime={resolve=function(p)return p end,near=function()return true end,actor_kind=function()return mode=='human' and 'human' or 'playerbot' end},
        quest_pairing={rendezvous_compatible=function()return true end},
        quest_focus_catalog={supported=function()return mode~='unsupported' end},
        native_sessions={ready=true,boot_id=input.boot_id,enrolled=function()return true end,generation=function()return mode=='generation' and 2 or 1 end},
        cached_playerbot_soul=function(p)return p.id end,json_get_string=function(s,key)return s:match('"'..key..'":"([^"]+)"')end,
        sidecar_post_async=function(path,body,_,callback)
            requests[#requests+1]=body
            if mode=='timeout' then callback(0,nil);return false end
            callback(200,path:find('quest%-evidence') and '{}' or '{"duplicate":'..(mode=='duplicate' and 'true' or 'false')..',"state":"'..(body.action=='fulfill' and 'fulfilled' or (body.action=='uncertain' and 'indeterminate' or 'executing'))..'","version":'..(body.expected_version+1)..'}')
            return true
        end}
    assert(loadfile('lua/scripts/12_quest_execution.lua'))();return AI_MMO.quest_execution
end
local E=setup('ok');assert(E.begin(input,{a=a,b=b},string.rep('a',64),4,1900000))
assert(#requests==2 and requests[1].members[1].objective_counts[1].count==0)
assert(#commands==4 and commands[2]=='rpg do quest 12 @'..input.opportunity_id and E.outcome=='focus_sent_unacknowledged')
assert(not E.begin(input,{a=a,b=b},string.rep('a',64),4,1900000),'no command replay')
count=1;timers[1]();assert(#requests==4 and requests[3].members[1].objective_counts[1].count==1)
mode='complete';timers[1]();assert(E.outcome=='shared_credit_fulfilled_contribution_uncertified')
assert(requests[#requests].action=='fulfill','fresh native credit settles agreement, not contribution')
for _,value in ipairs({'disabled','claimed','timeout','human','generation','outsider','combat','unsupported'}) do
    local current=setup(value);current.begin(input,{a=a,b=b},string.rep('a',64),4,1900000)
    assert(#commands==0,'commands blocked for '..value)
end
print('native quest execution observer: PASS')
local admitted=setup('activity')
assert(admitted.begin(input,{a=a,b=b},string.rep('a',64),4,1900000))
assert(#commands==4 and commands[2]=='rpg do quest activity '..input.opportunity_id..' 12 50 1900000')
assert(commands[4]==commands[2],'both selected members get one atomic focus/admission command')
assert(not admitted.begin(input,{a=a,b=b},string.rep('a',64),4,1900000),'activity cannot replay focus')
local expired=setup('ok')
assert(expired.begin(input,{a=a,b=b},string.rep('a',64),4,1900000))
now=1901;timers[1]()
assert(requests[#requests].action=='uncertain' and expired.outcome=='execution_requires_reconciliation')
assert(#commands==4,'deadline reconciliation never issues another native command')
local endCount=#requests;timers[1]();assert(#requests==endCount,'expiry is one shot')
local recovered=setup('disabled')
assert(recovered.begin(input,{a=a,b=b},string.rep('a',64),4,1,{observation_only=true,group_id=50}))
assert(#commands==0 and #requests==2 and recovered.outcome=='observation_resumed_no_commands','expired recovery never commands')
timers[1]();assert(#commands==0 and #requests==4)
for i=2,10 do timers[1]() end
assert(requests[#requests].action=='uncertain' and recovered.outcome=='recovery_requires_reconciliation')
assert(#commands==0,'exhausted observation never restores a command lease')
local ended=#requests;timers[1]();assert(#requests==ended,'terminal observation cannot repeat transitions')
local delayed=setup('disabled')
assert(delayed.begin(input,{a=a,b=b},string.rep('a',64),4,1,{observation_only=true,group_id=50}))
now=1301;timers[1]()
assert(requests[#requests].action=='uncertain' and delayed.outcome=='recovery_requires_reconciliation',
    'wall-clock expiry closes recovery even if game timers delivered only one tick')
assert(#commands==0)
local invalidated=setup('disabled')
assert(invalidated.begin(input,{a=a,b=b},string.rep('a',64),4,1,{observation_only=true,group_id=50}))
for i=1,9 do timers[1]() end
mode='generation';timers[1]()
assert(requests[#requests].action=='progress','changed identity cannot certify reconciliation')
assert(invalidated.outcome=='actor_group_or_deadline_changed' and #commands==0)
local changed=setup('disabled')
assert(not changed.begin(input,{a=a,b=b},string.rep('a',64),4,1,{observation_only=true,group_id=51}))
assert(#commands==0 and #requests==0,'recovery must retain original group identity')
assert(not changed.observationDone,'failed preflight must not consume observation capacity')
assert(changed.begin(input,{a=a,b=b},string.rep('a',64),4,1,{observation_only=true,group_id=50}))
assert(changed.observationDone and #requests==2 and #commands==0,'validated recovery claims before evidence writes')
assert(not changed.begin(input,{a=a,b=b},string.rep('a',64),4,1,{observation_only=true,group_id=50}),
    'claimed observation cannot duplicate its evidence writes')
local remote=setup('ok');input.rendezvous='quest_objective'
AI_MMO.chat_runtime.near=function()return false end
assert(remote.begin(input,{a=a,b=b},string.rep('a',64),4,1900000))
assert(#commands==4,'remote group members receive ordinary quest-focus commands')
mode='complete';timers[1]();assert(requests[#requests].action=='progress','distant completion is not fulfilled')
AI_MMO.chat_runtime.near=function()return true end
timers[1]();assert(requests[#requests].action=='fulfill','observer continues until real proximity')
input.rendezvous=nil
local previousEnv=os.getenv
local independent=setup('ok')
assert(independent.begin(input,{a=a,b=b},string.rep('a',64),4,1,{observation_only=true,group_id=50}))
assert(not independent.done and independent.observationDone,'read-only recovery does not claim execution capacity')
assert(independent.begin(input,{a=a,b=b},string.rep('a',64),4,1900000))
assert(#commands==4,'a new execution can start while historical credit is observed')
os.getenv=function(key)if key=='LIVING_WORLD_QUEST_RESUME_TRIAL_ID' then return input.opportunity_id end;return previousEnv(key)end
local resumed=setup('ok')
assert(resumed.begin(input,{a=a,b=b},string.rep('a',64),4,1900000,{resume=true,group_id=50}))
assert(requests[1].kind=='resume' and requests[2].action=='resume' and #commands==4,'journal resume before native commands')
local duplicate=setup('duplicate')
assert(duplicate.begin(input,{a=a,b=b},string.rep('a',64),4,1900000,{resume=true,group_id=50}))
assert(#commands==0,'duplicate resume never grants another send')
local protected=setup('pvp')
assert(not protected.begin(input,{a=a,b=b},string.rep('a',64),4,1900000,{resume=true,group_id=50}))
assert(#commands==0,'protected gameplay cannot be redirected by resumption')
os.getenv=previousEnv
local disabledResume=setup('ok')
assert(not disabledResume.begin(input,{a=a,b=b},string.rep('a',64),4,1900000,{resume=true,group_id=50}))
print('restart resumption opt-in, durable transition and duplicate refusal: PASS')
local absent=setup('absent')
assert(absent.begin(input,{a=a,b=b},string.rep('a',64),4,1,{observation_only=true,group_id=50}))
assert(#requests==2 and requests[1].members[1].quest_status=='absent' and requests[2].action=='uncertain')
assert(#commands==0 and #timers==0 and absent.outcome=='recovery_quest_absent_requires_reconciliation')
assert(not absent.begin(input,{a=a,b=b},string.rep('a',64),4,1,{observation_only=true,group_id=50}))
local lost=setup('ok')
assert(lost.begin(input,{a=a,b=b},string.rep('a',64),4,1,{observation_only=true,group_id=50}))
mode='absent';timers[1]()
assert(requests[#requests].action=='uncertain' and #commands==0,'lost quest reconciles without commands or fulfillment')
local noQuest=setup('absent')
assert(not noQuest.begin(input,{a=a,b=b},string.rep('a',64),4,1900000))
assert(#commands==0 and #requests==0,'absent quest never starts new execution')
