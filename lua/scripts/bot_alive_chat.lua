-- Bounded public chatter for mapped Playerbots. The deterministic world owns
-- eligibility and delivery; the sidecar composes one profile-grounded line.
local Chat = AI_MMO.chat_runtime
local INFLIGHT, NEXT_GLOBAL = false, 0
local NEXT_BOT = {}
local ReplyTo
local pendingHuman, humanTimer = nil, false

local function Players()
    local all = GetPlayersInWorld and GetPlayersInWorld() or {}
    local bounded = {}
    for i=1,math.min(#all,Chat.MAX_PLAYERS) do bounded[#bounded+1]=all[i] end
    return bounded
end

local function IsMappedBot(player)
    return AI_MMO.is_playerbot_session(player) and AI_MMO.cached_playerbot_soul(player) ~= nil
end

local function IsInWorld(unit)
    if not unit or not unit.IsInWorld then return false end
    local ok, value = pcall(function() return unit:IsInWorld() end)
    return ok and value == true
end

local function RealPlayerCount(players)
    local count = 0
    for _, player in ipairs(players or {}) do
        if IsInWorld(player) and not AI_MMO.is_playerbot_session(player) then count = count + 1 end
    end
    return count
end

local function CanSpeak(bot, source)
    if Chat.attending and Chat.attending(bot) then return false end
    local nextAt=NEXT_BOT[bot:GetGUIDLow()] or 0
    if os.time()>=nextAt then return true end
    -- A -> B -> A needs no third bystander. Only the live original speaker
    -- may take this one return turn; ambient and unrelated replies stay limited.
    return source and source.depth==1 and not source.return_used and source.root_speaker
        and source.root_speaker.guid==bot:GetGUIDLow() and Chat.resolve(source.root_speaker)
        and os.time()>=nextAt-300+40
end

local function ComposeAndDeliver(bot, humans, hint, source, offerGroup)
    if not IsInWorld(bot) or not Chat.shares(bot,bot) or INFLIGHT or os.time()<NEXT_GLOBAL or not CanSpeak(bot,source) then return end
    local soulId = AI_MMO.cached_playerbot_soul(bot)
    if not soulId then return end
    if source then source.return_used=true end
    local botRef, scope = Chat.capture(bot), Chat.scope(bot)
    local auditSafe=humans==0 and Chat.audit_safe and Chat.audit_safe(bot) and
        (not source or source.audit_safe==true)
    INFLIGHT, NEXT_GLOBAL = true, os.time()+22
    NEXT_BOT[botRef.guid]=os.time()+300
    local zoneId = 0
    pcall(function() zoneId = bot:GetZoneId() or 0 end)
    local activity
    if AI_MMO.soul_progress and AI_MMO.soul_progress.describe then
        local ok,value=pcall(AI_MMO.soul_progress.describe,bot)
        if ok and type(value)=='string' and #value<=800 then activity=value end
    end
    AI_MMO.sidecar_post_async("/playerbot/chat", {
        soul_id = soulId, character_guid = bot:GetGUIDLow(), char_name = bot:GetName(),
        char_race = bot:GetRace(), char_class = bot:GetClass(), char_level = bot:GetLevel(),
        channel = "general", original_msg = source and source.text or "", hint = hint or "", zone_id = zoneId,
        context_lines = Chat.context(bot), offer_group = offerGroup == true,
        activity_context = activity,
        humans_online = humans, overnight_simulation = AI_MMO.ENABLE_PLAYERBOT_OVERNIGHT_CHAT,
    }, nil, function(status, response)
        INFLIGHT = false
        local bot = Chat.resolve(botRef)
        -- Metadata only: never log generated text or the response body.
        if status < 200 or status >= 300 or not response then
            local reason = response and AI_MMO.json_get_string(response,'reason') or nil
            local safeReasons = {no_humans=true,global_cooldown=true,zone_cooldown=true,soul_cooldown=true,delivery_pending=true,duplicate=true}
            print(string.format('[ai-mmo] public chat outcome=http_unavailable status=%d reason=%s',status,
                safeReasons[reason] and reason or 'unknown'))
            return
        end
        local deliveryId = AI_MMO.json_get_string(response, "delivery_id")
        local function cancel(attempt)
            if not deliveryId then return end
            AI_MMO.sidecar_post_async('/playerbot/chat-cancel',{delivery_id=deliveryId},nil,function(code)
                if (code<200 or code>=300) and attempt<2 then
                    CreateLuaEvent(function() cancel(attempt+1) end,1000,1)
                end
            end)
        end
        if not bot or (Chat.attending and Chat.attending(bot)) or Chat.scope(bot)~=scope or not Chat.shares(bot,bot) then
            cancel(1)
            print('[ai-mmo] public chat outcome=actor_changed')
            return
        end
        if source and (os.time()-source.at>180 or not Chat.resolve(source.speaker) or not Chat.shares(bot,Chat.resolve(source.speaker))) then cancel(1); return end
        if offerGroup and bot:GetGroup() then cancel(1); return end
        local line = AI_MMO.json_get_string(response, "say")
        if not line or line == "" or not deliveryId then
            cancel(1)
            print('[ai-mmo] public chat outcome=invalid_response')
            return
        end
        line = AI_MMO.client_text(line)
        local invoked, delivered = pcall(function() return bot:SendChatMessageToChannel(1, line) end)
        if invoked and delivered == true then
            AI_MMO.sidecar_post_async("/playerbot/chat-delivery", {
                delivery_id = deliveryId,
            }, nil, function() end)
            local listeners=Players()
            local event=Chat.observe(bot,line,listeners,true,source and source.depth+1 or 0)
            event.delivery_id=deliveryId
            event.root_delivery_id=source and (source.root_delivery_id or source.delivery_id) or deliveryId
            event.audit_safe=auditSafe==true and RealPlayerCount(listeners)==0
            if AI_MMO.community_audit then
                local ok=pcall(AI_MMO.community_audit.record,{
                    delivery_id=deliveryId,root_id=event.root_delivery_id,parent_id=source and source.delivery_id or '',
                    actor=botRef.guid,depth=event.depth,scope=scope,text=line,at=os.time(),
                    safe=event.audit_safe,offer=offerGroup==true})
                if not ok then print('[ai-mmo] community_audit outcome=write_failed') end
            end
            event.root_speaker=source and (source.root_speaker or source.speaker) or event.speaker
            if offerGroup then Chat.offer(bot,listeners,'general') end
            print(string.format('[ai-mmo] contextual public delivery bot=%d depth=%d offer=%s',botRef.guid,event.depth,tostring(offerGroup==true)))
            if Chat.may_reply(event.depth) then
                CreateLuaEvent(function() ReplyTo(event) end,23000,1)
            end
        else
            cancel(1)
            print('[ai-mmo] public chat outcome=native_rejected')
        end
    end)
end

ReplyTo = function(event, attempt)
    if not event or not Chat.may_reply(event.depth) then return end
    local function skipped(reason, mapped, audience, shared)
        -- Fixed reason vocabulary and counts only; no actor names or chat text.
        print(string.format('[ai-mmo] public reply skipped reason=%s depth=%d mapped=%d audience=%d shared=%d',
            reason,event.depth,mapped or 0,audience or 0,shared or 0))
    end
    if os.time()-event.at>180 then skipped('expired'); return end
    attempt=attempt or 0
    if INFLIGHT or os.time()<NEXT_GLOBAL then
        if attempt<2 then
            local delay=math.max(1000,(NEXT_GLOBAL-os.time()+1)*1000)
            CreateLuaEvent(function() ReplyTo(event,attempt+1) end,delay,1)
        else
            skipped('busy')
        end
        return
    end
    local speaker=Chat.resolve(event.speaker)
    if not speaker then skipped('speaker_unavailable'); return end
    local players=Players()
    local humans=RealPlayerCount(players)
    if humans==0 and not AI_MMO.ENABLE_PLAYERBOT_OVERNIGHT_CHAT then skipped('overnight_disabled'); return end
    local mapped,audience,shared=0,0,0
    for _,bot in ipairs(players) do
        if bot:GetGUIDLow()~=event.speaker.guid and IsMappedBot(bot) then
            mapped=mapped+1
            if Chat.resolve(event.audience[bot:GetGUIDLow()]) then
                audience=audience+1
                if Chat.shares(speaker,bot) then
                    shared=shared+1
                    if CanSpeak(bot,event) then
                        ComposeAndDeliver(bot,humans,'Reply to the last speaker, not a new topic. Do not promise group actions.',event,false)
                        return
                    end
                end
            end
        end
    end
    skipped(mapped==0 and 'no_mapped_peer' or audience==0 and 'no_live_audience' or
        shared==0 and 'audience_changed' or 'peer_cooldown',mapped,audience,shared)
end

-- Only the real General channel. Native membership checks gate each listener;
-- private/party/guild text is never copied into this public context.
RegisterPlayerEvent(22,function(_,player,msg,_type,_lang,channel)
    if not AI_MMO.ENABLE_PLAYERBOT_AMBIENT_LFG or channel~=1 or not IsInWorld(player) then return end
    if AI_MMO.is_playerbot_session(player) then return end
    local event=Chat.observe(player,AI_MMO.client_text(msg),Players(),false,0)
    if not event then return end
    if not INFLIGHT and os.time()>=NEXT_GLOBAL then ReplyTo(event); return end
    -- One coalesced pending human turn, not one timer per incoming message.
    pendingHuman=event
    if not humanTimer then
        humanTimer=true
        CreateLuaEvent(function()
            local latest=pendingHuman
            pendingHuman,humanTimer=nil,false
            ReplyTo(latest)
        end,23000,1)
    end
end)

if AI_MMO.ENABLE_PLAYERBOT_DINGS then
    RegisterPlayerEvent(13, function(_event, player, _oldLevel)
        if not player or not IsMappedBot(player) then return end
        local players = GetPlayersInWorld and GetPlayersInWorld() or {}
        ComposeAndDeliver(player, RealPlayerCount(players),
            string.format("You just reached level %d. Announce it naturally in one short MMO-style line.", player:GetLevel()))
    end)
end

local function PublicChatTick()
    local players = GetPlayersInWorld and GetPlayersInWorld() or {}
    local humans = RealPlayerCount(players)
    if humans == 0 and not AI_MMO.ENABLE_PLAYERBOT_OVERNIGHT_CHAT then return end
    local candidates = {}
    for _, player in ipairs(players) do
        if IsInWorld(player) and IsMappedBot(player) and Chat.shares(player,player) and
           os.time()>=(NEXT_BOT[player:GetGUIDLow()] or 0) and player:GetLevel() and player:GetLevel() > 0 then
            candidates[#candidates + 1] = player
        end
    end
    if #candidates == 0 then return end
    -- Prefer an actual shared native audience over an isolated monologue.
    -- Scope buckets avoid comparing every bot with the whole realm.
    local buckets,social={},{}
    for _,candidate in ipairs(candidates) do
        local scope=Chat.scope(candidate)
        buckets[scope]=buckets[scope] or {}
        table.insert(buckets[scope],candidate)
    end
    for _,candidate in ipairs(candidates) do
        for _,peer in ipairs(buckets[Chat.scope(candidate)]) do
            if peer:GetGUIDLow()~=candidate:GetGUIDLow() and Chat.shares(candidate,peer) then
                social[#social+1]=candidate
                break
            end
        end
    end
    if #social>0 then candidates=social end
    local bot = candidates[math.random(#candidates)]
    ComposeAndDeliver(bot, humans, "", nil, not bot:GetGroup() and math.random(4)==1)
end

if AI_MMO.ENABLE_PLAYERBOT_AMBIENT_LFG then
    CreateLuaEvent(PublicChatTick, 90000, 0)
    CreateLuaEvent(PublicChatTick, 12000, 1)
end

print("[ai-mmo] bot_alive_chat.lua loaded; mapped-soul public chat=" ..
    tostring(AI_MMO.ENABLE_PLAYERBOT_AMBIENT_LFG) .. ", overnight=" ..
    tostring(AI_MMO.ENABLE_PLAYERBOT_OVERNIGHT_CHAT))
