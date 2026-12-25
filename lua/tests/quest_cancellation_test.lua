local trial='11111111-1111-4111-8111-111111111111'
local boot='22222222-2222-4222-8222-222222222222'
local timers,sent,intents,acks,mode,now,serial,removed={},{},0,0,'ok',100,0,0
local released,prepared,settled=false,false,false
local function json(value)
    if type(value)=='string' then return '"'..value..'"' end
    if type(value)~='table' then return tostring(value) end
    local parts={};for k,v in pairs(value) do parts[#parts+1]='"'..k..'":'..json(v) end
    return '{'..table.concat(parts,',')..'}'
end
os.getenv=function(key)
    if key=='LIVING_WORLD_QUEST_CANCELLATION_TRIAL_ID' then return mode=='disabled' and '' or trial end
    if key=='LIVING_WORLD_QUEST_RELEASE_TRIAL_ENABLED' then return mode:find('release') and '1' or '0' end
    return '1'
end
os.time=function()return now end
os.execute=function()return mode~='claimed' end
io.open=function()serial=serial+1;return {read=function()return string.format('33333333-3333-4333-8333-%012d',serial)end,close=function()end}end
function CreateLuaEvent(fn,ms)timers[#timers+1]={fn=fn,ms=ms}end
function GetGUIDLow(guid)return guid end
local group={GetGUID=function()return 50 end,GetMembersCount=function()return 2 end}
local function player(soul)return {soul=soul,GetGUIDLow=function()return soul*10 end,
    IsInWorld=function()return true end,IsAlive=function()return true end,IsInCombat=function()return mode=='combat' end,
    GetGroupInvite=function()return nil end,GetGroup=function()if not released then return group end end,
    GetQuestRewardStatus=function()return false end,GetQuestStatus=function()return 3 end,
    GetTeam=function()return 0 end,GetMapId=function()return 0 end,GetInstanceId=function()return 0 end,
    GetPhaseMask=function()return 1 end,GetX=function()return 0 end,GetY=function()return 0 end,GetZ=function()return 0 end,
    RemoveFromGroup=function()assert(prepared,'prepare before mutation');removed=removed+1;released=true end,
    Whisper=function(self,text,_,target)assert(self==target);sent[#sent+1]=text end}end
local a,b=player(7),player(8)
function GetPlayersInWorld()return {a,b}end
local function tick(ms)local copy={};for _,t in ipairs(timers) do copy[#copy+1]=t end;for _,t in ipairs(copy) do if t.ms==ms then t.fn() end end end
local function setup(value)
    timers={};sent={};intents=0;acks=0;removed=0;mode=value;now=100;released=false;prepared=false;settled=false
    AI_MMO={chat_runtime={MAX_PLAYERS=3200,SCAN_WINDOW=1200,capture=function(p)return p end,resolve=function(p)return p end,actor_kind=function()return 'playerbot' end},
      native_sessions={ready=true,boot_id=boot,enrolled=function()return true end,generation=function()return mode=='generation' and 2 or 1 end},
      cached_playerbot_soul=function(p)return p.soul end,json_get_string=function(s,key)return (s or ''):match('"'..key..'"%s*:%s*"([^"]+)"')end,
      sidecar_request_async=function(_,_,_,_,callback)
        callback(200,json({commitment_id=trial,boot_id=boot,state='indeterminate',version=29,quest_id=12,group_id=50,deadline_ms=1,terms_hash=string.rep('a',64),
          first_soul=7,first_guid=70,first_generation=1,second_soul=8,second_guid=80,second_generation=1}));return true
      end,
      sidecar_post_async=function(path,body,_,callback)
        if path:find('quest%-evidence$') then
          if body.kind=='uncertain' then
            assert(not released and acks==2);if mode=='release_prepare_fail' then callback(409,'{}');return true end;prepared=true
          else assert(released and body.kind=='fail' and #body.resolution.acknowledgement_ids==2 and body.resolution.release_preparation_id) end
          callback(200,'{}');return true
        end
        if path:find('transition$') then assert(released and body.action=='fail');settled=true;callback(200,'{"state":"failed","version":30}');return true end
        if path:find('intent$') then
          intents=intents+1
          if mode=='unowned' then callback(409,'{}');return true end
          local intent={};for k,v in pairs(body) do intent[k]=v end
          intent.character_guid=body.soul_id*10;intent.generation=1;intent.quest_id=12;intent.group_id=mode=='mismatch' and 51 or 50
          intent.issued_ms=mode=='future' and 102000 or 100500;intent.expires_ms=mode=='expired' and 100000 or 130500
          callback(200,json({intent=intent,command_authorized=mode~='duplicate'}));return true
        end
        assert(path:find('ack$'));acks=acks+1
        if mode=='ack_timeout' then callback(409,'{}') else callback(200,json({acknowledged=true,observed_ms=100500,group_release_authorized=false})) end
        return true
      end}
    assert(loadfile('lua/scripts/15_quest_cancellation.lua'))()
end
setup('ok');tick(5000);assert(#sent==1 and intents==1)
assert(sent[1]:match('^rpg do quest cancel ') and sent[1]:find(trial,1,true))
assert(sent[1]:match('29 7 70 1 12 50 100500 130500$'),'integer protocol and subsecond issue time')
tick(1000);assert(#sent==2 and intents==2 and acks==1)
tick(1000);assert(acks==2 and removed==0)
tick(5000);tick(1000);assert(#sent==2 and intents==2 and acks==2,'finished trial never replays commands')
for _,value in ipairs({'disabled','claimed','unowned','duplicate','mismatch','future','expired','combat','generation'}) do
    setup(value);tick(5000);tick(1000);assert(#sent==0 and removed==0,'blocked '..value)
end
setup('ack_timeout');tick(5000);for i=1,12 do tick(1000) end
assert(#sent==1 and intents==1 and acks==10 and removed==0,'bounded retries never resend cancellation or release group')
setup('ok');tick(5000);AI_MMO.native_sessions.boot_id=trial;tick(1000)
assert(#sent==1 and acks==0 and removed==0,'boot change stops acknowledgement processing')
print('native cancellation bridge identity, ordering, expiry, replay and retained groups: PASS')
setup('release');tick(5000);tick(1000);tick(1000);assert(removed==0,'whole-second clock cannot precede acknowledgement')
now=101;tick(1000);assert(removed==1 and prepared);now=102;tick(1000);assert(settled)
tick(5000);assert(removed==1,'release is not replayed')
setup('release_prepare_fail');tick(5000);now=101;tick(1000);tick(1000);tick(1000)
assert(removed==0 and not settled,'unconfirmed preparation cannot remove group')
print('native cancellation release preparation, observation and settlement ordering: PASS')
