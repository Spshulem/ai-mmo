--[[
  RTS skirmish — match lifecycle.

  Whisper grammar (sender = player issuing command, replies via SendBroadcastMessage):
    rts challenge <name>          - invite by character name
    rts accept                    - accept pending invite
    rts decline                   - decline
    rts surrender                 - forfeit
    rts status                    - print resources / units / buildings
    rts blueprints                - list build/train costs

  After accept, both players are TP'd to the arena, given a TH + 3 workers
  + resource nodes are spawned. Match ends when either TH hits 0 HP.
--]]

RTS = RTS or {}
RTS.MATCHES = RTS.MATCHES or {}        -- match_id -> table
RTS.BY_PLAYER = RTS.BY_PLAYER or {}    -- player_guid -> match_id

if not (AI_MMO and AI_MMO.LEGACY_RTS_ENABLED) then
    print("[ai-mmo] legacy rts_match.lua disabled")
    return
end

local TICK_INTERVAL_MS = 3000

local function trim(s)
    if type(s) ~= "string" then return "" end
    s = s:gsub("^%s+", "")
    s = s:gsub("%s+$", "")
    return s
end

local function CopperToString(c)
    c = tonumber(c) or 0
    local g = math.floor(c / 10000)
    local s = math.floor((c % 10000) / 100)
    if g > 0 then return string.format("%dg %ds", g, s) end
    return string.format("%ds", s)
end

local function SidecarGet(path)
    local cmd = string.format('curl -sS --max-time 5 %q', AI_MMO.SIDECAR_URL .. path)
    local h = io.popen(cmd); if not h then return nil end
    local r = h:read("*a"); h:close(); return r
end

-- Pull integer from a JSON blob with a key match.
local function jget_int(json, key)
    local v = json:match('"' .. key .. '"%s*:%s*(%-?%d+)')
    return v and tonumber(v) or nil
end

local function jget_str(json, key)
    return AI_MMO.json_get_string(json, key)
end

-- Brace-balanced extractor for nested JSON objects.
local function jget_obj(json, key)
    local s, e = json:find('"' .. key .. '"%s*:%s*{')
    if not s then return nil end
    local startBrace = json:find('{', e)
    if not startBrace then return nil end
    local depth = 1
    local pos = startBrace + 1
    while depth > 0 and pos <= #json do
        local ch = json:sub(pos, pos)
        if ch == '{' then depth = depth + 1
        elseif ch == '}' then depth = depth - 1 end
        pos = pos + 1
    end
    return json:sub(startBrace, pos - 1)
end

-- Find a player by name across the world. Eluna provides GetPlayerByName.
local function FindPlayerByName(name)
    if not name or name == "" then return nil end
    local p = nil
    pcall(function() p = GetPlayerByName(name) end)
    return p
end

-- ---------- arena seeding (after accept) ----------

-- WorldObject-based spawn helpers. Prefer Player:SummonGameObject /
-- Player:SummonCreature (work reliably in this fork). Map-level methods
-- and PerformIngameSpawn fall through if available, but typically the
-- WorldObject:Summon* methods are the right ones.
local function _trySpawnGobj(worldObj, mapId, entry, x, y, z, o)
    local g = nil
    if worldObj and worldObj.SummonGameObject then
        pcall(function() g = worldObj:SummonGameObject(entry, x, y, z, o or 0, 0) end)
        if g then return g end
    end
    if worldObj and worldObj.GetMap then
        local map = worldObj:GetMap()
        if map and map.SpawnGameObject then
            pcall(function() g = map:SpawnGameObject(entry, x, y, z, o or 0, 0) end)
            if g then return g end
        end
    end
    pcall(function()
        g = PerformIngameSpawn(2, entry, mapId, 0, x, y, z, o or 0, false, 0, 0)
    end)
    return g
end

-- mod-ale fork exposes WorldObject:SpawnCreature (NOT SummonCreature).
local function _trySpawnCreature(worldObj, mapId, entry, x, y, z, o)
    local c = nil
    if worldObj and worldObj.SpawnCreature then
        pcall(function() c = worldObj:SpawnCreature(entry, x, y, z, o or 0, 8, 0) end)
    end
    return c
end

local function SpawnNode(worldObj, mapId, kind, x, y, z)
    local entry = (kind == "wood") and 175566 or 175557
    local g = _trySpawnGobj(worldObj, mapId, entry, x, y, z, 0)
    return g
end

local function SpawnBuilding(worldObj, mapId, gobj_entry, x, y, z, o)
    local g = _trySpawnGobj(worldObj, mapId, gobj_entry, x, y, z, o or 0)
    print(string.format("[ai-mmo] SpawnBuilding entry=%d map=%d xyz=(%.0f,%.0f,%.0f) result=%s",
        gobj_entry, mapId, x, y, z, g and "OK" or "FAIL"))
    return g
end

local function SpawnUnit(worldObj, mapId, creature_entry, x, y, z, o)
    local c = _trySpawnCreature(worldObj, mapId, creature_entry, x, y, z, o or 0)
    print(string.format("[ai-mmo] SpawnUnit entry=%d map=%d xyz=(%.0f,%.0f,%.0f) result=%s",
        creature_entry, mapId, x, y, z, c and "OK" or "FAIL"))
    return c
end

local function GobjGuid(g)
    if not g then return 0 end
    if g.GetDBTableGUIDLow then
        local v = g:GetDBTableGUIDLow(); if v and v > 0 then return v end
    end
    if g.GetGUIDLow then return g:GetGUIDLow() or 0 end
    return 0
end

local function CreatureGuid(c)
    if not c then return 0 end
    if c.GetGUIDLow then return c:GetGUIDLow() or 0 end
    return 0
end

-- Look up a player by guid_low across all online players.
local function FindPlayerByGUIDLow(guid)
    local players = GetPlayersInWorld and GetPlayersInWorld() or {}
    for _, p in ipairs(players) do
        if p:GetGUIDLow() == guid then return p end
    end
    return nil
end

local function SeedArena(matchId, arena, playerA, playerB)
    -- Resolve players (must both be online to TP)
    if not playerA or not playerB or not playerA:IsInWorld() or not playerB:IsInWorld() then
        return false, "both players must be online"
    end

    local guidA = playerA:GetGUIDLow()
    local guidB = playerB:GetGUIDLow()
    local crossMap = (playerA:GetMapId() ~= arena.map) or (playerB:GetMapId() ~= arena.map)

    -- Teleport both
    pcall(function() playerA:Teleport(arena.map, arena.base_a.x, arena.base_a.y, arena.base_a.z, arena.base_a.o) end)
    pcall(function() playerB:Teleport(arena.map, arena.base_b.x, arena.base_b.y, arena.base_b.z, arena.base_b.o) end)

    -- Deferred spawn — gives cross-map teleports time to settle.
    local function doSeed()
        local pA = FindPlayerByGUIDLow(guidA)
        local pB = FindPlayerByGUIDLow(guidB)
        if not pA or not pB or not pA:IsInWorld() or not pB:IsInWorld() then
            print("[ai-mmo] SeedArena: a player left; aborting")
            return
        end
        local mapId = arena.map
        local map = pA:GetMap()
        local function gz(x, y, fallback)
            local h = fallback or 0
            if map and map.GetHeight then
                pcall(function()
                    local r = map:GetHeight(1, x, y, 5000)
                    if r and r > -200000 then h = r end
                end)
            end
            return h
        end

        local seedBuildings, seedUnits, seedNodes = {}, {}, {}
        local azA, azB = gz(arena.base_a.x, arena.base_a.y, arena.base_a.z),
                         gz(arena.base_b.x, arena.base_b.y, arena.base_b.z)
        local thA = SpawnBuilding(pA, mapId, 19006, arena.base_a.x, arena.base_a.y, azA, arena.base_a.o)
        local thB = SpawnBuilding(pB, mapId, 19006, arena.base_b.x, arena.base_b.y, azB, arena.base_b.o)
        if thA then table.insert(seedBuildings, {
            owner_guid = guidA, kind = "town_hall", gobj_guid = GobjGuid(thA), map = mapId,
            x = arena.base_a.x, y = arena.base_a.y, z = azA, o = arena.base_a.o }) end
        if thB then table.insert(seedBuildings, {
            owner_guid = guidB, kind = "town_hall", gobj_guid = GobjGuid(thB), map = mapId,
            x = arena.base_b.x, y = arena.base_b.y, z = azB, o = arena.base_b.o }) end

        local function spawnWorkers(player, base, ownerGuid)
            for i = 1, 3 do
                local off = (i - 2) * 4
                local wz = gz(base.x + 4, base.y + off, base.z)
                local c = SpawnUnit(player, mapId, 1308, base.x + 4, base.y + off, wz, base.o)
                if c then table.insert(seedUnits, {
                    owner_guid = ownerGuid, kind = "worker", creature_guid = CreatureGuid(c) }) end
            end
        end
        spawnWorkers(pA, arena.base_a, guidA)
        spawnWorkers(pB, arena.base_b, guidB)

        for _, n in ipairs(arena.nodes) do
            local nz = gz(n.x, n.y, n.z)
            local g = SpawnNode(pA, mapId, n.kind, n.x, n.y, nz)
            if g then table.insert(seedNodes, {
                kind = n.kind, gobj_guid = GobjGuid(g), map = mapId,
                x = n.x, y = n.y, z = nz }) end
        end

        local body = AI_MMO.json_encode({
            match_id = matchId, buildings = seedBuildings,
            units = seedUnits, nodes = seedNodes,
        })
        local tmp = os.tmpname()
        local f = io.open(tmp, "w"); if f then f:write(body); f:close() end
        local cmd = string.format(
            'curl -sS --max-time 8 -X POST -H "content-type: application/json" --data-binary @%q %q',
            tmp, AI_MMO.SIDECAR_URL .. "/rts/match/seed")
        local h = io.popen(cmd); if h then h:read("*a"); h:close() end
        os.remove(tmp)

        RTS.MATCHES[matchId] = {
            match_id = matchId, player_a_guid = guidA, player_b_guid = guidB,
            arena = arena, units = {}, buildings = {}, nodes = {},
        }
        RTS.BY_PLAYER[guidA] = matchId
        RTS.BY_PLAYER[guidB] = matchId
        pcall(function() pA:SetScale(2.5) end)
        pcall(function() pB:SetScale(2.5) end)
        pA:SendBroadcastMessage("[RTS] Match begins! Use the AI-RTS HUD buttons.")
        pB:SendBroadcastMessage("[RTS] Match begins! Use the AI-RTS HUD buttons.")
    end

    CreateLuaEvent(function() pcall(doSeed) end, crossMap and 900 or 250, 1)
    return true
end

-- ---------- match status display ----------

local function ShowStatus(player)
    local matchId = RTS.BY_PLAYER[player:GetGUIDLow()]
    if not matchId then
        player:SendBroadcastMessage("[RTS] You're not in a match. 'rts challenge <name>' to start.")
        return
    end
    local resp = SidecarGet("/rts/state?match_id=" .. matchId)
    if not resp or resp == "" then
        player:SendBroadcastMessage("[RTS] State unavailable.")
        return
    end
    -- Find this player's row in states[]
    local guid = player:GetGUIDLow()
    local stateBlock = resp:match('"states"%s*:%s*%[(.-)%]')
    local mine
    if stateBlock then
        for entry in stateBlock:gmatch("{(.-)}") do
            local pid = tonumber(entry:match('"player_guid"%s*:%s*(%d+)') or "0")
            if pid == guid then mine = entry; break end
        end
    end
    if not mine then
        player:SendBroadcastMessage("[RTS] State row missing.")
        return
    end
    local gold = jget_int(mine, "gold") or 0
    local wood = jget_int(mine, "wood") or 0
    local stone = jget_int(mine, "stone") or 0
    local food = jget_int(mine, "food") or 0
    local foodCap = jget_int(mine, "food_cap") or 0

    -- Count my units & buildings
    local myUnits, myBuildings = 0, 0
    local unitsBlock = resp:match('"units"%s*:%s*%[(.-)%]')
    if unitsBlock then
        for u in unitsBlock:gmatch("{(.-)}") do
            local oid = tonumber(u:match('"owner_guid"%s*:%s*(%d+)') or "0")
            if oid == guid then myUnits = myUnits + 1 end
        end
    end
    local buildBlock = resp:match('"buildings"%s*:%s*%[(.-)%]')
    if buildBlock then
        for b in buildBlock:gmatch("{(.-)}") do
            local oid = tonumber(b:match('"owner_guid"%s*:%s*(%d+)') or "0")
            if oid == guid then myBuildings = myBuildings + 1 end
        end
    end
    player:SendBroadcastMessage(string.format(
        "[RTS] G:%d  W:%d  S:%d  Food:%d/%d  Units:%d  Buildings:%d",
        gold, wood, stone, food, foodCap, myUnits, myBuildings))
    -- Structured line for the AIRTSHud addon
    player:SendBroadcastMessage(string.format(
        "[RTS-STATE] gold=%d wood=%d stone=%d food=%d cap=%d units=%d buildings=%d",
        gold, wood, stone, food, foodCap, myUnits, myBuildings))
end

local function ShowBlueprints(player)
    player:SendBroadcastMessage("[RTS] Blueprints (cost gold/wood/stone, build s, hp):")
    player:SendBroadcastMessage("  Buildings:")
    player:SendBroadcastMessage("    barracks    0/200/0   30s  HP800")
    player:SendBroadcastMessage("    lumber_mill 50/100/0  20s  HP600  (wood income)")
    player:SendBroadcastMessage("    tower       50/50/100 25s  HP1000 (auto-attacks)")
    player:SendBroadcastMessage("  Units:")
    player:SendBroadcastMessage("    worker  50/0/0   15s  HP100  gathers + builds")
    player:SendBroadcastMessage("    grunt   100/50/0 25s  HP250  melee dmg25")
    player:SendBroadcastMessage("    archer  75/100/0 25s  HP150  range dmg20")
end

-- ---------- whisper command dispatch ----------

local PendingChallenges = {}  -- target_guid -> {match_id, challenger_guid, expires_at}

local function HandleChallenge(sender, opponentName)
    local target = FindPlayerByName(opponentName)
    if not target or not target:IsInWorld() then
        sender:SendBroadcastMessage("[RTS] '" .. opponentName .. "' is not online.")
        return
    end
    if target:GetGUIDLow() == sender:GetGUIDLow() then
        sender:SendBroadcastMessage("[RTS] You can't challenge yourself.")
        return
    end
    local resp = AI_MMO.sidecar_post("/rts/match/challenge", {
        challenger_guid = sender:GetGUIDLow(),
        opponent_guid = target:GetGUIDLow(),
    })
    if not resp or resp:find('"error"') then
        local err = jget_str(resp or "", "error") or "couldn't challenge"
        sender:SendBroadcastMessage("[RTS] " .. err)
        return
    end
    local matchId = jget_int(resp, "match_id")
    if not matchId then return end
    PendingChallenges[target:GetGUIDLow()] = {
        match_id = matchId,
        challenger_guid = sender:GetGUIDLow(),
        expires_at = os.time() + 60,
    }
    sender:SendBroadcastMessage(string.format("[RTS] Challenge sent to %s.", opponentName))
    target:SendBroadcastMessage(string.format(
        "[RTS] %s challenges you to a skirmish! Whisper 'rts accept' or 'rts decline' (60s).",
        sender:GetName()))
end

local function HandleSolo(sender, arenaId, difficulty)
    if not sender or not sender:IsInWorld() then return end
    local resp = AI_MMO.sidecar_post("/rts/match/solo", {
        player_guid = sender:GetGUIDLow(),
        arena_id = arenaId or 1,
        difficulty = difficulty or "normal",
    })
    if not resp or resp:find('"error"') then
        local err = jget_str(resp or "", "error") or "couldn't start solo"
        sender:SendBroadcastMessage("[RTS] " .. err)
        return
    end
    local matchId = jget_int(resp, "match_id")
    if not matchId then return end
    -- Parse arena (uses brace-balanced jget_obj)
    local arenaBlock = jget_obj(resp, "arena")
    local mapId = tonumber(arenaBlock and arenaBlock:match('"map"%s*:%s*(%-?%d+)') or "0")
    local function readBase(label)
        local block = arenaBlock and jget_obj(arenaBlock, label)
        if not block then return nil end
        return {
            x = tonumber(block:match('"x"%s*:%s*(%-?[%d%.]+)') or "0"),
            y = tonumber(block:match('"y"%s*:%s*(%-?[%d%.]+)') or "0"),
            z = tonumber(block:match('"z"%s*:%s*(%-?[%d%.]+)') or "0"),
            o = tonumber(block:match('"o"%s*:%s*(%-?[%d%.]+)') or "0"),
        }
    end
    local nodes = {}
    local nodesBlock = arenaBlock and arenaBlock:match('"nodes"%s*:%s*%[(.-)%]')
    if nodesBlock then
        for n in nodesBlock:gmatch("{(.-)}") do
            local kind = n:match('"kind"%s*:%s*"([^"]+)"') or "wood"
            local x = tonumber(n:match('"x"%s*:%s*(%-?[%d%.]+)') or "0")
            local y = tonumber(n:match('"y"%s*:%s*(%-?[%d%.]+)') or "0")
            local z = tonumber(n:match('"z"%s*:%s*(%-?[%d%.]+)') or "0")
            table.insert(nodes, { kind = kind, x = x, y = y, z = z })
        end
    end
    local arena = {
        map = mapId,
        base_a = readBase("base_a"),
        base_b = readBase("base_b"),
        nodes = nodes,
    }
    if not arena.base_a or not arena.base_b then
        sender:SendBroadcastMessage("[RTS] Couldn't parse arena.")
        return
    end

    -- Capture state we need across the deferred spawn closure
    local senderGuid = sender:GetGUIDLow()
    local crossMap = (sender:GetMapId() ~= arena.map)

    print(string.format("[ai-mmo] solo TP to map=%d xyz=(%.0f,%.0f,%.0f) cross-map=%s",
        arena.map, arena.base_a.x, arena.base_a.y, arena.base_a.z, tostring(crossMap)))
    pcall(function()
        sender:Teleport(arena.map, arena.base_a.x, arena.base_a.y, arena.base_a.z, arena.base_a.o)
    end)

    -- Deferred spawn — gives cross-map teleports time to settle. Same-map
    -- gets a small delay too, harmless.
    local function doSpawn()
        local p = FindPlayerByGUIDLow(senderGuid)
        if not p or not p:IsInWorld() then
            print("[ai-mmo] solo doSpawn: player not in world; aborting")
            return
        end
        if p:GetMapId() ~= arena.map then
            print(string.format("[ai-mmo] solo doSpawn: map mismatch (player=%d arena=%d), aborting",
                p:GetMapId(), arena.map))
            p:SendBroadcastMessage("[RTS] Teleport didn't land on the arena map; try again.")
            return
        end

        local seedBuildings, seedUnits, seedNodes = {}, {}, {}
        local map = p:GetMap()
        local function gz(x, y, fallback)
            local h = fallback or 0
            if map and map.GetHeight then
                pcall(function()
                    local r = map:GetHeight(1, x, y, 5000)
                    if r and r > -200000 then h = r end
                end)
            end
            return h
        end

        local pX, pY, pO = p:GetX(), p:GetY(), p:GetO()
        local pZ = gz(pX, pY, p:GetZ())
        pcall(function() p:Teleport(arena.map, pX, pY, pZ + 0.5, pO) end)

        local thX = pX + 12 * math.cos(pO)
        local thY = pY + 12 * math.sin(pO)
        local thZ = gz(thX, thY, pZ)
        local thA = SpawnBuilding(p, arena.map, 19006, thX, thY, thZ, pO + math.pi)
        if thA then
            table.insert(seedBuildings, {
                owner_guid = senderGuid, kind = "town_hall",
                gobj_guid = GobjGuid(thA), map = arena.map,
                x = thX, y = thY, z = thZ, o = pO + math.pi,
            })
        end

        local bbZ = gz(arena.base_b.x, arena.base_b.y, arena.base_b.z)
        local thB = SpawnBuilding(p, arena.map, 19006, arena.base_b.x, arena.base_b.y, bbZ, arena.base_b.o)
        if thB then
            table.insert(seedBuildings, {
                owner_guid = 0, kind = "town_hall",
                gobj_guid = GobjGuid(thB), map = arena.map,
                x = arena.base_b.x, y = arena.base_b.y, z = bbZ, o = arena.base_b.o,
            })
        end

        for i = 1, 3 do
            local angle = pO + (i - 2) * 0.8
            local wx = pX + 5 * math.cos(angle)
            local wy = pY + 5 * math.sin(angle)
            local wz = gz(wx, wy, pZ)
            local c = SpawnUnit(p, arena.map, 1308, wx, wy, wz, angle)
            if c then
                table.insert(seedUnits, {
                    owner_guid = senderGuid, kind = "worker",
                    creature_guid = CreatureGuid(c),
                })
            end
        end

        for _, n in ipairs(arena.nodes) do
            local nz = gz(n.x, n.y, n.z)
            local g = SpawnNode(p, arena.map, n.kind, n.x, n.y, nz)
            if g then
                table.insert(seedNodes, {
                    kind = n.kind, gobj_guid = GobjGuid(g), map = arena.map,
                    x = n.x, y = n.y, z = nz,
                })
            end
        end

        local body = AI_MMO.json_encode({
            match_id = matchId, buildings = seedBuildings,
            units = seedUnits, nodes = seedNodes,
        })
        local tmp = os.tmpname()
        local f = io.open(tmp, "w"); if f then f:write(body); f:close() end
        local cmd = string.format(
            'curl -sS --max-time 8 -X POST -H "content-type: application/json" --data-binary @%q %q',
            tmp, AI_MMO.SIDECAR_URL .. "/rts/match/seed")
        local h = io.popen(cmd); if h then h:read("*a"); h:close() end
        os.remove(tmp)

        RTS.MATCHES[matchId] = {
            match_id = matchId, player_a_guid = senderGuid, player_b_guid = 0,
            arena = arena, units = {}, buildings = {}, nodes = {},
        }
        RTS.BY_PLAYER[senderGuid] = matchId

        pcall(function() p:SetScale(2.5) end)
        p:SendBroadcastMessage(string.format(
            "[RTS] %s arena loaded — you stride as a titan.", arena.map == 1 and "GM Island" or "Westfall"))
        local aiCadence = ({easy=80, normal=45, hard=25})[difficulty or "normal"] or 45
        p:SendBroadcastMessage(string.format(
            "[RTS] AI difficulty: %s — sends a unit every %ds.", difficulty or "normal", aiCadence))
    end

    -- Defer 800ms (cross-map) / 200ms (same-map). Eluna CreateLuaEvent fires
    -- after the worldserver tick.
    local delayMs = crossMap and 800 or 200
    CreateLuaEvent(function() pcall(doSpawn) end, delayMs, 1)
end

local function HandleAccept(sender)
    local guid = sender:GetGUIDLow()
    local p = PendingChallenges[guid]
    if not p or p.expires_at < os.time() then
        sender:SendBroadcastMessage("[RTS] No pending challenge.")
        PendingChallenges[guid] = nil
        return
    end
    local resp = AI_MMO.sidecar_post("/rts/match/accept", {
        match_id = p.match_id,
        accepter_guid = guid,
    })
    if not resp or resp:find('"error"') then
        sender:SendBroadcastMessage("[RTS] Accept failed.")
        return
    end
    PendingChallenges[guid] = nil
    -- Parse arena info; defer to SeedArena.
    local arenaBlock = jget_obj(resp, "arena")
    local mapId = tonumber(arenaBlock and arenaBlock:match('"map"%s*:%s*(%-?%d+)') or "0")
    local function readBase(label)
        local block = arenaBlock and jget_obj(arenaBlock, label)
        if not block then return nil end
        return {
            x = tonumber(block:match('"x"%s*:%s*(%-?[%d%.]+)') or "0"),
            y = tonumber(block:match('"y"%s*:%s*(%-?[%d%.]+)') or "0"),
            z = tonumber(block:match('"z"%s*:%s*(%-?[%d%.]+)') or "0"),
            o = tonumber(block:match('"o"%s*:%s*(%-?[%d%.]+)') or "0"),
        }
    end
    local nodes = {}
    local nodesBlock = arenaBlock and arenaBlock:match('"nodes"%s*:%s*%[(.-)%]')
    if nodesBlock then
        for n in nodesBlock:gmatch("{(.-)}") do
            local kind = n:match('"kind"%s*:%s*"([^"]+)"') or "wood"
            local x = tonumber(n:match('"x"%s*:%s*(%-?[%d%.]+)') or "0")
            local y = tonumber(n:match('"y"%s*:%s*(%-?[%d%.]+)') or "0")
            local z = tonumber(n:match('"z"%s*:%s*(%-?[%d%.]+)') or "0")
            table.insert(nodes, { kind = kind, x = x, y = y, z = z })
        end
    end
    local arena = {
        map = mapId,
        base_a = readBase("base_a"),
        base_b = readBase("base_b"),
        nodes = nodes,
    }

    -- Find the challenger via match query
    local stateResp = SidecarGet("/rts/match/active?player_guid=" .. guid)
    local opponent_guid = nil
    if stateResp then
        local a = jget_int(stateResp, "player_a_guid")
        local b = jget_int(stateResp, "player_b_guid")
        opponent_guid = (a == guid) and b or a
    end
    local opponent = opponent_guid and GetPlayerByGUID and GetPlayerByGUID(opponent_guid)
    -- Eluna doesn't always expose GetPlayerByGUID; fall back to player iteration
    if not opponent then
        local players = GetPlayersInWorld and GetPlayersInWorld() or {}
        for _, pl in ipairs(players) do
            if pl:GetGUIDLow() == opponent_guid then opponent = pl; break end
        end
    end
    if not opponent or not opponent:IsInWorld() then
        sender:SendBroadcastMessage("[RTS] Opponent went offline.")
        return
    end
    -- player_a is challenger; arena.base_a goes to challenger
    local mResp = SidecarGet("/rts/match/active?player_guid=" .. guid)
    local pa = jget_int(mResp or "", "player_a_guid")
    local playerA = (pa == guid) and sender or opponent
    local playerB = (pa == guid) and opponent or sender
    local ok, errmsg = SeedArena(p.match_id, arena, playerA, playerB)
    if not ok then
        sender:SendBroadcastMessage("[RTS] " .. (errmsg or "seed failed"))
    end
end

local function HandleDecline(sender)
    local guid = sender:GetGUIDLow()
    local p = PendingChallenges[guid]
    if not p then
        sender:SendBroadcastMessage("[RTS] No pending challenge.")
        return
    end
    AI_MMO.sidecar_post("/rts/match/decline", {
        match_id = p.match_id, decliner_guid = guid,
    })
    PendingChallenges[guid] = nil
    sender:SendBroadcastMessage("[RTS] Declined.")
end

local function HandleSurrender(sender)
    local resp = AI_MMO.sidecar_post("/rts/match/surrender", {
        player_guid = sender:GetGUIDLow(),
    })
    local matchId = RTS.BY_PLAYER[sender:GetGUIDLow()]
    RTS.BY_PLAYER[sender:GetGUIDLow()] = nil
    if matchId then RTS.MATCHES[matchId] = nil end
    pcall(function() sender:SetScale(1.0) end)
    if resp and resp:find('"cleared"%s*:%s*true') then
        sender:SendBroadcastMessage("[RTS] Cleared stale match. Ready to start fresh.")
    else
        sender:SendBroadcastMessage("[RTS] You surrendered.")
    end
end

-- Shared dispatcher: takes a Player and the body text after stripping
-- "rts " prefix. Used by both the whisper hook and the .rts chat command.
local function DispatchRTS(player, rest, originalText)
    if not player or not player:IsInWorld() then return end
    rest = trim(rest or ""):lower()

    -- challenge / duel <name>
    if rest:find("^challenge%s+") or rest:find("^duel%s+") then
        local name = (originalText or ""):match("[Cc]hallenge%s+(%S+)") or
                     (originalText or ""):match("[Dd]uel%s+(%S+)")
        if name then HandleChallenge(player, name) end
        return
    end
    if rest == "solo" or rest == "test" then HandleSolo(player, 1, "normal"); return end
    -- "solo 2 hard" / "solo 1 easy" / "solo 3" etc
    local soloArena, soloDiff = rest:match("^solo%s+(%d+)%s+(%w+)")
    if soloArena then HandleSolo(player, tonumber(soloArena), soloDiff); return end
    soloArena = rest:match("^solo%s+(%d+)") or rest:match("^test%s+(%d+)")
    if soloArena then HandleSolo(player, tonumber(soloArena), "normal"); return end
    if rest == "accept" then HandleAccept(player); return end
    if rest == "decline" then HandleDecline(player); return end
    if rest == "surrender" or rest == "ff" or rest == "concede" then HandleSurrender(player); return end
    if rest == "status" or rest == "" then ShowStatus(player); return end
    if rest == "blueprints" or rest == "bp" or rest == "help" then ShowBlueprints(player); return end

    if RTS.HandleCommand then RTS.HandleCommand(player, rest, originalText or rest) end
end

-- Chat-command hook (event 42 = PLAYER_EVENT_ON_COMMAND).
-- Fires when a player types ".rts ..." in chat. Return false to consume.
local function HandleRTSChatCommand(_event, player, command)
    if not player or not command then return end
    if type(command) ~= "string" then return end
    local raw = command
    if raw:sub(1, 1) == "." then raw = raw:sub(2) end
    local lower = trim(raw):lower()
    if not lower:find("^rts") then return end
    local rest = lower:gsub("^rts%s*", "")
    DispatchRTS(player, rest, raw)
    return false   -- suppress "unknown command" from the AC handler
end
RegisterPlayerEvent(42, HandleRTSChatCommand)

print("[ai-mmo] rts_match.lua loaded")
