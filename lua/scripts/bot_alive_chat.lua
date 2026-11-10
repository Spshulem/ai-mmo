-- Bounded public chatter for mapped Playerbots. The deterministic world owns
-- eligibility and delivery; the sidecar composes one profile-grounded line.

-- The unified soul adapter (01_soul_adapter.lua) owns this feature when enabled.
if AI_MMO.adapter_owns("public_chat") then return end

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

local function ComposeAndDeliver(bot, humans, hint)
    if not IsInWorld(bot) then return end
    local soulId = AI_MMO.cached_playerbot_soul(bot)
    if not soulId then return end
    local zoneId = 0
    pcall(function() zoneId = bot:GetZoneId() or 0 end)
    AI_MMO.sidecar_post_async("/playerbot/chat", {
        soul_id = soulId, character_guid = bot:GetGUIDLow(), char_name = bot:GetName(),
        char_race = bot:GetRace(), char_class = bot:GetClass(), char_level = bot:GetLevel(),
        channel = "general", original_msg = "", hint = hint or "", zone_id = zoneId,
        humans_online = humans, overnight_simulation = AI_MMO.ENABLE_PLAYERBOT_OVERNIGHT_CHAT,
    }, nil, function(status, response)
        if status < 200 or status >= 300 or not response or not IsInWorld(bot) then return end
        local line = AI_MMO.json_get_string(response, "say")
        local deliveryId = AI_MMO.json_get_string(response, "delivery_id")
        if not line or line == "" or not deliveryId then return end
        line = AI_MMO.client_text(line)
        local invoked, delivered = pcall(function() return bot:SendChatMessageToChannel(1, line) end)
        if invoked and delivered == true then
            AI_MMO.sidecar_post_async("/playerbot/chat-delivery", {
                delivery_id = deliveryId,
            }, nil, function() end)
        end
    end)
end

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
        if IsInWorld(player) and IsMappedBot(player) and player:GetLevel() and player:GetLevel() > 0 then
            candidates[#candidates + 1] = player
        end
    end
    if #candidates == 0 then return end
    local bot = candidates[math.random(#candidates)]
    ComposeAndDeliver(bot, humans, "")
end

if AI_MMO.ENABLE_PLAYERBOT_AMBIENT_LFG then
    CreateLuaEvent(PublicChatTick, 90000, 0)
    CreateLuaEvent(PublicChatTick, 12000, 1)
end

print("[ai-mmo] bot_alive_chat.lua loaded; mapped-soul public chat=" ..
    tostring(AI_MMO.ENABLE_PLAYERBOT_AMBIENT_LFG) .. ", overnight=" ..
    tostring(AI_MMO.ENABLE_PLAYERBOT_OVERNIGHT_CHAT))
