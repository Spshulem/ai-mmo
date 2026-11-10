--[[
  Per-soul autonomous decision tick.

  Every ~30s, for each online player, find soul-tagged creatures within
  ~50y. For each soul whose decision cooldown has elapsed, ask the sidecar
  what to do (idle | walk_to_soul | start_conversation | return_home |
  wander | rest) and execute the result.

  Cost discipline:
   - We only fire ticks for souls within range of an online player. With
     ~10-20 nearby souls and a 30s cadence, that's ~20-40 LLM calls/min
     during active play, near-zero when nobody's around.
   - Each soul has its own per-soul cooldown so a hot zone with lots of
     ticks doesn't spam any individual.

  Visible result: souls walk toward each other, start conversations on
  their own, occasionally return home, occasionally rest. The world feels
  like it isn't waiting on the player.
--]]

-- The unified soul adapter (01_soul_adapter.lua) owns this feature when enabled.
if AI_MMO.adapter_owns("decide") then return end

local AI_MMO_GUID_MIN = 5400000
local AI_MMO_ENTRY_MIN = 80000
local AI_MMO_ENTRY_MAX = 99999

local DECIDE_TICK_MS = 15000              -- global tick interval
local PER_SOUL_COOLDOWN_SEC = 20          -- min seconds between decisions for one soul
local SOUL_DECIDE_RANGE = 50              -- find soul creatures within this range of player
local MAX_DECISIONS_PER_TICK = 5          -- cap async requests admitted per tick
local MAX_DECISIONS_INFLIGHT = 5          -- bound outstanding decision callbacks
local MAX_CONCURRENT_FOLLOWERS = 2        -- per player, hard cap on souls actively following
local decisionInflight = {}               -- creature_guid -> true
local decisionInflightCount = 0
local conversationInflight = {}           -- sorted creature-guid pair -> true
local approachChatInflight = {}            -- creature_guid -> true

-- Track who's currently following whom so we don't have a clown car of
-- NPCs all converging on the same point.
-- Keys are player_guid; values are tables of creature_guid → expires-at.
local followers = {}

local function ActiveFollowerCount(playerGuid)
    local set = followers[playerGuid]
    if not set then return 0 end
    local now = os.time()
    local count = 0
    for cguid, expires in pairs(set) do
        if expires > now then count = count + 1
        else set[cguid] = nil end -- expired
    end
    return count
end

local function RegisterFollower(creature, player, ttlSec)
    local pid = player:GetGUIDLow()
    followers[pid] = followers[pid] or {}
    followers[pid][creature:GetDBTableGUIDLow()] = os.time() + (ttlSec or 25)
end

local function DropFollower(creature, playerGuid)
    if not creature or not playerGuid then return end
    local pid = playerGuid
    if followers[pid] then
        followers[pid][creature:GetDBTableGUIDLow()] = nil
    end
end

-- Per-soul next-allowed timestamp.
local nextAllowed = {}                    -- creature_guid -> unix seconds

local function IsSoulCreature(creature)
    local guid = creature:GetDBTableGUIDLow()
    if not guid or guid < AI_MMO_GUID_MIN then return false end
    local entry = creature:GetEntry()
    return entry >= AI_MMO_ENTRY_MIN and entry <= AI_MMO_ENTRY_MAX
end

local function IsInWorld(unit)
    if not unit or not unit.IsInWorld then return false end
    local ok, value = pcall(function() return unit:IsInWorld() end)
    return ok and value == true
end

local function IsLiveCreature(creature)
    if not IsInWorld(creature) or not creature.IsAlive then return false end
    local ok, value = pcall(function() return creature:IsAlive() end)
    return ok and value == true
end

local function TimeOfDay()
    local h = tonumber(os.date("%H"))
    if h < 5 or h >= 22 then return "night" end
    if h < 12 then return "morning" end
    if h < 17 then return "afternoon" end
    return "evening"
end

-- Speak deferred (used for the "B speaks back 4s after A" pattern in start_conversation).
local function SpeakDeferred(line)
    line = AI_MMO.client_text(line)
    return function(_eId, _d, _r, c)
        if c and c:IsAlive() then c:SendUnitSay(line, 0) end
    end
end

local function StartConversationWith(speaker, target)
    -- Reuse the existing /soul/interaction route so the two souls produce a
    -- proper paired exchange rather than just one line.
    local speakerGuid = speaker:GetDBTableGUIDLow()
    local targetGuid = target:GetDBTableGUIDLow()
    local low, high = math.min(speakerGuid, targetGuid), math.max(speakerGuid, targetGuid)
    local pairKey = tostring(low) .. ":" .. tostring(high)
    if conversationInflight[pairKey] then return end
    conversationInflight[pairKey] = true

    AI_MMO.sidecar_post_async("/soul/interaction", {
        soul_a_creature_guid = speakerGuid,
        soul_b_creature_guid = targetGuid,
    }, nil, function(status, resp)
        conversationInflight[pairKey] = nil
        if status < 200 or status >= 300 or not resp then return end
        if not IsLiveCreature(speaker) or not IsLiveCreature(target) then return end
        local lineA = AI_MMO.json_get_string(resp, "line_a")
        local lineB = AI_MMO.json_get_string(resp, "line_b")
        if not lineA or lineA == "" then return end
        pcall(function() speaker:SendUnitSay(AI_MMO.client_text(lineA), 0) end)
        if lineB and lineB ~= "" then
            pcall(function() target:RegisterEvent(SpeakDeferred(lineB), 4000, 1) end)
        end
    end)
end

-- Clear random-wander generator before issuing a purposeful move. Otherwise
-- AC's random movement keeps yanking the creature back into its wander
-- circle and our MoveFollow / MoveTo barely registers visually.
local function ClearWander(creature)
    pcall(function() creature:SetWanderRadius(0.0) end)
    pcall(function() creature:SetDefaultMovementType(0) end)  -- IDLE_MOTION_TYPE
end

-- Restore wander after we want them to settle again.
local function RestoreWander(creature)
    pcall(function() creature:SetDefaultMovementType(1) end)  -- RANDOM_MOTION_TYPE
    pcall(function() creature:SetWanderRadius(4.0) end)
end

local function ExecuteIntent(creature, intent, targetCreatureGuid, targetPlayerGuid, targetCoords, allCreatures, allPlayers)
    print(string.format("[ai-mmo] %s decides: %s",
        creature:GetName() or "?", tostring(intent)))

    if intent == "idle" then
        return
    elseif intent == "wander" then
        RestoreWander(creature)
        pcall(function() creature:MoveRandom(4.0) end)
    elseif intent == "rest" then
        ClearWander(creature)
        pcall(function() creature:SetStandState(1) end)
        pcall(function() creature:MoveIdle() end)
    elseif intent == "return_home" then
        ClearWander(creature)
        pcall(function() creature:SetStandState(0) end)
        pcall(function() creature:MoveHome() end)
        -- Restore wander after they're back home.
        creature:RegisterEvent(function(_e, _d, _r, c) RestoreWander(c) end, 8000, 1)
    elseif intent == "errand" then
        ClearWander(creature)
        pcall(function() creature:SetStandState(0) end)
        local x, y, z = creature:GetX(), creature:GetY(), creature:GetZ()
        local angle = math.random() * 2 * math.pi
        local dist = 12 + math.random() * 6
        local nx = x + math.cos(angle) * dist
        local ny = y + math.sin(angle) * dist
        pcall(function() creature:MoveTo(0, nx, ny, z) end)
        -- After ~12s, allow wander again so they don't stand frozen.
        creature:RegisterEvent(function(_e, _d, _r, c) RestoreWander(c) end, 12000, 1)
    elseif (intent == "go_home" or intent == "go_to_work" or intent == "go_to_social")
       and targetCoords then
        ClearWander(creature)
        pcall(function() creature:SetStandState(0) end)
        pcall(function()
            creature:MoveTo(0, targetCoords.x, targetCoords.y, targetCoords.z)
        end)

        -- Announce intent so the player understands the movement.
        local lines = {
            go_home    = {"*off to the house*", "*heading home*", "*back to mind the place*", "*best be home before dark*", "*time I was back*"},
            go_to_work = {"*off to work*", "*back to it*", "*can't sit idle all day*", "*time to earn the day*", "*work calls*"},
            go_to_social = {"*off for a pint*", "*to the inn for a bit*", "*time for a sit-down at the lane*", "*could do with company*", "*to the hearth*"},
        }
        local pool = lines[intent]
        if pool then
            local line = pool[math.random(#pool)]
            pcall(function() creature:SendUnitSay(AI_MMO.client_text(line), 0) end)
        end

        -- Once they arrive, allow wander so they don't lock-stand.
        creature:RegisterEvent(function(_e, _d, _r, c) RestoreWander(c) end, 30000, 1)
    elseif intent == "approach_player" and targetPlayerGuid then
        for _, p in ipairs(allPlayers) do
            if p:GetGUIDLow() == targetPlayerGuid then
                -- Hard cap: only N souls can be actively approaching one
                -- player at a time. Anyone over the cap downgrades to wander.
                if ActiveFollowerCount(targetPlayerGuid) >= MAX_CONCURRENT_FOLLOWERS then
                    pcall(function() creature:MoveRandom(4.0) end)
                    return
                end
                ClearWander(creature)
                pcall(function() creature:SetStandState(0) end)
                -- Stagger angle + distance per soul so they don't pile up.
                -- Angle in radians, distance 2.5-4.0y.
                local guid = creature:GetDBTableGUIDLow()
                local angle = ((guid * 47) % 360) * math.pi / 180.0
                local dist = 2.5 + ((guid * 13) % 4) * 0.5
                pcall(function() creature:MoveFollow(p, dist, angle) end)
                RegisterFollower(creature, p, 25)

                -- After 6-12s of approach, fire one unsolicited line so the
                -- player understands why this soul came over. Then drop the
                -- follower slot and let wander/decide-loop resume.
                local capturedPlayer = p
                creature:RegisterEvent(function(_e, _d, _r, c)
                    if not IsLiveCreature(c) or not IsInWorld(capturedPlayer) then return end
                    local creatureGuid = c:GetDBTableGUIDLow()
                    if approachChatInflight[creatureGuid] then return end
                    -- Trigger an in-character unsolicited /say via /npc/talk
                    -- with a synthetic prompt so we get a persona-grounded line.
                    local body = {
                        creature_guid = creatureGuid,
                        player_guid = capturedPlayer:GetGUIDLow(),
                        player_name = capturedPlayer:GetName(),
                        player_message = "(you walked up to them — open with one short in-character line that gives a reason for approaching)",
                    }
                    approachChatInflight[creatureGuid] = true
                    AI_MMO.sidecar_post_async("/npc/talk", body, nil, function(status, resp)
                        approachChatInflight[creatureGuid] = nil
                        if status < 200 or status >= 300 or not resp then return end
                        if not IsLiveCreature(c) then return end
                        local say = AI_MMO.json_get_string(resp, "say")
                        if say and say ~= "" then
                            pcall(function() c:SendUnitSay(AI_MMO.client_text(say), 0) end)
                        end
                    end)
                end, math.random(6000, 12000), 1)

                creature:RegisterEvent(function(_e, _d, _r, c)
                    if not IsLiveCreature(c) then return end
                    DropFollower(c, targetPlayerGuid)
                    RestoreWander(c)
                end, 25000, 1)
                return
            end
        end
    elseif intent == "walk_to_soul" and targetCreatureGuid then
        for _, c in ipairs(allCreatures) do
            if c:GetDBTableGUIDLow() == targetCreatureGuid then
                ClearWander(creature)
                pcall(function() creature:SetStandState(0) end)
                pcall(function() creature:MoveFollow(c, 2.5, 0.0) end)
                creature:RegisterEvent(function(_e, _d, _r, cc) RestoreWander(cc) end, 20000, 1)
                return
            end
        end
    elseif intent == "start_conversation" and targetCreatureGuid then
        for _, c in ipairs(allCreatures) do
            if c:GetDBTableGUIDLow() == targetCreatureGuid then
                StartConversationWith(creature, c)
                return
            end
        end
    end
end

local function DecideOne(creature, nearbySouls, allCreatures, nearbyPlayers)
    local guid = creature:GetDBTableGUIDLow()
    local now = os.time()
    if nextAllowed[guid] and nextAllowed[guid] > now then return end
    if decisionInflight[guid] or decisionInflightCount >= MAX_DECISIONS_INFLIGHT then
        return false
    end
    nextAllowed[guid] = now + PER_SOUL_COOLDOWN_SEC

    local nearby = {}
    for _, n in ipairs(nearbySouls) do
        if n ~= creature then
            nearby[#nearby + 1] = {
                creature_guid = n:GetDBTableGUIDLow(),
                soul_id = 0,
                name = n:GetName() or "?",
                distance = creature:GetDistance(n),
            }
        end
    end
    local players = {}
    for _, p in ipairs(nearbyPlayers or {}) do
        local d = creature:GetDistance(p)
        if d <= 40 then
            players[#players + 1] = {
                player_guid = p:GetGUIDLow(),
                name = p:GetName() or "Adventurer",
                distance = d,
            }
        end
    end

    local body = {
        creature_guid = guid,
        nearby = nearby,
        players = players,
        current_x = creature:GetX(),
        current_y = creature:GetY(),
        time_of_day = TimeOfDay(),
    }
    decisionInflight[guid] = true
    decisionInflightCount = decisionInflightCount + 1
    local queued = AI_MMO.sidecar_post_async("/soul/decide", body, nil,
        function(status, resp)
            decisionInflight[guid] = nil
            decisionInflightCount = math.max(0, decisionInflightCount - 1)
            if status < 200 or status >= 300 or not resp then
                nextAllowed[guid] = os.time() + 5
                return
            end
            if not IsLiveCreature(creature) then return end

            local intent = AI_MMO.json_get_string(resp, "intent")
            if not intent or intent == "" then return end
            local targetCreatureGuid = tonumber(resp:match('"target_creature_guid"%s*:%s*(%d+)'))
            local targetPlayerGuid = tonumber(resp:match('"target_player_guid"%s*:%s*(%d+)'))
            local tx = tonumber(resp:match('"target_x"%s*:%s*(%-?[%d%.]+)'))
            local ty = tonumber(resp:match('"target_y"%s*:%s*(%-?[%d%.]+)'))
            local tz = tonumber(resp:match('"target_z"%s*:%s*(%-?[%d%.]+)'))
            local targetCoords = (tx and ty and tz) and { x = tx, y = ty, z = tz } or nil

            local liveSouls, livePlayers = {}, {}
            for _, soul in ipairs(nearbySouls) do
                if IsLiveCreature(soul) then liveSouls[#liveSouls + 1] = soul end
            end
            for _, player in ipairs(nearbyPlayers or {}) do
                if IsInWorld(player) then livePlayers[#livePlayers + 1] = player end
            end
            ExecuteIntent(creature, intent, targetCreatureGuid, targetPlayerGuid,
                targetCoords, liveSouls, livePlayers)
        end)
    return queued == true
end

local function Tick()
    local players = GetPlayersInWorld and GetPlayersInWorld() or nil
    if not players or #players == 0 then return end

    local humans = {}
    for _, player in ipairs(players) do
        if player and player:IsInWorld() and not AI_MMO.is_playerbot_session(player) then
            humans[#humans + 1] = player
        end
    end
    if #humans == 0 then return end

    -- Aggregate unique souls in range across real players (deduped by guid).
    local seen = {}
    local soulCreatures = {}
    for _, player in ipairs(humans) do
        if player and player:IsInWorld() then
            local creatures = player:GetCreaturesInRange(SOUL_DECIDE_RANGE)
            if creatures then
                for _, c in ipairs(creatures) do
                    if IsSoulCreature(c) then
                        local guid = c:GetDBTableGUIDLow()
                        if not seen[guid] then
                            seen[guid] = true
                            soulCreatures[#soulCreatures + 1] = c
                        end
                    end
                end
            end
        end
    end
    if #soulCreatures < 1 then return end

    -- Cap how many asynchronous /soul/decide calls we admit per tick and in
    -- total so a crowded zone cannot exhaust ALE's bounded worker queue. We
    -- prioritize souls closest to a player (most-visible decisions first).
    -- Also: souls without a player nearby get deprioritized — agentic
    -- behavior is meaningless if no human is around to see it.
    local function distToNearestPlayer(c)
        local best = math.huge
        for _, p in ipairs(humans) do
            if p and p:IsInWorld() then
                local d = c:GetDistance(p)
                if d < best then best = d end
            end
        end
        return best
    end
    local now = os.time()
    local candidates = {}
    for _, c in ipairs(soulCreatures) do
        local guid = c:GetDBTableGUIDLow()
        if not (nextAllowed[guid] and nextAllowed[guid] > now) then
            candidates[#candidates + 1] = { c = c, d = distToNearestPlayer(c) }
        end
    end
    table.sort(candidates, function(a, b) return a.d < b.d end)

    local decisions = 0
    for _, entry in ipairs(candidates) do
        if decisions >= MAX_DECISIONS_PER_TICK then break end
        local c = entry.c
        local neighbors = {}
        for _, other in ipairs(soulCreatures) do
            if other ~= c and c:GetDistance(other) <= SOUL_DECIDE_RANGE then
                neighbors[#neighbors + 1] = other
            end
        end
        local nearPlayers = {}
        for _, p in ipairs(humans) do
            if p and p:IsInWorld() and c:GetDistance(p) <= 40 then
                nearPlayers[#nearPlayers + 1] = p
            end
        end
        if DecideOne(c, neighbors, soulCreatures, nearPlayers) then
            decisions = decisions + 1
        end
    end
end

CreateLuaEvent(Tick, DECIDE_TICK_MS, 0)

-- One-shot 10s after load so we get fast feedback after a reload.
CreateLuaEvent(Tick, 10000, 1)

print("[ai-mmo] soul_decide.lua loaded; tick every " .. (DECIDE_TICK_MS / 1000) .. "s")
