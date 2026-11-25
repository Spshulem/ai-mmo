local mode,timers,calls='old',{},{ }
os.getenv=function()return '1' end
function CreateLuaEvent(fn,ms)if ms==5000 then timers[#timers+1]=fn end end
local a={GetGUIDLow=function()return 70 end}
local b={GetGUIDLow=function()return 80 end}
function GetPlayersInWorld()return {a,b}end
local boot='11111111-1111-4111-8111-111111111111'
local old='22222222-2222-4222-8222-222222222222'
local function setup(value)
    mode=value;timers={};calls={}
    AI_MMO={native_sessions={ready=true,boot_id=boot,enrolled=function()return true end},
        chat_runtime={MAX_PLAYERS=3200,SCAN_WINDOW=1200,capture=function(p)return p end},cached_playerbot_soul=function(p)return p==a and 7 or 8 end,
        json_get_string=function(text,key)return text:match('"'..key..'":"([^"]+)"')end,
        quest_execution={begin=function(input,candidate,hash,version,deadline,opts)
            calls[#calls+1]={input=input,options=opts};assert(opts.observation_only and opts.group_id==50);return true
        end},
        sidecar_request_async=function(method,path,_,_,callback)
            assert(method=='GET' and path:find('quest%-recovery'))
            local source=mode=='same' and boot or old
            local command=mode=='command' and 'true' or 'false'
            callback(200,'{"available":true,"observation_only":true,"command_authorized":'..command..',"boot_id":"'..boot..'","source_boot_id":"'..source..'","commitment_id":"'..old..'","terms_hash":"'..string.rep('a',64)..'","version":4,"deadline_ms":1,"quest_id":12,"group_id":50,"first_guid":70,"second_guid":80,"first_soul":7,"second_soul":8,"first_generation":3,"second_generation":3}')
            return true
        end}
    assert(loadfile('lua/scripts/13_quest_recovery.lua'))()
end
setup('old');timers[1]();assert(#calls==1);timers[1]();assert(#calls==1,'bounded one recovery per boot')
setup('same');timers[1]();assert(#calls==0,'do not race current-boot command adapter')
setup('command');timers[1]();assert(#calls==0,'recovery never accepts command authority')
print('native observation recovery: PASS')
