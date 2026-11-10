--[[
  Ambient soul-to-soul chatter — every 60-90s, for each online player,
  pick two soul-tagged creatures within ~35y and have them exchange a
  short two-line in-character conversation, generated via the sidecar's
  /soul/interaction endpoint.

  The point of this loop: the world should feel like it isn't about the
  player. Two NPCs talking to each other is the strongest signal of life.

  Cost discipline: GetPlayersInWorld() returns empty when no one is
  online, so when the world is empty no LLM calls happen.
--]]

-- The unified soul adapter (01_soul_adapter.lua) owns this feature when enabled.
if AI_MMO.adapter_owns("chatter") then return end

local AI_MMO_GUID_MIN = 5400000
local AI_MMO_ENTRY_MIN = 80000
local AI_MMO_ENTRY_MAX = 99999
local MAX_CHATTER_INFLIGHT = 2
local chatterInflight = {} -- stable sorted creature-guid pair -> true
local chatterInflightCount = 0

local function IsSoulCreature(creature)
    local guid = creature:GetDBTableGUIDLow()
    if not guid or guid < AI_MMO_GUID_MIN then return false end
    local entry = creature:GetEntry()
    return entry >= AI_MMO_ENTRY_MIN and entry <= AI_MMO_ENTRY_MAX
end

local function IsLiveCreature(creature)
    if not creature or not creature.IsInWorld or not creature.IsAlive then return false end
    local ok, value = pcall(function()
        return creature:IsInWorld() and creature:IsAlive()
    end)
    return ok and value == true
end

-- Defer second-line speech via per-creature event.
local function SpeakDeferred(line)
    line = AI_MMO.client_text(line)
    return function(_eId, _d, _r, creature)
        if creature and creature:IsAlive() then
            creature:SendUnitSay(line, 0)
        end
    end
end

local function ApplyChatterResponse(a, b, resp)
    if not resp or not IsLiveCreature(a) or not IsLiveCreature(b) then return end
    -- Parse the multi-line script. The response includes a "lines" array of
    -- { soul_id, name, text }. We extract by walking the JSON for soul_id +
    -- text pairs in order.
    local turns = {}
    -- Match each `{"soul_id":N,"name":"...","text":"..."}` block.
    for blob in resp:gmatch('{"soul_id":(%d+),"name":"[^"]-","text":"((\\"|[^"])-)"') do end
    -- Pattern with captures (Lua patterns don't support full string escapes
    -- well; do a simpler approach by searching for "text":"..." after each
    -- "soul_id":N, in order).
    do
        local cursor = 1
        while true do
            local sStart, sEnd, soulIdStr = resp:find('"soul_id"%s*:%s*(%-?%d+)', cursor)
            if not sStart then break end
            local tStart, tEnd, textStr = resp:find('"text"%s*:%s*"((\\"|[^"])-)"', sEnd)
            if not tStart then break end
            local cleanText = textStr:gsub('\\"', '"'):gsub("\\n", " ")
            turns[#turns + 1] = { soul_id = tonumber(soulIdStr), text = cleanText }
            cursor = tEnd + 1
        end
    end
    if #turns == 0 then
        -- Fallback: legacy line_a / line_b
        local lineA = AI_MMO.json_get_string(resp, "line_a")
        local lineB = AI_MMO.json_get_string(resp, "line_b")
        if not lineA or not lineB or lineA == "" then return end
        pcall(function() a:SendUnitSay(AI_MMO.client_text(lineA), 0) end)
        pcall(function() b:RegisterEvent(SpeakDeferred(lineB), 4000, 1) end)
        return
    end

    -- Schedule each turn 4-6s apart. We need to identify which creature is
    -- which soul, but we only have their creature_guids and the response's
    -- soul_ids. Parse "soul_a" id and "soul_b" id from the response too.
    local aSoulId = tonumber(resp:match('"soul_a"%s*:%s*{%s*"id"%s*:%s*(%d+)'))
    local bSoulId = tonumber(resp:match('"soul_b"%s*:%s*{%s*"id"%s*:%s*(%d+)'))

    local function ScheduleTurn(idx)
        if idx > #turns then return end
        local t = turns[idx]
        local creature = (t.soul_id == aSoulId) and a or b
        local delay = (idx == 1) and 0 or (3500 + math.random(2500)) -- 3.5-6s gaps
        if delay == 0 then
            if IsLiveCreature(creature) then
                pcall(function() creature:SendUnitSay(AI_MMO.client_text(t.text), 0) end)
            end
            -- Schedule remaining turns relative to this one.
            local cumulative = 0
            for k = idx + 1, #turns do
                local nt = turns[k]
                local nc = (nt.soul_id == aSoulId) and a or b
                cumulative = cumulative + 3500 + math.random(2500)
                local txt = AI_MMO.client_text(nt.text)
                if IsLiveCreature(nc) then
                    pcall(function()
                        nc:RegisterEvent(function(_e, _d, _r, x)
                            if IsLiveCreature(x) then x:SendUnitSay(txt, 0) end
                        end, cumulative, 1)
                    end)
                end
            end
        end
    end
    ScheduleTurn(1)
end

local function ChatterFor(player)
    if not player or not player:IsInWorld() then return end
    if chatterInflightCount >= MAX_CHATTER_INFLIGHT then return end

    local creatures = player:GetCreaturesInRange(35)
    if not creatures or #creatures < 2 then return end

    local souls = {}
    for _, c in ipairs(creatures) do
        if IsSoulCreature(c) then souls[#souls + 1] = c end
    end
    if #souls < 2 then return end

    local i = math.random(#souls)
    local j = math.random(#souls - 1)
    if j >= i then j = j + 1 end
    local a, b = souls[i], souls[j]
    local aGuid, bGuid = a:GetDBTableGUIDLow(), b:GetDBTableGUIDLow()
    local low, high = math.min(aGuid, bGuid), math.max(aGuid, bGuid)
    local pairKey = tostring(low) .. ":" .. tostring(high)
    if chatterInflight[pairKey] then return end

    chatterInflight[pairKey] = true
    chatterInflightCount = chatterInflightCount + 1
    AI_MMO.sidecar_post_async("/soul/interaction", {
        soul_a_creature_guid = aGuid,
        soul_b_creature_guid = bGuid,
    }, nil, function(status, resp)
        chatterInflight[pairKey] = nil
        chatterInflightCount = math.max(0, chatterInflightCount - 1)
        if status < 200 or status >= 300 then return end
        ApplyChatterResponse(a, b, resp)
    end)
end

-- Global tick — iterate online players and roll for chatter near each.
local function GlobalTick()
    local players = GetPlayersInWorld and GetPlayersInWorld()
    if not players then return end
    for _, p in ipairs(players) do
        -- Each player has ~50% chance to fire chatter near them this tick,
        -- so two adjacent players don't double-fire on the same souls every
        -- time, and the cadence varies naturally.
        if not AI_MMO.is_playerbot_session(p) and math.random() < 0.5 then
            ChatterFor(p)
        end
    end
end

-- CreateLuaEvent fires globally regardless of player state.
-- 60s tick; per-player roll inside. 0 = unlimited repeats.
CreateLuaEvent(GlobalTick, 60000, 0)

-- Also kick a one-shot 15s after script load so the user gets quick
-- feedback right after a reload.
CreateLuaEvent(GlobalTick, 15000, 1)

print("[ai-mmo] soul_chatter.lua loaded; global chatter tick every 60s")
