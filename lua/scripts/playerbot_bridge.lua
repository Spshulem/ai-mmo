--[[
  Nonblocking bridge from Playerbot chat to soul personas.

  Every registered chat callback returns immediately. Mapping lookups and
  conversation calls use ALE's HttpRequest worker queue, then emit the bot's
  reply back on the world thread. Directed requests are serialized per
  (player, soul) pair so the sidecar's two-turn memory stays in order.
--]]

local OVERRIDE_RANGE = 35
local OVERRIDE_PROB_SAY = 0.5
local PER_BOT_COOLDOWN = 8
local MAX_CHAT_QUEUE_DEPTH = 4
local CHAT_QUEUE_TOTAL = 0
local MAX_CHAT_QUEUED = 32

local LAST_OVERRIDE = {}
local SYNTHETIC_SAY = {}
local CHAT_QUEUES = {}
local GROUP_CORRELATION_SEQUENCE = 0
local DIRECTED_SAY_NEXT = {}
local Chat = AI_MMO.chat_runtime
local CHAT_MSG_SAY = 0x01

local function NewGroupCorrelationId(sender, receiver)
    GROUP_CORRELATION_SEQUENCE = (GROUP_CORRELATION_SEQUENCE + 1) % 0x10000
    return string.format("%08x-%04x-4%03x-%x%03x-%04x%04x%04x",
        os.time() % 0x100000000, GROUP_CORRELATION_SEQUENCE,
        math.random(0, 0xfff), math.random(8, 11), math.random(0, 0xfff),
        (sender:GetGUIDLow() or 0) % 0x10000,
        (receiver:GetGUIDLow() or 0) % 0x10000, math.random(0, 0xffff))
end

local function IsInWorld(unit)
    if not unit or not unit.IsInWorld then return false end
    local ok, value = pcall(function() return unit:IsInWorld() end)
    return ok and value == true
end

-- Playerbots emits the same color-coded consumable inventory line from every
-- member during a ready check. The actual ready-check result travels in the
-- native raid packet; this informational whisper is neither Soul dialogue nor
-- an independently chosen response. Suppress only that exact upstream shape
-- so it cannot masquerade as LLM conversation. Ordinary bot whispers pass
-- through unchanged.
local function IsNativeReadyCheckInventory(message)
    if type(message) ~= "string" or #message > 240 then return false end
    local plain = message:gsub("|c%x%x%x%x%x%x%x%x", ""):gsub("|r", "")
    if plain:match("^%[Hp%]x%d+,%s*%[Food%]x%d+$") then return true end
    return plain:match("^%[Hp%]x%d+,%s*%[Food%]x%d+,%s*%[Mp%]x%d+,%s*%[Water%]x%d+$") ~= nil
end

local function ConversationKey(speaker, addressingPlayer)
    return tostring(addressingPlayer and addressingPlayer:GetGUIDLow() or 0) .. ":" ..
        tostring(speaker:GetGUIDLow())
end

local function BuildChatBody(speaker, soulId, originalMsg, channel, addressingPlayer)
    local body = {
        character_guid = speaker:GetGUIDLow(),
        char_name = speaker:GetName(),
        original_msg = originalMsg or "",
        channel = channel or "say",
    }
    if soulId then
        body.soul_id = soulId
    else
        body.char_race = speaker:GetRace()
        body.char_class = speaker:GetClass()
        body.char_level = speaker:GetLevel()
    end
    if addressingPlayer then
        body.player_guid = addressingPlayer:GetGUIDLow()
        body.player_name = addressingPlayer:GetName()
    end
    body.context_lines = Chat.context(speaker)
    if AI_MMO.soul_progress then
        body.hint=AI_MMO.soul_progress.describe(speaker)
        body.activity_context=body.hint
        if #body.context_lines>=8 then table.remove(body.context_lines,1) end
        body.context_lines[#body.context_lines+1]={speaker='Native activity',text=body.hint}
    end
    return body
end

-- Serialize requests sharing a conversation key. This prevents a fast second
-- whisper from reaching /playerbot/chat before the first response writes its
-- player/soul memory rows.
local function StartNextConversation(key)
    local queue = CHAT_QUEUES[key]
    if not queue or queue.running or #queue.items == 0 then return end
    queue.running = true
    local job = queue.items[1]
    local settled = false
    local function finish(status, response, headers)
        if settled then return end
        settled = true
        local ok, err = pcall(job.callback, status, response, headers or {})
        if not ok then
            print(string.format("[ai-mmo] conversation callback failed key=%s: %s", key, tostring(err)))
        end
        table.remove(queue.items, 1)
        CHAT_QUEUE_TOTAL = math.max(0,CHAT_QUEUE_TOTAL-1)
        queue.running = false
        if #queue.items == 0 then
            CHAT_QUEUES[key] = nil
        else
            StartNextConversation(key)
        end
    end
    AI_MMO.sidecar_post_async("/playerbot/chat", job.body, nil, finish)
end

local function EnqueueConversation(key, body, callback)
    if CHAT_QUEUE_TOTAL >= MAX_CHAT_QUEUED then return false,'conversation_backpressure' end
    local queue = CHAT_QUEUES[key]
    if not queue then
        queue = { running = false, items = {} }
        CHAT_QUEUES[key] = queue
    end
    if #queue.items >= MAX_CHAT_QUEUE_DEPTH then return false, "conversation_backpressure" end
    queue.items[#queue.items + 1] = { body = body, callback = callback }
    CHAT_QUEUE_TOTAL = CHAT_QUEUE_TOTAL+1
    StartNextConversation(key)
    return true, nil
end

local function FindNearestRealPlayer(bot)
    local nearby = bot:GetPlayersInRange(OVERRIDE_RANGE) or {}
    local nearest = nil
    local nearestDistance = OVERRIDE_RANGE + 1
    for _, player in ipairs(nearby) do
        if IsInWorld(player) and not AI_MMO.is_playerbot_session(player) then
            local distance = OVERRIDE_RANGE
            pcall(function() distance = bot:GetDistance(player) end)
            if distance < nearestDistance then
                nearest = player
                nearestDistance = distance
            end
        end
    end
    return nearest
end

local function MarkSyntheticSay(bot, message)
    local guid = bot:GetGUIDLow()
    local bucket = SYNTHETIC_SAY[guid] or {}
    bucket[message] = (bucket[message] or 0) + 1
    bucket.expires_at = os.time() + 3
    SYNTHETIC_SAY[guid] = bucket
end

local function ConsumeSyntheticSay(bot, message)
    local guid = bot:GetGUIDLow()
    local bucket = SYNTHETIC_SAY[guid]
    if not bucket then return false end
    if (bucket.expires_at or 0) < os.time() then
        SYNTHETIC_SAY[guid] = nil
        return false
    end
    local count = bucket[message] or 0
    if count < 1 then return false end
    if count == 1 then bucket[message] = nil else bucket[message] = count - 1 end
    return true
end

local function ReemitSay(bot, message, directed)
    if not directed and Chat.attending and Chat.attending(bot) then return end
    if not IsInWorld(bot) or not message or message == "" then return end
    message = AI_MMO.client_text(message)
    MarkSyntheticSay(bot, message)
    local ok, err = pcall(function() bot:Say(message, 0) end)
    if not ok then
        ConsumeSyntheticSay(bot, message)
        print(string.format("[ai-mmo] Playerbot say emit failed: %s", tostring(err)))
    end
end

local function SendWitnessedReply(bot,target,text,channel,context,id)
    local safe=AI_MMO.client_text(text)
    if channel=='say' then MarkSyntheticSay(bot,safe) end
    local ok,accepted,witness=pcall(bot.SendSoulDirectedChat,bot,target,channel,safe,id,
        context.snapshot,context.observed_at_ms)
    if not ok or accepted~=true then
        if channel=='say' then ConsumeSyntheticSay(bot,safe) end
        return false
    end
    return true,witness
end
AI_MMO.send_witnessed_reply=SendWitnessedReply

-- Report only observable present state. A profession/persona is not an active
-- job, and movement does not establish farming or progress toward a goal.
local function ActivityReply(bot,msg)
    local text=(msg or ''):lower():gsub('[%?!%.]',''):gsub('^%s+',''):gsub('%s+$',''):gsub('%s+',' ')
    local asksActivity=text=='what are you doing' or text=='what are you doing right now' or
        text=="what're you doing" or text=="what're you doing right now" or
        text=='what are you up to' or text:find('what is your exact current objective',1,true) or
        text:find("what's your exact current objective",1,true) or
        text=='what is your current objective' or text=="what's your current objective"
    if not asksActivity then return nil end
    if AI_MMO.soul_progress then return AI_MMO.soul_progress.describe(bot) end
    local ok,reply=pcall(function()
        if not bot:IsAlive() then return "I'm dead right now." end
        if bot:IsInCombat() then return "I'm in a fight right now." end
        if bot:IsMoving() then return "I'm moving around. I can't confirm a specific job right now." end
        return "I'm not fighting right now. I can't confirm a specific job."
    end)
    return ok and reply or "I can't reliably tell you my current task yet."
end

local function SelectedSayBot(player)
    local ok,target=pcall(function()
        local selected=player:GetSelection()
        return selected and selected:ToPlayer()
    end)
    -- Client-visible player selection plus native proximity establishes the
    -- candidate. The asynchronous durable mapping below is authoritative;
    -- IsBot() is not, and differs across Playerbots session wrappers.
    if not ok or not target or not Chat.near(player,target,25) then return nil end
    return target
end

local function StillSelected(player,bot)
    local target=SelectedSayBot(player)
    -- Native APIs can wrap the same player in different Lua userdata objects.
    return target and target:GetGUIDLow()==bot:GetGUIDLow()
end

local function HandleHumanSay(player,msg,chatType,language)
    -- Public /say only. Never interpret addon, yell, or emote payloads as chat.
    if chatType~=CHAT_MSG_SAY or language==0xFFFFFFFF or type(msg)~='string' or #msg==0 or #msg>500 then
        print(string.format('[ai-mmo] directed say ignored reason=chat_envelope type=%d language=%d',
            tonumber(chatType) or -1,tonumber(language) or -1))
        return
    end
    local bot=SelectedSayBot(player)
    if not bot then print('[ai-mmo] directed say ignored reason=no_near_selected_player');return end
    local now=os.time()
    for guid,deadline in pairs(DIRECTED_SAY_NEXT) do if deadline<=now then DIRECTED_SAY_NEXT[guid]=nil end end
    if (DIRECTED_SAY_NEXT[player:GetGUIDLow()] or 0)>now then
        print('[ai-mmo] directed say ignored reason=human_cooldown');return
    end
    DIRECTED_SAY_NEXT[player:GetGUIDLow()]=now+8
    local playerRef,botRef=Chat.capture(player),Chat.capture(bot)
    local correlation=NewGroupCorrelationId(player,bot)
    AI_MMO.find_playerbot_soul_async(botRef.guid,function(soulId)
        local player,bot=Chat.resolve(playerRef),Chat.resolve(botRef)
        if not soulId or not player or not bot or not StillSelected(player,bot) then return end
        Chat.attend(bot,120)
        print(string.format('[ai-mmo] directed say received correlation=%s bot=%d bytes=%d',correlation,botRef.guid,#msg))
        if AI_MMO.soul_authority and AI_MMO.soul_authority.enabled(bot) then
            AI_MMO.soul_authority.handle(player,bot,msg,'say',correlation,function(b,p,line,context,id)
                if context then return SendWitnessedReply(b,p,line,'say',context,id) end
                return ReemitSay(b,line,true)
            end)
            return
        end
        if AI_MMO.soul_duel and AI_MMO.soul_duel.handle(player,bot,msg,correlation) then return end
        local statusReply=ActivityReply(bot,msg)
        if statusReply then ReemitSay(bot,statusReply,true);return end
        local body=BuildChatBody(bot,soulId,msg,'say',player)
        body.conversation_id=correlation
        -- /say must stay on the public-context route, never private pair recall.
        local queued=EnqueueConversation(ConversationKey(bot,player),body,function(code,response)
            local p,b=Chat.resolve(playerRef),Chat.resolve(botRef)
            if not p or not b or not StillSelected(p,b) then
                print('[ai-mmo] directed say cancelled actor_or_target_changed');return
            end
            local line=code>=200 and code<300 and response and AI_MMO.json_get_string(response,'say') or nil
            ReemitSay(b,line and line~='' and line or 'sorry, missed that - try again?',true)
            print('[ai-mmo] directed say native_send_attempted')
        end)
        if not queued then ReemitSay(bot,'one sec, catching up',true) end
    end)
end

-- ALE event 18 is /say, /yell, or emote chat in this fork. A mapped bot line
-- is suppressed synchronously and re-emitted after the asynchronous request.
RegisterPlayerEvent(18, function(_event, player, msg, _type, _lang)
    if not IsInWorld(player) then return end
    if ConsumeSyntheticSay(player, msg or "") then return end
    if not AI_MMO.is_playerbot_session(player) then
        HandleHumanSay(player,msg,_type,_lang)
        return -- never suppress the human's original /say
    end
    if Chat.attending and Chat.attending(player) then return false end

    local nearbyPlayer = FindNearestRealPlayer(player)
    if not nearbyPlayer then return end
    local cguid = player:GetGUIDLow()
    local now = os.time()
    if LAST_OVERRIDE[cguid] and LAST_OVERRIDE[cguid] > now then return end
    if math.random() > OVERRIDE_PROB_SAY then return end

    -- Suppress now; an unmapped bot or failed request gets its original line
    -- re-emitted, so native Playerbots chatter is never silently lost.
    local playerRef, nearbyRef = Chat.capture(player), Chat.capture(nearbyPlayer)
    AI_MMO.find_playerbot_soul_async(playerRef.guid, function(soulId)
        local player, nearbyPlayer = Chat.resolve(playerRef), Chat.resolve(nearbyRef)
        if not player or not nearbyPlayer or not Chat.near(player,nearbyPlayer,OVERRIDE_RANGE) then return end
        if not soulId then ReemitSay(player, msg or "") return end
        LAST_OVERRIDE[cguid] = os.time() + PER_BOT_COOLDOWN
        local body = BuildChatBody(player, soulId, "", "say", nearbyPlayer)
        body.proactive = true
        body.hint = "You were about to say aloud: " .. (msg or "")
        local queued = EnqueueConversation(ConversationKey(player, nearbyPlayer), body,
            function(status, response)
                local player, nearbyPlayer = Chat.resolve(playerRef), Chat.resolve(nearbyRef)
                if not player or not nearbyPlayer or not Chat.near(player,nearbyPlayer,OVERRIDE_RANGE) then return end
                local newSay = status >= 200 and status < 300 and response and
                    AI_MMO.json_get_string(response, "say") or nil
                ReemitSay(player, (newSay and newSay ~= "") and newSay or (msg or ""))
            end)
        if not queued then ReemitSay(player, msg or "") end
    end)
    return false
end)

local function ClassifyWhisperIntent(msg)
    local lower = (msg or ""):lower()
    if lower:find("boost") or lower:find("carry") or lower:find("run me") then return "boost_request" end
    if lower:find("heal") or lower:find("rez") or lower:find("res ") then return "heal_request" end
    if lower:find("port") or lower:find("portal") or lower:find("teleport") then return "port_request" end
    if lower:find("trade") or lower:find("buy") or lower:find("sell") or lower:find("wts") or lower:find("wtb") then
        return "trade_inquiry"
    end
    if lower:find("group") or lower:find("party") or lower:find("invite") or lower:find("inv ") then
        return "group_request"
    end
    if lower:find("?") then return "question" end
    return "smalltalk"
end

local INTENT_PROMPTS = {
    boost_request = "(player asked you to boost/carry them through a dungeon. you're %s a level %d %s. answer naturally — accept if level-appropriate, decline politely if not, or explain conditions)",
    heal_request  = "(player asked for a heal. answer based on whether you can — class %s level %d)",
    port_request  = "(player asked for a portal/teleport. answer based on class %s level %d — only mages can portal cleanly)",
    trade_inquiry = "(player wants to trade. respond as a level %d %s with what you might sell or want)",
    group_request = "(player wants to group. accept or decline based on what you're doing — class %s level %d)",
    question      = "(player asked you a question. answer plainly and briefly, in character — class %s level %d)",
    smalltalk     = "(player whispered you. respond briefly, in character — class %s level %d)",
}

local function SendWhisperFromBot(bot, target, text)
    if not IsInWorld(bot) or not IsInWorld(target) then return false end
    local safeText = AI_MMO.client_text(text)
    local invoked, delivered = pcall(function()
        return bot:SendWhisperToPlayer(safeText, target)
    end)
    if not invoked or delivered ~= true then
        print(string.format("[ai-mmo] whisper delivery failed bot=%s error=%s",
            bot:GetName() or "?",
            invoked and "native_delivery_rejected" or tostring(delivered)))
        return false
    end
    print(string.format("[ai-mmo] whisper delivery queued bot=%s", bot:GetName() or "?"))
    return true
end

local function DispatchGroupDecision(bot, groupDecision)
    if not groupDecision or not groupDecision.dispatch then return end
    local result = groupDecision.dispatch()
    print(string.format("[ai-mmo] playerbot group dispatch bot=%s status=%s",
        bot:GetName() or "?", result and result.status or "unknown"))
end

-- ALE event 19 is private chat. The hook only schedules work; it never waits
-- for lookup, model inference, or the native group command acknowledgement.
RegisterPlayerEvent(19, function(_event, sender, msg, _type, _lang, receiver)
    if not IsInWorld(sender) or not IsInWorld(receiver) or sender == receiver then return end
    if AI_MMO.playerbot_group and AI_MMO.playerbot_group.is_synthetic(sender, receiver, msg) then return end
    if AI_MMO.is_playerbot_session(sender) then
        if IsNativeReadyCheckInventory(msg) then
            print("[ai-mmo] suppressed native Playerbot ready-check inventory chatter")
            return false
        end
        return
    end

    local senderRef, receiverRef = Chat.capture(sender), Chat.capture(receiver)
    local correlationId = NewGroupCorrelationId(sender, receiver)
    local function deliveryOutcome(soulId, outcome)
        print(string.format('[ai-mmo] whisper outcome correlation=%s bot=%d outcome=%s',correlationId,receiverRef.guid,outcome))
        AI_MMO.sidecar_post_async('/playerbot/whisper-delivery', {
            character_guid=receiverRef.guid, correlation_id=correlationId, outcome=outcome,
        }, nil, function() end)
    end
    AI_MMO.find_playerbot_soul_async(receiverRef.guid, function(soulId)
        local sender, receiver = Chat.resolve(senderRef), Chat.resolve(receiverRef)
        if not soulId or not sender or not receiver then return end
        Chat.attend(receiver,120)
        if AI_MMO.soul_authority and AI_MMO.soul_authority.enabled(receiver) then
            AI_MMO.soul_authority.handle(sender,receiver,msg,'whisper',correlationId,function(b,p,line,context,id)
                local delivered,witness
                if context then delivered,witness=SendWitnessedReply(b,p,line,'whisper',context,id)
                else delivered=SendWhisperFromBot(b,p,line) end
                deliveryOutcome(soulId,delivered and 'native_accepted' or 'native_rejected')
                return delivered,witness
            end)
            return
        end
        if AI_MMO.soul_duel and AI_MMO.soul_duel.handle(sender,receiver,msg,correlationId) then return end
        local statusReply=ActivityReply(receiver,msg)
        if statusReply then
            local delivered=SendWhisperFromBot(receiver,sender,statusReply)
            deliveryOutcome(soulId,delivered and 'fallback_accepted' or 'native_rejected');return
        end
        local accepted = Chat.accept(sender, receiver, msg)
        local groupDecision = AI_MMO.playerbot_group and
            AI_MMO.playerbot_group.handle_whisper(sender, receiver, accepted or msg) or nil
        print(string.format("[ai-mmo] mapped player whisper received bytes=%d", #(msg or "")))

        local intent = ClassifyWhisperIntent(msg)
        local cls = ({[1]="warrior",[2]="paladin",[3]="hunter",[4]="rogue",
                      [5]="priest",[6]="DK",[7]="shaman",[8]="mage",
                      [9]="warlock",[11]="druid"})[receiver:GetClass() or 1] or "adventurer"
        local lvl = receiver:GetLevel() or 1
        local promptTemplate = INTENT_PROMPTS[intent] or INTENT_PROMPTS.smalltalk
        local prompt = promptTemplate:gsub("%%s", cls):gsub("%%d", tostring(lvl))
        local body = BuildChatBody(receiver, soulId, msg, "whisper", sender)
        body.conversation_id = correlationId
        body.hint = prompt
        if groupDecision and groupDecision.decision and groupDecision.decision.acknowledgement then
            groupDecision.decision.correlation_id = correlationId
            body.group_intent = groupDecision.intent and groupDecision.intent.kind or nil
            body.group_correlation_id = correlationId
            body.hint = body.hint .. " " .. groupDecision.decision.acknowledgement ..
                " Do not claim the action has already succeeded; describe it as pending until the observed-state follow-up."
        end

        local function replyAndDispatch(status, response)
            local liveSender, liveReceiver = Chat.resolve(senderRef), Chat.resolve(receiverRef)
            if not liveSender or not liveReceiver then deliveryOutcome(soulId, 'actor_unavailable'); return end
            local say = status >= 200 and status < 300 and response and
                AI_MMO.json_get_string(response, "say") or nil
            local generated = say and say ~= ''
            if not say or say == "" then
                say = groupDecision and groupDecision.decision and
                    groupDecision.decision.acknowledgement or "sorry, missed that - try again?"
            end
            local delivered = SendWhisperFromBot(liveReceiver, liveSender, say)
            deliveryOutcome(soulId, delivered and (generated and 'native_accepted' or 'fallback_accepted') or 'native_rejected')
            if delivered and groupDecision then
                -- Re-plan against current native membership; never dispatch a
                -- closure retaining the original event's userdata.
                local fresh = AI_MMO.playerbot_group.handle_whisper(liveSender, liveReceiver, accepted or msg)
                if fresh and fresh.decision then fresh.decision.correlation_id=correlationId end
                DispatchGroupDecision(liveReceiver, fresh)
            end
        end
        local queued = EnqueueConversation(ConversationKey(receiver, sender), body, replyAndDispatch)
        if not queued then replyAndDispatch(0, nil) end
    end)
end)

local function FindMappedPartyBotAsync(player, members, index, callback)
    local member = members[index]
    if not member then callback(nil, nil) return end
    if member == player or not IsInWorld(member) then
        FindMappedPartyBotAsync(player, members, index + 1, callback)
        return
    end
    local memberRef=Chat.capture(member)
    AI_MMO.find_playerbot_soul_async(member, function(soulId)
        local liveMember=Chat.resolve(memberRef)
        if soulId and liveMember then callback(liveMember, soulId) return end
        FindMappedPartyBotAsync(player, members, index + 1, callback)
    end)
end

local function HandleGroupChat(_event, player, msg, _type, _lang, activeGroup)
    if not IsInWorld(player) or AI_MMO.is_playerbot_session(player) then return end
    local duel=AI_MMO.soul_duel and AI_MMO.soul_duel.is_related(msg)
    if (not duel and not (msg or ""):find("%?")) or not activeGroup or not activeGroup.GetMembers then return end
    local ok, members = pcall(function() return activeGroup:GetMembers() end)
    if not ok or not members then return end
    if duel then
        local bots={}
        for _,member in ipairs(members) do
            if IsInWorld(member) and AI_MMO.is_playerbot_session(member) then bots[#bots+1]=member end
        end
        if #bots~=1 then
            player:SendBroadcastMessage('Whisper the player you want to duel so the target is clear.');return
        end
    end

    local playerRef=Chat.capture(player)
    FindMappedPartyBotAsync(player, members, 1, function(bot, soulId)
        local player=Chat.resolve(playerRef)
        if not bot or not player then return end
        local sameGroup,currentGroup=pcall(function()return player:GetGroup() end)
        if not sameGroup or not currentGroup or bot:GetGroup()~=currentGroup then return end
        Chat.attend(bot,120)
        if duel then AI_MMO.soul_duel.handle(player,bot,msg,NewGroupCorrelationId(player,bot));return end
        local body = BuildChatBody(bot, soulId, msg, "party", player)
        EnqueueConversation(ConversationKey(bot, player), body, function(status, response)
            if status < 200 or status >= 300 or not response or not IsInWorld(player) or not IsInWorld(bot) then return end
            local say = AI_MMO.json_get_string(response, "say")
            if not say or say == "" then return end
            local currentGroup = nil
            pcall(function() currentGroup = player:GetGroup() end)
            if not currentGroup or not currentGroup.GetMembers then return end
            local membersOk, recipients = pcall(function() return currentGroup:GetMembers() end)
            if not membersOk or not recipients then return end
            for _, recipient in ipairs(recipients) do
                if IsInWorld(recipient) then
                    pcall(function()
                        bot:SendChatMessageToPlayer(2, 0, AI_MMO.client_text(say), recipient)
                    end)
                end
            end
        end)
    end)
end

-- Group/raid/battleground traffic is owned by 06_playerbot_coordination.lua.
-- It observes every mapped participant and binds speech to native receipts;
-- this legacy question-only helper remains local solely for old test fixtures.
print("[ai-mmo] playerbot_bridge.lua loaded; async /say + /whisper soul chat ready")
