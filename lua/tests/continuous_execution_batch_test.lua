-- Run the actual executor: bounded fixed100 throughput, never renewed authority.
local oldEnv,oldTime=os.getenv,os.time
os.getenv=function(k)if k=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED'then return '1'end return oldEnv(k)end
local boot='00000000-0000-4000-8000-000000000001'
local function scenario(flag,duplicates)
    local now,start=1000,1000
    os.time=function()return now end
    local timers,players,byGuid,claimed,issued,commands={},{},{},{},{},{}
    local function uuid(id)return string.format('00000000-0000-4000-8000-%012d',id)end
    for soul=1,112 do
        local p={soul=soul,guid=1000+soul}
        function p:GetGUIDLow()return self.guid end
        function p:IsInWorld()return true end
        function p:IsInCombat()return false end
        function p:IsAlive()return true end
        function p:InBattleground()return false end
        function p:GetGroup()return nil end
        function p:GetMap()return {IsDungeon=function()return false end}end
        function p:Whisper(text,_,receiver)
            assert(receiver==self)
            if text:match('^rpg do quest activity ')then
                assert(not commands[self.soul],'one native dispatch per original lease')
                assert(text=='rpg do quest activity '..uuid(self.soul+100)..' 348 0 1300000')
                commands[self.soul]=now
            end
        end
        players[#players+1]=p;byGuid[p.guid]=p
    end
    function GetPlayersInWorld()return players end
    function CreateLuaEvent(fn)timers[#timers+1]=fn end
    AI_MMO={native_sessions={ready=true,boot_id=boot},
        chat_runtime={actor_kind=function()return 'playerbot'end,generation=function()return 7 end,
            capture=function(p)return {guid=p.guid}end,resolve=function(ref)return byGuid[ref.guid]end},
        is_playerbot_session=function()return true end,cached_playerbot_soul=function(p)return p.soul end,
        soul_progress={enqueue_native_event=function()return true end},
        sidecar_request_async=function(_,_,_,_,done)
            local rows={}
            local function add(soul,fixed)
                rows[#rows+1]='{"soul_id":'..soul..',"character_guid":'..(1000+soul)..
                    ',"actor_generation":7,"expires_at_ms":1300000'..
                    (fixed and ',"fixed_cohort_execution":'..flag or '')..'}'
            end
            local n=0
            for soul=1,100 do if not claimed[soul]then add(soul,true);n=n+1;if n==15 then break end end end
            if duplicates and #rows>5 then rows[#rows]=rows[1]end
            n=0
            for soul=101,112 do if not claimed[soul]then add(soul,false);n=n+1;if n==5 then break end end end
            done(200,'{"boot_id":"'..boot..'","candidates":['..table.concat(rows,',')..'],"bootstrap_candidates":[]}')
            return true
        end,
        sidecar_post_async=function(path,request,_,done)
            assert(path=='/soul/life/quest-executions/claim')
            assert(request.boot_id==boot and request.actor_generation==7 and request.character_guid==1000+request.soul_id)
            assert(not claimed[request.soul_id],'duplicate body may not claim twice')
            claimed[request.soul_id]=true;issued[request.soul_id]=now
            done(200,'{"lease_id":"'..uuid(request.soul_id+100)..'","activity_id":"'..uuid(request.soul_id+300)..
                '","activity_version":1,"adapter":"quest","target_id":348,"expires_at_ms":1300000}')
            return true
        end}
    dofile('lua/scripts/25_production_json.lua')
    dofile('lua/scripts/13_continuous_quest_execution.lua')
    for tick=0,19 do
        now=start+tick*5;timers[1]()
        local cohort,wider=0,0
        for soul,time in pairs(issued)do if time==now then if soul<=100 then cohort=cohort+1 else wider=wider+1 end end end
        assert(wider<=1,'outside-cohort throughput cannot expand')
        if flag=='true'then assert(cohort<=5 and cohort+wider<=6,'native batch must stay bounded')
        else assert(cohort+wider<=1,'legacy or nonboolean flags must retain one slot')end
    end
    local total,all=0,0
    for soul,time in pairs(issued)do
        all=all+1
        assert(commands[soul]==time,'claim must dispatch exactly once without strategy reset')
        assert(time*1000<1300000,'original consent expiry must not be extended')
        if soul<=100 then total=total+1 end
    end
    if flag=='true'then assert(total==100,'all100 independent existing approvals must dispatch within100seconds')
    else assert(all==20,'legacy scheduling must remain bounded at one claim per poll')end
end
scenario('true',false)
scenario('true',true)
scenario('false',false)
scenario('"true"',false)
os.getenv,os.time=oldEnv,oldTime
print('Fixed100 bounded execution throughput and unchanged independent authority PASS')
