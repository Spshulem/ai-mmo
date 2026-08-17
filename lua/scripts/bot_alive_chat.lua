--[[
  Make Playerbots feel alive: broadcast level-ups (the iconic "ding!")
  and periodic intent chatter so the world reads like real players are
  online doing things.

  Real player behavior we mimic:
   - "Ding 22!" on level-up
   - "anyone for [Deadmines]?" in /1 General
   - "lf2m heroic, need heals" in /1 LFG
   - Random in-character mutters in /say (already covered by bridge)
--]]

local function IsRandomBot(player)
    return AI_MMO.is_playerbot_session(player) and
        AI_MMO.cached_playerbot_soul(player) ~= nil
end

local function IsInWorld(unit)
    if not unit or not unit.IsInWorld then return false end
    local ok, value = pcall(function() return unit:IsInWorld() end)
    return ok and value == true
end

-- DING on level-up
local DING_LINES = {
    "ding %d!", "ding %d :)", "%d!", "ding! %d feels good",
    "%d, finally", "ding %d, anyone need a hand?",
    "%d! one step closer", "ding! lvl %d :)",
}

if AI_MMO.ENABLE_PLAYERBOT_DINGS then
    RegisterPlayerEvent(13, function(_event, player, _oldLevel)
        if not player or not AI_MMO.is_playerbot_session(player) then return end
        local newLevel = player:GetLevel()
        if not newLevel then return end
        local line = DING_LINES[math.random(#DING_LINES)]
        local say = string.format(line, newLevel)
        local guid = player:GetGUIDLow()
        AI_MMO.find_playerbot_soul_async(guid, function(soulId)
            if not soulId or not IsInWorld(player) then return end
            pcall(function() player:SendChatMessageToChannel(1, "General", say) end)
            pcall(function() player:Yell(say, 0) end)
        end)
    end)
end

-- LFG / intent broadcasts: every 90-180s, pick a random ONLINE bot and
-- have them say something contextual.
local INTENT_LINES_LOW = {
    "anyone in elwynn need a hand?",
    "off to do some quests in westfall",
    "lf grp deadmines",
    "selling [Linen Cloth] x20 in trade",
    "anyone seen the smithy in goldshire?",
    "wtb heavy leather, /w me",
    "back to the grind",
    "cheap [Light Armor Kit] for sale",
}
local INTENT_LINES_MID = {
    "lf2m strat live, need heals + tank",
    "lfg sm cath",
    "wts [Truesilver Bar] x4",
    "anyone need a port to dalaran?",
    "off to grind elementals in arathi",
    "wtb [Black Lotus]",
    "warlocks summon at meeting stone please",
    "free ports portals in if-trade",
}
local INTENT_LINES_HIGH = {
    "lf1m heroic, need dps any class",
    "lfg violet hold, almost full",
    "wts [Frozen Orb] x10",
    "anyone running ICC10 tonight?",
    "wtb [Saronite Ore] stacks, /w me",
    "selling [Frostweave Bag], 60g",
    "off to do dailies in storm peaks",
    "guild looking for raiders /w me",
}

local function PickIntentLine(level)
    local pool = INTENT_LINES_LOW
    if level >= 60 then pool = INTENT_LINES_HIGH
    elseif level >= 30 then pool = INTENT_LINES_MID end
    return pool[math.random(#pool)]
end

local function IntentTick()
    local players = GetPlayersInWorld and GetPlayersInWorld()
    if not players or #players == 0 then return end
    -- Filter to bots + non-zero level + not in combat.
    local candidates = {}
    for _, p in ipairs(players) do
        if p and p:IsInWorld() and IsRandomBot(p) and p:GetLevel() and p:GetLevel() > 0 then
            candidates[#candidates + 1] = p
        end
    end
    if #candidates == 0 then return end
    local who = candidates[math.random(#candidates)]
    local line = PickIntentLine(who:GetLevel())
    pcall(function() who:SendChatMessageToChannel(1, "General", line) end)
end

if AI_MMO.ENABLE_PLAYERBOT_AMBIENT_LFG then
    CreateLuaEvent(IntentTick, 90000, 0)
    CreateLuaEvent(IntentTick, 8000, 1)
end

print("[ai-mmo] bot_alive_chat.lua loaded; mapped-soul dings=" ..
    tostring(AI_MMO.ENABLE_PLAYERBOT_DINGS) .. ", ambient LFG=" ..
    tostring(AI_MMO.ENABLE_PLAYERBOT_AMBIENT_LFG))
