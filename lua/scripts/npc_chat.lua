--[[
  AI-driven NPC chat — looks up the soul row by spawn guid and calls
  /npc/talk on the sidecar, which handles persona/memory/insight.

  Trigger: when a player /says within 30y of an AI-MMO-tagged creature,
  the nearest such creature replies in-character.

  Tagging convention: any creature spawned by the soul-generation pipeline
  uses one of the creature_template entries in AI_MMO_ENTRIES below AND a
  spawn guid >= AI_MMO_GUID_MIN. Both must match before we hit the sidecar.

  Cooldown: per-(player, soul-spawn-guid) 5s to avoid token burn while
  iterating.
--]]

-- The unified soul adapter (01_soul_adapter.lua) owns this feature when enabled.
if AI_MMO.adapter_owns("npc_chat") then return end

-- Soul-spawned creatures use guid >= AI_MMO_GUID_MIN AND have a custom
-- creature_template entry in [AI_MMO_ENTRY_MIN, AI_MMO_ENTRY_MAX]. Both
-- are checked so we don't accidentally hit live AC content.
local AI_MMO_GUID_MIN = 5400000
local AI_MMO_ENTRY_MIN = 80000
local AI_MMO_ENTRY_MAX = 99999

local cooldowns = {} -- "playerGuid:soulSpawnGuid" -> next allowed timestamp

local function CooldownKey(player, creature)
    return tostring(player:GetGUIDLow()) .. ":" ..
        tostring(creature:GetDBTableGUIDLow())
end

-- Execute an action returned by the sidecar. Eluna creature movement APIs
-- are slightly different across forks; we wrap calls in pcall to fail soft.
--
-- Animation emote IDs (3.3.5a):
--   1   ONESHOT_TALK
--   4   ONESHOT_BOW
--   11  ONESHOT_LAUGH
--   25  ONESHOT_POINT
--   53  ONESHOT_USESTANDING
--   66  ONESHOT_SALUTE
--   68  ONESHOT_KNEEL
--   10  ONESHOT_DANCE
--   8   STATE_SIT
local ANIM = { bow = 4, point = 25, salute = 66, kneel = 68, dance = 10 }

local function ExecuteAction(creature, action, player)
    if action == "follow" and player then
        pcall(function() creature:MoveFollow(player, 3.0, 0.0) end)
    elseif action == "stop" or action == "wait" then
        pcall(function() creature:MoveIdle() end)
    elseif action == "go_home" then
        pcall(function() creature:MoveHome() end)
    elseif action == "sit" then
        -- standstate 1 = sit; 0 = stand
        pcall(function() creature:SetStandState(1) end)
        pcall(function() creature:MoveIdle() end)
    elseif ANIM[action] then
        pcall(function() creature:HandleEmoteCommand(ANIM[action]) end)
    end
end

local function IsInWorld(unit)
    if not unit or not unit.IsInWorld then return false end
    local ok, value = pcall(function() return unit:IsInWorld() end)
    return ok and value == true
end

-- Deferred asynchronous LLM call: the player's /say broadcasts first, then
-- ALE's HttpRequest worker delivers the response without blocking world tick.
local function FetchAndSay(creature, body, player)
    AI_MMO.sidecar_post_async("/npc/talk", body, nil, function(status, resp)
        if not IsInWorld(creature) then return end
        local say = status >= 200 and status < 300 and resp and
            AI_MMO.json_get_string(resp, "say") or nil
        local action = resp and AI_MMO.json_get_string(resp, "action") or nil
        if not say or say == "" then say = "..." end
        creature:SendUnitSay(AI_MMO.client_text(say), 0) -- 0 = LANG_UNIVERSAL
        if action and action ~= "none" then
            ExecuteAction(creature, action, IsInWorld(player) and player or nil)
        end
    end)
end

local function HandleSayNear(player, creature, msg)
    if creature:GetDistance(player) > 30.0 then return end

    local key = CooldownKey(player, creature)
    local now = os.time()
    if cooldowns[key] and cooldowns[key] > now then return end
    cooldowns[key] = now + 5

    local body = {
        creature_guid = creature:GetDBTableGUIDLow(),
        player_guid = player:GetGUIDLow(),
        player_name = player:GetName(),
        player_message = msg,
    }

    -- Hook the request to a 250ms-delayed creature event so the player's /say
    -- packet gets broadcast normally before the nonblocking request begins.
    -- Capture player so the deferred handler can pass it to ExecuteAction.
    local capturedPlayer = player
    creature:RegisterEvent(function(_eventId, _delay, _repeats, c)
        FetchAndSay(c, body, capturedPlayer)
    end, 250, 1)
end

local function IsSoulCreature(creature)
    local guid = creature:GetDBTableGUIDLow()
    if not guid or guid < AI_MMO_GUID_MIN then return false end
    local entry = creature:GetEntry()
    return entry >= AI_MMO_ENTRY_MIN and entry <= AI_MMO_ENTRY_MAX
end

local function FindNearestSoul(player)
    -- GetCreaturesInRange returns all creatures (any entry) within range —
    -- much cleaner than iterating per entry as the soul population grows.
    local creatures = player:GetCreaturesInRange(30)
    if not creatures then return nil end
    local nearest, nearestDist
    for _, c in ipairs(creatures) do
        if IsSoulCreature(c) then
            local d = player:GetDistance(c)
            if not nearestDist or d < nearestDist then
                nearest, nearestDist = c, d
            end
        end
    end
    return nearest
end

-- Eluna event 18 = ON_PLAYER_CHAT_SAY (player /say)
RegisterPlayerEvent(18, function(event, player, msg, _type, _lang)
    local soul = FindNearestSoul(player)
    if soul then
        HandleSayNear(player, soul, msg)
    end
end)

print("[ai-mmo] npc_chat.lua loaded; entries " ..
    AI_MMO_ENTRY_MIN .. "-" .. AI_MMO_ENTRY_MAX .. ", guid >= " .. AI_MMO_GUID_MIN)
