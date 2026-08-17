--[[
  Pull more level-appropriate bots into the human player's zone so
  Goldshire/Stormwind doesn't feel empty just because most bots are
  off in Northrend.

  Strategy:
   - Every 3 min, check each online human (non-bot) player
   - Find online bots within 5 levels of the human
   - If fewer than TARGET_NEARBY are within 200y of the human, teleport
     extra bots to the human's coordinates (jittered)

  Cap so we don't yank the same bots repeatedly.
--]]

local TARGET_NEARBY = 8
local NEARBY_RANGE = 200
local TICK_MS = 180000

local function IsRandomBot(player)
    return AI_MMO.is_soul_playerbot(player)
end

local function ZoneAssistTick()
    local players = GetPlayersInWorld and GetPlayersInWorld()
    if not players or #players == 0 then return end

    -- Identify human players + bots.
    local humans = {}
    local bots = {}
    for _, p in ipairs(players) do
        if p and p:IsInWorld() and p:GetLevel() and p:GetLevel() > 0 then
            if IsRandomBot(p) then
                bots[#bots + 1] = p
            elseif not AI_MMO.is_playerbot_session(p) then
                humans[#humans + 1] = p
            end
        end
    end
    if #humans == 0 or #bots == 0 then return end

    for _, human in ipairs(humans) do
        local hLevel = human:GetLevel()
        local hMap = human:GetMapId()
        local hx, hy, hz = human:GetX(), human:GetY(), human:GetZ()

        -- Count bots already nearby.
        local nearbyCount = 0
        for _, b in ipairs(bots) do
            if b:GetMapId() == hMap and human:GetDistance(b) <= NEARBY_RANGE then
                nearbyCount = nearbyCount + 1
            end
        end

        if nearbyCount < TARGET_NEARBY then
            -- Find level-appropriate bots elsewhere to pull in.
            local needed = TARGET_NEARBY - nearbyCount
            local pulled = 0
            for _, b in ipairs(bots) do
                if pulled >= needed then break end
                local bLvl = b:GetLevel()
                -- Within ±5 levels of the human, AND not already in the human's zone
                if math.abs(bLvl - hLevel) <= 5 and (b:GetMapId() ~= hMap or human:GetDistance(b) > NEARBY_RANGE) then
                    local jitter_x = (math.random() - 0.5) * 30
                    local jitter_y = (math.random() - 0.5) * 30
                    pcall(function()
                        b:Teleport(hMap, hx + jitter_x, hy + jitter_y, hz, 0)
                    end)
                    pulled = pulled + 1
                end
            end
        end
    end
end

if AI_MMO.ENABLE_LEGACY_PLAYERBOT_ZONE_ASSIST then
    CreateLuaEvent(ZoneAssistTick, TICK_MS, 0)
    CreateLuaEvent(ZoneAssistTick, 30000, 1)
end

print("[ai-mmo] bot_zone_assist.lua loaded; legacy teleport assist=" ..
    tostring(AI_MMO.ENABLE_LEGACY_PLAYERBOT_ZONE_ASSIST))
