--[[
  Trade hook — when a player /says a message matching:
    buy <item description> for <N>c|s|g
    sell <item description> for <N>c|s|g
  near a soul-tagged creature, route to /npc/trade and have the soul
  reply with their decision.

  Examples:
    /say buy a dozen eggs for 50c
    /say sell my iron dagger for 5s
    /say buy a loaf of bread for 1g

  Soul replies in chat. If accepted, gold + inventory transfer happens
  in MySQL. Currency suffixes c=copper, s=silver (×100c), g=gold (×10000c).
--]]

-- The unified soul adapter (01_soul_adapter.lua) owns this feature when enabled.
if AI_MMO.adapter_owns("trade") then return end

local AI_MMO_GUID_MIN = 5400000
local AI_MMO_ENTRY_MIN = 80000
local AI_MMO_ENTRY_MAX = 99999

local function IsInWorld(unit)
    if not unit or not unit.IsInWorld then return false end
    local ok, value = pcall(function() return unit:IsInWorld() end)
    return ok and value == true
end

local function IsSoulCreature(creature)
    local guid = creature:GetDBTableGUIDLow()
    if not guid or guid < AI_MMO_GUID_MIN then return false end
    local entry = creature:GetEntry()
    return entry >= AI_MMO_ENTRY_MIN and entry <= AI_MMO_ENTRY_MAX
end

-- Parse "buy/sell <item> for <amount><c|s|g>".
local function ParseTradeMessage(msg)
    local lower = msg:lower()
    local action = lower:match("^%s*(buy)%s") or lower:match("^%s*(sell)%s")
    if not action then return nil end
    -- Match: action <item> for <amount><suffix>
    local item, amountStr, suffix = lower:match(
        "^%s*[bs][ueyl]+%s+(.-)%s+for%s+(%d+)([csg]?)%s*$"
    )
    if not item or not amountStr then return nil end
    local amount = tonumber(amountStr)
    suffix = suffix == "" and "c" or suffix
    local copper
    if suffix == "g" then copper = amount * 10000
    elseif suffix == "s" then copper = amount * 100
    else copper = amount end
    return {
        direction = action == "buy" and "buy_from_soul" or "sell_to_soul",
        item = item,
        copper = copper,
    }
end

local function FindNearestSoul(player)
    local creatures = player:GetCreaturesInRange(20)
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

-- Hook /say (event 18) BEFORE npc_chat.lua does, by registering with a
-- separate handler that returns false on match (cancels chat) and routes
-- to /npc/trade. We piggyback on npc_chat's existing prefix detection.
RegisterPlayerEvent(18, function(_event, player, msg)
    local trade = ParseTradeMessage(msg)
    if not trade then return end
    local soul = FindNearestSoul(player)
    if not soul then
        player:SendBroadcastMessage("No one nearby to trade with.")
        return
    end

    local body = {
        creature_guid = soul:GetDBTableGUIDLow(),
        player_guid = player:GetGUIDLow(),
        player_name = player:GetName(),
        item_description = trade.item,
        gold_offered_copper = trade.copper,
        direction = trade.direction,
    }
    -- Defer the nonblocking ALE request so the player's /say renders first.
    soul:RegisterEvent(function(_e, _d, _r, c)
        AI_MMO.sidecar_post_async("/npc/trade", body, nil, function(status, resp)
            if not IsInWorld(c) then return end
            local say = status >= 200 and status < 300 and resp and
                AI_MMO.json_get_string(resp, "say") or nil
            local applied = resp and resp:match('"applied"%s*:%s*true') ~= nil
            if not say or say == "" then say = "..." end
            c:SendUnitSay(AI_MMO.client_text(say), 0)
            if applied and IsInWorld(player) then
                player:SendBroadcastMessage("[trade closed with " .. (c:GetName() or "soul") .. "]")
            end
        end)
    end, 250, 1)
end)

print("[ai-mmo] soul_trade.lua loaded; /say buy|sell <item> for <N><c|s|g>")
