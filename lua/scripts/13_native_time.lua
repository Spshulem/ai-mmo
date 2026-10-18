-- Read-only fixed100 native time export. No models, gameplay, budget or consent.
local T={pending={},ack={},failures=0,accepted=0,cursor=0}
AI_MMO.native_time=T
local bodies,seen={},{}
for token in (os.getenv('AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS') or ''):gmatch('[^,]+') do
    local id=token:match('^%d+$') and tonumber(token)
    if not id or id<1 or id>4294967295 or seen[id] then return end
    bodies[#bodies+1]=id;seen[id]=true
end
if #bodies~=100 then return end
function T.tick()
    local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
    if not C or not N or not N.boot_id or not AI_MMO.sidecar_post_async then return end
    for _=1,4 do
        T.cursor=T.cursor%#bodies+1;local guid=bodies[T.cursor]
        local p=GetPlayerByGUID(guid)
        if p and not T.pending[guid] then
            local soul=AI_MMO.cached_playerbot_soul(p)
            local ok,rows=pcall(function()return p:ReadSoulNativeTime()end)
            if soul and ok and type(rows)=='table' then
                for _,row in ipairs(rows) do
                    local key=tostring(row.boot_id)..':'..tostring(row.native_generation)
                    local ack=T.ack[guid]
                    if row.boot_id==N.boot_id and row.character_guid==guid and type(row.start_ms)=='number' and
                        (not ack or ack.key~=key or ack.start<row.start_ms) then
                        row.soul_id=soul;row.actor_generation=C.generation(p)
                        T.pending[guid]=true;local finished=false
                        local function done(status,raw)
                            if finished then return end;finished=true;T.pending[guid]=nil
                            local parsed,result=pcall(AI_MMO.production_decode,raw)
                            if status==202 and parsed and type(result)=='table' and result.recorded==true then
                                T.ack[guid]={key=key,start=row.start_ms};T.accepted=T.accepted+1
                            else T.failures=T.failures+1 end
                        end
                        local queued,sent=pcall(AI_MMO.sidecar_post_async,'/soul/life/native-time',row,nil,done)
                        if not queued or not sent then done(0,nil) end
                        CreateLuaEvent(function()done(0,nil)end,8000,1)
                        break -- one immutable receipt per actor; retries never replay activity
                    end
                end
            end
        end
    end
end
if type(CreateLuaEvent)=='function' then CreateLuaEvent(function()pcall(T.tick)end,1000,0) end
