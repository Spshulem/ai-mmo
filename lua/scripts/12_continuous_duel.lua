-- Two independent plans, one consumed pair, two native actor receipts.
local fixedCohortSize=(function(raw)local n=raw:match('^%d+$') and tonumber(raw);return n and n>=1 and n<=100 and n or nil end)(os.getenv('AI_MMO_FIXED_COHORT_SIZE') or '100')
local D={pending={},active={},attempted={},nextPoll=0}
AI_MMO.continuous_duel=D
local selected,count={},0
for token in (os.getenv('AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS') or ''):gmatch('[^,]+') do
    local guid=tonumber(token)
    if not guid or guid<1 or guid>4294967295 or guid~=math.floor(guid) or selected[guid] then count=-1000;break end
    selected[guid]=true;count=count+1
end
local function enabled()return fixedCohortSize~=nil and count==fixedCohortSize and os.getenv('AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED')=='1'
    and os.getenv('AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED')=='1' end
local function uuid(v)return type(v)=='string' and v:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$')~=nil end
local function same(a,b,keys)
    if type(a)~='table' or type(b)~='table' then return false end
    for _,key in ipairs(keys) do if a[key]~=b[key] then return false end end
    return true
end
local observationKeys={'boot_id','soul_id','character_guid','actor_generation','native_generation','peer_soul_id',
    'peer_character_guid','peer_actor_generation','peer_native_generation','map_id','actor_phase_mask','peer_phase_mask'}
local bindingKeys={'pairId','leaseId','peerLeaseId','bootId','soulId','peerSoulId','activityId','activityVersion',
    'characterGuid','peerCharacterGuid','actorGeneration','peerActorGeneration','nativeGeneration','peerNativeGeneration',
    'mapId','actorPhaseMask','peerPhaseMask','issuedAtMs','expiresAtMs'}
function D.observe(actor,peer,soul,peerSoul,boot)
    local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
    if not enabled() or not C or not N or N.boot_id~=boot or not actor or not peer or soul==peerSoul
        or not selected[actor:GetGUIDLow()] or not selected[peer:GetGUIDLow()]
        or AI_MMO.cached_playerbot_soul(actor)~=soul or AI_MMO.cached_playerbot_soul(peer)~=peerSoul then return end
    local ok,row=pcall(function()return actor:ReadSoulDuelObservation(peer)end)
    if not ok or type(row)~='table' or row.execution_available~=true or row.outdoor_solo_bot_pair~=true
        or row.evidence_source~='native_duel_peer' or row.character_guid~=actor:GetGUIDLow()
        or row.peer_character_guid~=peer:GetGUIDLow() then return end
    row.boot_id=boot;row.soul_id=soul;row.peer_soul_id=peerSoul
    row.actor_generation=C.generation(actor);row.peer_actor_generation=C.generation(peer);row.observed_at_ms=os.time()*1000
    return row
end
function D.opportunities(actor,soul,boot)
    local result={}
    if not enabled() or not actor or not selected[actor:GetGUIDLow()] then return result end
    local ok,peers=pcall(function()return actor:GetPlayersInRange(15)end)
    if not ok or type(peers)~='table' then return result end
    -- Enumerating nearby objects is not sampling them: never read a native
    -- observation or hydrate a soul mapping outside the exact selected cohort.
    table.sort(peers,function(a,b)return a:GetGUIDLow()<b:GetGUIDLow()end)
    for index=1,math.min(#peers,20) do
        local peer=peers[index]
        if peer~=actor and selected[peer:GetGUIDLow()] then
            local peerSoul=AI_MMO.cached_playerbot_soul(peer)
            if peerSoul then
                local row=D.observe(actor,peer,soul,peerSoul,boot)
                if row then result[#result+1]=row;if #result>=4 then break end end
            elseif type(AI_MMO.find_playerbot_soul_async)=='function' then
                -- The mapping helper captures/resolves; this callback retains
                -- no Player and performs no dispatch or consent inference.
                pcall(AI_MMO.find_playerbot_soul_async,peer,function()end)
            end
        end
    end
    return result
end
local function resolve(ref,soul,generation,boot)
    local C,N=AI_MMO.chat_runtime,AI_MMO.native_sessions
    if not C or not N or N.boot_id~=boot then return end
    local actor=C.resolve(ref)
    if actor and selected[actor:GetGUIDLow()] and C.generation(actor)==generation
        and AI_MMO.cached_playerbot_soul(actor)==soul then return actor end
end
function D.claim(actor,peer,soul,peerSoul,boot)
    local C=AI_MMO.chat_runtime
    local a,b=D.observe(actor,peer,soul,peerSoul,boot),D.observe(peer,actor,peerSoul,soul,boot)
    if not a or not b or not C then return false end
    if a.soul_id>b.soul_id then a,b=b,a;actor,peer=peer,actor;soul,peerSoul=peerSoul,soul end
    local refs={C.capture(actor),C.capture(peer)}
    if not refs[1] or not refs[2] or D.pending[a.character_guid] or D.pending[b.character_guid] then return false end
    for _,active in pairs(D.active) do
        for _,binding in ipairs(active.bindings) do if binding.characterGuid==a.character_guid or binding.characterGuid==b.character_guid then return false end end
    end
    local origins={a,b};D.pending[a.character_guid]=true;D.pending[b.character_guid]=true;local finished=false
    local function claimed(status,raw)
        if finished then return end;finished=true;D.pending[a.character_guid]=nil;D.pending[b.character_guid]=nil
        local ok,pair=pcall(AI_MMO.production_decode,raw)
        if status~=200 or not ok or type(pair)~='table' or not uuid(pair.pair_id) or D.attempted[pair.pair_id]
            or type(pair.bindings)~='table' or #pair.bindings~=2 then return end
        for i=1,2 do
            local binding,o=pair.bindings[i],origins[i]
            if type(binding)~='table' or not uuid(binding.leaseId) or not uuid(binding.peerLeaseId) or not uuid(binding.activityId)
                or binding.pairId~=pair.pair_id or binding.bootId~=boot or binding.soulId~=o.soul_id or binding.peerSoulId~=o.peer_soul_id
                or binding.characterGuid~=o.character_guid or binding.peerCharacterGuid~=o.peer_character_guid
                or binding.actorGeneration~=o.actor_generation or binding.peerActorGeneration~=o.peer_actor_generation
                or binding.nativeGeneration~=o.native_generation or binding.peerNativeGeneration~=o.peer_native_generation
                or binding.mapId~=o.map_id or binding.actorPhaseMask~=o.actor_phase_mask or binding.peerPhaseMask~=o.peer_phase_mask
                or type(binding.activityVersion)~='number' or binding.activityVersion<1 or binding.activityVersion~=math.floor(binding.activityVersion)
                or type(binding.expiresAtMs)~='number' or binding.expiresAtMs~=math.floor(binding.expiresAtMs)
                or binding.expiresAtMs<=os.time()*1000 or binding.expiresAtMs>os.time()*1000+121000 then return end
        end
        if pair.bindings[1].leaseId==pair.bindings[2].leaseId or pair.bindings[1].activityId==pair.bindings[2].activityId
            or pair.bindings[1].peerLeaseId~=pair.bindings[2].leaseId or pair.bindings[2].peerLeaseId~=pair.bindings[1].leaseId
            or pair.bindings[1].expiresAtMs~=pair.bindings[2].expiresAtMs then return end
        D.attempted[pair.pair_id]=true
        local x,y=resolve(refs[1],a.soul_id,a.actor_generation,boot),resolve(refs[2],b.soul_id,b.actor_generation,boot)
        local fresh={D.observe(x,y,a.soul_id,b.soul_id,boot),D.observe(y,x,b.soul_id,a.soul_id,boot)}
        if not same(a,fresh[1],observationKeys) or not same(b,fresh[2],observationKeys) then return end
        local dispatched=false
        local function authorized(status,raw)
            if dispatched then return end;dispatched=true
            local ok,ack=pcall(AI_MMO.production_decode,raw)
            if status~=200 or not ok or type(ack)~='table' or ack.pair_id~=pair.pair_id or type(ack.bindings)~='table' or #ack.bindings~=2 then return end
            for i=1,2 do if not same(pair.bindings[i],ack.bindings[i],bindingKeys) then return end end
            local current=resolve(refs[1],a.soul_id,a.actor_generation,boot)
            local other=resolve(refs[2],b.soul_id,b.actor_generation,boot)
            if not same(a,D.observe(current,other,a.soul_id,b.soul_id,boot),observationKeys)
                or not same(b,D.observe(other,current,b.soul_id,a.soul_id,boot),observationKeys) then return end
            local binding=pair.bindings[1]
            -- Admission consumes both leases; false/timeout can never replay.
            local sent,result=pcall(function()return current:ExecuteSoulDuelPair(other,pair.pair_id,binding.leaseId,binding.peerLeaseId,
                boot,binding.nativeGeneration,binding.peerNativeGeneration,binding.expiresAtMs,binding.mapId,binding.actorPhaseMask,binding.peerPhaseMask)end)
            pair.refs=refs;pair.boot=boot;pair.queued={};pair.admitted=sent and result==true;D.active[pair.pair_id]=pair
        end
        local ok,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/duel-pairs/dispatch',
            {boot_id=boot,pair_id=pair.pair_id,observations=fresh},nil,authorized)
        if not ok or not queued then authorized(0,nil) end
        CreateLuaEvent(function()authorized(0,nil)end,8000,1)
    end
    local ok,queued=pcall(AI_MMO.sidecar_post_async,'/soul/life/duel-pairs/claim',
        {boot_id=boot,observations=origins},nil,claimed)
    if not ok or not queued then claimed(0,nil) end
    CreateLuaEvent(function()claimed(0,nil)end,8000,1)
    return true
end
local function poll()
    local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
    if D.pollPending or not enabled() or not N or not N.ready or not C then return end
    local boot=N.boot_id;D.pollPending=true;local finished=false
    local function done(status,raw)
        if finished then return end;finished=true;D.pollPending=false
        local ok,result=pcall(AI_MMO.production_decode,raw)
        if status~=200 or not ok or type(result)~='table' or result.boot_id~=boot or N.boot_id~=boot
            or type(result.candidates)~='table' or #result.candidates>10 or type(result.revocations)~='table' or #result.revocations>20 then return end
        for _,row in ipairs(result.revocations) do
            if selected[row.character_guid] then
                local actor=GetPlayerByGUID(row.character_guid)
                if actor and C.generation(actor)==row.actor_generation and AI_MMO.cached_playerbot_soul(actor)==row.soul_id then
                    pcall(function()actor:RevokeSoulDuel(row.lease_id,row.native_generation)end)
                end
            end
        end
        for _,row in ipairs(result.candidates) do
            if selected[row.character_guid] and selected[row.peer_character_guid] then
                local actor,peer=GetPlayerByGUID(row.character_guid),GetPlayerByGUID(row.peer_character_guid)
                if actor and peer and C.generation(actor)==row.actor_generation and C.generation(peer)==row.peer_actor_generation
                    and D.claim(actor,peer,row.soul_id,row.peer_soul_id,boot) then break end
            end
        end
    end
    local ok,queued=pcall(AI_MMO.sidecar_get_async,'/soul/life/duel-pairs/candidates?boot_id='..boot,nil,done)
    if not ok or not queued then done(0,nil) end
    CreateLuaEvent(function()done(0,nil)end,8000,1)
end
function D.drive()
    local R=AI_MMO.soul_progress
    for id,pair in pairs(D.active) do
        local actors,receipts={},{}
        for i=1,2 do
            local b=pair.bindings[i];actors[i]=resolve(pair.refs[i],b.soulId,b.actorGeneration,pair.boot)
            if actors[i] then local ok,r=pcall(function()return actors[i]:ReadSoulDuelReceipt(b.leaseId)end)
                if ok and type(r)=='table' and r.lease_id==b.leaseId and r.peer_lease_id==b.peerLeaseId and r.pair_id==id
                    and r.boot_id==pair.boot and r.native_generation==b.nativeGeneration and r.peer_native_generation==b.peerNativeGeneration
                    and r.character_guid==b.characterGuid and r.peer_character_guid==b.peerCharacterGuid then receipts[i]=r end end
        end
        local a,b=receipts[1],receipts[2]
        if R and a and b and same(a,b,{'phase','reason','requested_at_ms','started_at_ms','ended_at_ms','arbiter_guid','end_type','winner_character_guid','native_damage_finish'})
            and type(a.ended_at_ms)=='number' and a.ended_at_ms>0 and (a.phase=='completed' or a.phase=='failed') then
            for i=1,2 do if not pair.queued[i] then
                local binding=pair.bindings[i]
                pair.queued[i]=R.enqueue_native_event(actors[i],binding.soulId,a.phase=='completed' and 'duel.completed' or 'duel.failed',
                    'continuous-duel:'..binding.leaseId..':terminal',{execution_lease_id=binding.leaseId,activity_id=binding.activityId,
                    activity_version=binding.activityVersion,duel_receipt=receipts[i],peer_duel_receipt=receipts[3-i],available_adapters={}},a.ended_at_ms)
            end end
            if pair.queued[1] and pair.queued[2] then D.active[id]=nil end
        elseif not AI_MMO.native_sessions or AI_MMO.native_sessions.boot_id~=pair.boot or os.time()*1000>=pair.bindings[1].expiresAtMs+30000 then
            D.active[id]=nil -- Durable reconciliation, not invented execution failure or win.
        end
    end
    if os.time()>=D.nextPoll then D.nextPoll=os.time()+2;poll() end
end
