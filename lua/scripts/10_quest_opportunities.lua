-- At most one shared-quest proposal per runtime boot. No consent, invitation,
-- movement, native commands, resource changes or model calls are produced by
-- observation alone. A separately gated adapter may consume the proposal.
local O={done=false,active=false,enabled=os.getenv('LIVING_WORLD_QUEST_OPPORTUNITIES_ENABLED')=='1'}
AI_MMO.quest_opportunities=O
local function uuid()
    local f=io.open('/proc/sys/kernel/random/uuid','r');if not f then return nil end
    local id=f:read('*l');f:close()
    if id and #id==36 and not id:find('[^0-9a-f%-]') then return id end
end
function O.propose(candidate)
    local N,C,P=AI_MMO.native_sessions,AI_MMO.chat_runtime,AI_MMO.quest_pairing
    if not O.enabled or O.done or O.active or not N or not N.ready then return false end
    local fresh=P.revalidate(candidate);if not fresh then return false end
    local members={}
    local ok=pcall(function()
        for _,ref in ipairs({fresh.a,fresh.b}) do
            local p=C.resolve(ref);if not p then error('stale actor') end
            -- Boot readiness does not mean both body registrations have reached
            -- durable storage. Wait without consuming the one-shot proposal.
            if type(N.confirmed)~='function' or not N.confirmed(p) then error('actor registration pending') end
            local soul=AI_MMO.cached_playerbot_soul(p)
            if not N.enrolled(soul) then error('actor not enrolled') end
            members[#members+1]={soul_id=soul,character_guid=p:GetGUIDLow(),generation=N.generation(p),
                team=fresh.rendezvous and p:GetTeam() or nil,
                is_bot=true,in_world=true,map=p:GetMapId(),instance=p:GetInstanceId(),phase=p:GetPhaseMask(),
                x=p:GetX(),y=p:GetY(),z=p:GetZ(),group_id=0,quest_status='incomplete',decision='none'}
        end
    end)
    if not ok then return false end
    local id=uuid();if not id then return false end
    local body={opportunity_id=id,boot_id=N.boot_id,observed_ms=os.time()*1000,quest_id=fresh.quest_id,members=members}
    if fresh.rendezvous then body.rendezvous='quest_objective' end
    O.active=true;O.done=true -- uncertainty must not mint another proposal ID
    local tries=0
    local function send()
        tries=tries+1
        local finished=false
        local function finish(status,response)
            if finished then return end;finished=true
            if status>=200 and status<300 and response and AI_MMO.json_get_string(response,'commitment_id')==id then
                O.active=false;O.commitment_id=id
                print('[ai-mmo] quest_opportunity outcome=proposal_recorded')
                if AI_MMO.quest_commitments then AI_MMO.quest_commitments.begin(body,fresh,response) end
                return
            end
            if tries<3 and os.time()*1000-body.observed_ms<20000 then CreateLuaEvent(send,2000,1)
            else O.active=false;print('[ai-mmo] quest_opportunity outcome=unconfirmed') end
        end
        local invoked,queued=pcall(AI_MMO.sidecar_post_async,'/living-world/native/quest-opportunity',body,nil,finish)
        if not invoked or not queued then finish(0,nil) end
        CreateLuaEvent(function()finish(0,nil)end,5000,1)
    end
    send();return true
end
if O.enabled then
    local cursor=0
    CreateLuaEvent(function()
        local N=AI_MMO.native_sessions
        if O.done or not N or not N.ready then return end
        local players=GetPlayersInWorld() or {};local n=math.min(#players,AI_MMO.chat_runtime.MAX_PLAYERS)
        local remote=os.getenv('LIVING_WORLD_QUEST_RENDEZVOUS_ENABLED')=='1'
        local enrolled={}
        if remote then
            for _=1,math.min(n,AI_MMO.chat_runtime.SCAN_WINDOW) do
                cursor=cursor%n+1
                if N.enrolled(AI_MMO.cached_playerbot_soul(players[cursor])) and #enrolled<50 then enrolled[#enrolled+1]=players[cursor] end
            end
            -- Rendezvous eligibility is cohort-scoped. Do not spend minutes
            -- rotating through unrelated bodies before checking its leader.
            players=enrolled;n=#players
            if n==0 then return end
        end
        -- Examine at most 32 cached mappings each tick. Nearby scans use 12
        -- neighbors; rendezvous must consider the entire capped 50-member
        -- cohort or a selected partner beyond slot 12 can starve forever.
        for i=1,math.min(n,32) do
            cursor=cursor%n+1;local a=players[cursor]
            local soul=AI_MMO.cached_playerbot_soul(a)
            if soul and N.enrolled(soul) then
                local ok,near=pcall(function()return remote and enrolled or a:GetPlayersInRange(60)end)
                if ok and near then for j=1,math.min(#near,remote and 50 or 12) do
                    local candidate=AI_MMO.quest_pairing.inspect(a,near[j],{rendezvous=remote})
                    if candidate and O.propose(candidate) then return end
                end end
            end
        end
    end,5000,0)
end
