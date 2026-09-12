-- Resume observation of one existing reservation. Never dispatch or rearm work.
if os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1' then return end
local busy,done,cursor=false,false,0
local function number(text,key)return tonumber((text or ''):match('"'..key..'"%s*:%s*(%d+)'))end
CreateLuaEvent(function()
    local N,C,E=AI_MMO.native_sessions,AI_MMO.chat_runtime,AI_MMO.quest_execution
    if busy or done or not N or not N.ready or not E or E.done then return end
    local players=GetPlayersInWorld() or {};local n=math.min(#players,AI_MMO.chat_runtime.MAX_PLAYERS)
    for i=1,math.min(n,32) do
        cursor=cursor%n+1;local p=players[cursor]
        local soul=AI_MMO.cached_playerbot_soul(p)
        if soul and N.enrolled(soul) then
            busy=true;local finished=false
            local function finish(status,body)
                if finished then return end;finished=true;busy=false
                if status~=200 or not (body or ''):match('"available"%s*:%s*true')
                    or not body:match('"observation_only"%s*:%s*true') or not body:match('"command_authorized"%s*:%s*false') then return end
                local boot=AI_MMO.json_get_string(body,'boot_id')
                if boot~=N.boot_id then return end
                if body:match('"abandonment_authorized"%s*:%s*true') then return end
                -- Let the original adapter finish its own current-boot work.
                if AI_MMO.json_get_string(body,'source_boot_id')==boot then return end
                local first,second=number(body,'first_guid'),number(body,'second_guid')
                local a,b
                for _,actor in ipairs(GetPlayersInWorld() or {}) do
                    if actor:GetGUIDLow()==first then a=actor elseif actor:GetGUIDLow()==second then b=actor end
                end
                if not a or not b then return end
                local id=AI_MMO.json_get_string(body,'commitment_id')
                local hash=AI_MMO.json_get_string(body,'terms_hash')
                local version,deadline=number(body,'version'),number(body,'deadline_ms')
                if not id or not hash or not version or not deadline then return end
                local input={opportunity_id=id,boot_id=boot,quest_id=number(body,'quest_id'),members={
                    {soul_id=number(body,'first_soul'),character_guid=first,generation=number(body,'first_generation')},
                    {soul_id=number(body,'second_soul'),character_guid=second,generation=number(body,'second_generation')}}}
                input.rendezvous=AI_MMO.json_get_string(body,'rendezvous')
                -- This read grants no command authority. The separate resume
                -- transition must commit a fresh, nonduplicate authorization.
                local resume=os.getenv('LIVING_WORLD_QUEST_RESUME_TRIAL_ID')==id and number(body,'deadline_ms')>os.time()*1000
                done=E.begin(input,{a=C.capture(a),b=C.capture(b)},hash,version,deadline,
                    {observation_only=not resume,resume=resume,group_id=number(body,'group_id')})==true
            end
            local ok,queued=pcall(AI_MMO.sidecar_request_async,'GET','/living-world/native/quest-recovery?boot_id='..N.boot_id..'&soul_id='..soul,nil,nil,finish)
            if not ok or not queued then finish(0,nil) end
            CreateLuaEvent(function()finish(0,nil)end,10000,1)
            return
        end
    end
end,5000,0)
