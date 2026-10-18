local actualEnv=os.getenv
local bodies={};for i=1,100 do bodies[#bodies+1]=tostring(i) end
os.getenv=function(key)if key=='AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS' then return table.concat(bodies,',') end return actualEnv(key) end
local sends,gameplay,timers=0,0,{}
CreateLuaEvent=function(f)timers[#timers+1]=f end
local row={boot_id='boot',native_generation=3,character_guid=1,start_ms=120000}
local p={ReadSoulNativeTime=function()return {row}end}
GetPlayerByGUID=function(guid)if guid==1 then return p end end
AI_MMO={chat_runtime={generation=function()return 4 end},native_sessions={boot_id='boot'},
    cached_playerbot_soul=function()return 9 end,production_decode=function(raw)return raw end}
local callback
AI_MMO.sidecar_post_async=function(path,data,_,done)
    assert(path=='/soul/life/native-time' and data.soul_id==9 and data.actor_generation==4)
    sends=sends+1;callback=done;return true
end
dofile('lua/scripts/13_native_time.lua')
AI_MMO.native_time.tick();assert(sends==1)
for _=1,25 do AI_MMO.native_time.tick() end;assert(sends==1) -- in-flight bounded
callback(202,{recorded=true});callback(202,{recorded=true});assert(AI_MMO.native_time.accepted==1)
for _=1,25 do AI_MMO.native_time.tick() end;assert(sends==1) -- immutable retry ACK
row={boot_id='boot',native_generation=3,character_guid=1,start_ms=180000}
for _=1,25 do AI_MMO.native_time.tick() end;assert(sends==2)
callback(500,{});assert(AI_MMO.native_time.failures==1)
for _=1,25 do AI_MMO.native_time.tick() end;assert(sends==3) -- only receipt retries
assert(gameplay==0);print('native time export bounds, replay and error cases passed')
