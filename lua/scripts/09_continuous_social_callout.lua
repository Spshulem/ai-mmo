-- Bounded, cohort-scoped social greetings and leader coordination proposals
-- during sustained Stage 2 continuous-soul execution. Every candidate still
-- requires independent model choice, one-shot claim, and native witness checks.
local fixedCohortSize=(function(raw)local n=raw:match('^%d+$') and tonumber(raw);return n and n>=1 and n<=100 and n or nil end)(os.getenv('AI_MMO_FIXED_COHORT_SIZE') or '100')
local S={
    whispersDelivered=0,whisperAttempts=0,nextWhisperAt=0,whisperPairTried={},
    saysDelivered=0,sayAttempts=0,nextSayAt=0,sayPairTried={},
    attacksProposed=0,attackCooldown={},
    followsProposed=0,nextFollowAt=0,followCooldown={},
    sequence=0,cursor=0,windowStartedAt=nil,
}
AI_MMO.continuous_social_callout=S
local Chat=AI_MMO.chat_runtime

local cohort={}
local function load_cohort()
    cohort={}
    local raw=os.getenv('AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS') or ''
    local parsed,n,valid={},0,raw~=''
    for term in (raw..','):gmatch('(.-),') do
        local id=term:match('^%d+$') and tonumber(term) or nil
        if not id or id<1 or id>4294967295 or parsed[id] then valid=false;break end
        parsed[id]=true;n=n+1
    end
    if valid and n==fixedCohortSize then cohort=parsed end
end
load_cohort()
S.reload_cohort=load_cohort

function S.enabled()
    return os.getenv('AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED')=='1'
        and os.getenv('AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED')=='1'
        and next(cohort)~=nil
end

local function witnessed_send(b,p,line,channel,context,id)
    if type(context)~='table' then return false end
    if type(AI_MMO.send_witnessed_reply)=='function' then
        return AI_MMO.send_witnessed_reply(b,p,line,channel,context,id)
    end
    local safe=AI_MMO.client_text and AI_MMO.client_text(line) or line
    local ok,accepted,witness=pcall(b.SendSoulDirectedChat,b,p,channel,safe,id,context.snapshot,context.observed_at_ms)
    if not ok or accepted~=true then return false end
    return true,witness
end

local function has_fresh_snapshot(p,now)
    local E=AI_MMO.continuous_quest_execution
    local N=AI_MMO.native_sessions
    if not E or type(E.snapshots)~='table' or not N or type(N.boot_id)~='string'
        or type(AI_MMO.cached_playerbot_soul)~='function' then return true end
    local soul=AI_MMO.cached_playerbot_soul(p)
    local gen=Chat and type(Chat.generation)=='function' and Chat.generation(p) or 0
    local at=soul and E.snapshots[N.boot_id..':'..soul..':'..gen] or nil
    return type(at)=='number' and (now-at)<=90
end

local function idle_cohort_bot(p)
    if not p or not AI_MMO.is_playerbot_session(p) then return false end
    local ok,res=pcall(function()
        return p:IsInWorld() and cohort[p:GetGUIDLow()]==true and p:IsAlive()
            and not p:IsInCombat() and not p:InBattleground()
    end)
    return ok and res==true
end

local function group_leader(group)
    if not group or type(group.GetMembers)~='function' or type(group.IsLeader)~='function' then return nil end
    local ok,members=pcall(group.GetMembers,group)
    if not ok or type(members)~='table' then return nil end
    for _,m in ipairs(members) do
        local isLead=false
        pcall(function()isLead=m and m:IsInWorld() and group:IsLeader(m:GetGUID())end)
        if isLead then return m end
    end
    return nil
end

local function try_wsg_attack(players,now)
    local Coord=AI_MMO.playerbot_coordination
    if not Coord or type(Coord.propose_to_bot)~='function' or S.attacksProposed>=24 then return false end
    local pvpActive=AI_MMO.soul_pvp and AI_MMO.soul_pvp.active or nil
    for pass=1,2 do
        for _,bot in ipairs(players) do
            local ok,proposed=pcall(function()
                local id=bot:GetGUIDLow()
                if not cohort[id] or not AI_MMO.is_playerbot_session(bot) then return false end
                local inPvpJob=pvpActive and pvpActive[id] and pvpActive[id].entered==true
                if (pass==1 and not inPvpJob) or (pass==2 and inPvpJob) then return false end
                if (S.attackCooldown[id] or 0)>now or not bot:IsInWorld() or not bot:IsAlive()
                    or not bot:InBattleground() or bot:GetMapId()~=489
                    or type(bot.ReadSoulCoordinationContext)~='function' then return false end
                local leader=group_leader(bot:GetGroup())
                if not leader or leader:GetGUIDLow()==id or not leader:IsAlive()
                    or leader:GetMapId()~=489 or leader:GetInstanceId()~=bot:GetInstanceId() then return false end
                local okCtx,snap,obs,scoped=pcall(bot.ReadSoulCoordinationContext,bot,leader,'do attack my target')
                if not okCtx or scoped==false or type(snap)~='string' or snap=='' or type(obs)~='number' then return false end
                if not Coord.propose_to_bot(bot,leader,'battleground','attack my target') then return false end
                S.attackCooldown[id]=now+90
                S.attacksProposed=S.attacksProposed+1
                return true
            end)
            if ok and proposed then return true end
        end
    end
    return false
end

local function try_whisper(players,now)
    local Auth=AI_MMO.soul_authority
    if not Auth or type(Auth.handle)~='function' or not Chat
        or S.whispersDelivered>=1 or S.whisperAttempts>=24 or now<S.nextWhisperAt then return false end
    local total=math.min(#players,3200)
    local candidates={}
    for i=1,total do
        local p=players[i]
        if idle_cohort_bot(p) then candidates[#candidates+1]=p end
        if #candidates>=100 then break end
    end
    for i=1,#candidates do
        local sender=candidates[i]
        for j=1,#candidates do
            local receiver=candidates[j]
            if sender~=receiver then
                local ok,started=pcall(function()
                    local pairKey=tostring(sender:GetGUIDLow())..':'..tostring(receiver:GetGUIDLow())
                    if S.whisperPairTried[pairKey] or not has_fresh_snapshot(receiver,now) then return false end
                    if sender:GetTeam()~=receiver:GetTeam() or not Auth.enabled(receiver)
                        or type(receiver.ReadSoulDirectedChatContext)~='function'
                        or type(receiver.SendSoulDirectedChat)~='function' then return false end
                    local ctx=receiver:ReadSoulDirectedChatContext(sender,'whisper')
                    if type(ctx)~='table' or type(ctx.snapshot)~='string' then return false end
                    S.whisperPairTried[pairKey]=true
                    S.sequence=S.sequence+1
                    S.whisperAttempts=S.whisperAttempts+1
                    S.nextWhisperAt=now+180
                    local id=string.format('%08x-%04x-4002-8000-%012x',now%0x100000000,S.sequence%0x10000,receiver:GetGUIDLow())
                    if Chat.attend then Chat.attend(sender,45);Chat.attend(receiver,120) end
                    return Auth.handle(sender,receiver,'hey there, hope your travels are going well out here.','whisper',id,
                        function(b,p,line,context,decisionId)
                            local delivered,witness=witnessed_send(b,p,line,'whisper',context,decisionId)
                            if delivered and type(witness)=='table' then S.whispersDelivered=S.whispersDelivered+1 end
                            return delivered,witness
                        end)
                end)
                if ok and started then return true end
            end
        end
    end
    return false
end

local function try_say(players,now)
    local Auth=AI_MMO.soul_authority
    if not Auth or type(Auth.handle)~='function' or not Chat
        or S.saysDelivered>=1 or S.sayAttempts>=24 or now<S.nextSayAt then return false end
    local total=math.min(#players,3200)
    local candidates={}
    for i=1,total do
        local p=players[i]
        if idle_cohort_bot(p) then
            local still=false
            pcall(function()still=not p:IsMoving()end)
            if still then candidates[#candidates+1]=p end
        end
        if #candidates>=100 then break end
    end
    for pass=1,2 do
        for i=1,#candidates do
            local sender=candidates[i]
            for j=1,#candidates do
                local receiver=candidates[j]
                if sender~=receiver then
                    local ok,started=pcall(function()
                        local pairKey=tostring(sender:GetGUIDLow())..':'..tostring(receiver:GetGUIDLow())
                        if S.sayPairTried[pairKey] or not has_fresh_snapshot(receiver,now) then return false end
                        if sender:GetTeam()~=receiver:GetTeam() or not Auth.enabled(receiver)
                            or type(sender.SelectSoulChatPeer)~='function'
                            or type(receiver.ReadSoulDirectedChatContext)~='function'
                            or type(receiver.SendSoulDirectedChat)~='function' then return false end
                        if not Chat.near(sender,receiver,22) then return false end
                        if pass==1 and Chat.near(sender,receiver,15) then return false end
                        if sender:SelectSoulChatPeer(receiver)~=true then return false end
                        local ctx=receiver:ReadSoulDirectedChatContext(sender,'say')
                        if type(ctx)~='table' or type(ctx.snapshot)~='string' then return false end
                        S.sayPairTried[pairKey]=true
                        S.sequence=S.sequence+1
                        S.sayAttempts=S.sayAttempts+1
                        S.nextSayAt=now+120
                        local id=string.format('%08x-%04x-4003-8000-%012x',now%0x100000000,S.sequence%0x10000,receiver:GetGUIDLow())
                        if Chat.attend then Chat.attend(sender,45);Chat.attend(receiver,120) end
                        return Auth.handle(sender,receiver,'good to see a friendly face out here, safe travels.','say',id,
                            function(b,p,line,context,decisionId)
                                local delivered,witness=witnessed_send(b,p,line,'say',context,decisionId)
                                if delivered and type(witness)=='table' then S.saysDelivered=S.saysDelivered+1 end
                                return delivered,witness
                            end)
                    end)
                    if ok and started then return true end
                end
            end
        end
    end
    return false
end

local function try_follow(players,now)
    local Coord=AI_MMO.playerbot_coordination
    if not Coord or type(Coord.propose_to_bot)~='function'
        or S.followsProposed>=8 or now<S.nextFollowAt then return false end
    local total=math.min(#players,3200)
    for i=1,total do
        local bot=players[i]
        local ok,proposed=pcall(function()
            local id=bot:GetGUIDLow()
            if not cohort[id] or not AI_MMO.is_playerbot_session(bot) or not bot:IsInWorld()
                or (S.followCooldown[id] or 0)>now
                or not bot:IsAlive() or bot:IsInCombat() or bot:InBattleground()
                or type(bot.ReadSoulCoordinationContext)~='function' then return false end
            local leader=group_leader(bot:GetGroup())
            if not leader or leader:GetGUIDLow()==id or not leader:IsAlive()
                or leader:GetMapId()~=bot:GetMapId() or leader:GetInstanceId()~=bot:GetInstanceId() then return false end
            local dist=bot:GetDistance(leader)
            if type(dist)~='number' or dist<12 or dist>45 then return false end
            local okCtx,snap,obs,scoped=pcall(bot.ReadSoulCoordinationContext,bot,leader,'do follow')
            if not okCtx or scoped==false or type(snap)~='string' or snap=='' or type(obs)~='number' then return false end
            if not Coord.propose_to_bot(bot,leader,'party','follow me') then return false end
            S.followCooldown[id]=now+600
            S.nextFollowAt=now+180
            S.followsProposed=S.followsProposed+1
            return true
        end)
        if ok and proposed then return true end
    end
    return false
end

function S.tick(players,now)
    if not S.enabled() or (AI_MMO.HTTP_INFLIGHT or 0)>=6 then return nil end
    local N=AI_MMO.native_sessions
    if not N or not N.ready then return nil end
    if not S.windowStartedAt or now-S.windowStartedAt>=86400 then
        S.windowStartedAt=now
        S.whispersDelivered,S.whisperAttempts,S.whisperPairTried=0,0,{}
        S.saysDelivered,S.sayAttempts,S.sayPairTried=0,0,{}
        S.attacksProposed,S.followsProposed=0,0
    end
    if try_wsg_attack(players,now) then return 'wsg_attack' end
    if try_whisper(players,now) then return 'whisper' end
    if try_say(players,now) then return 'say' end
    if try_follow(players,now) then return 'follow' end
    return nil
end

if os.getenv('AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED')=='1' then
    local nextTick=0
    local function drive()
        local now=os.time()
        if now<nextTick then return end
        nextTick=now+15
        S.tick(GetPlayersInWorld() or {},now)
    end
    CreateLuaEvent(drive,5000,0)
    if type(RegisterServerEvent)=='function' then RegisterServerEvent(13,function()pcall(drive)end) end
    print('[ai-mmo] continuous_social_callout loaded; stage2_gated=true')
end
