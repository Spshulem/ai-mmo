--[[
  RTS units: worker FSM (gather → return → deposit), combat unit attack/move,
  command dispatch (rts build / train / attack / gather / rally).

  Tick: every 3s, fetch /rts/state for each active match, drive each unit's
  next world action. Sidecar holds DB truth; this file maps DB state to
  creature MoveTo / AttackStart / damage RPCs.
--]]

RTS = RTS or {}

if not (AI_MMO and AI_MMO.LEGACY_RTS_ENABLED) then
    print("[ai-mmo] legacy rts_units.lua disabled")
    return
end
RTS.MATCHES = RTS.MATCHES or {}
RTS.BY_PLAYER = RTS.BY_PLAYER or {}
RTS.UNIT_CREATURE = RTS.UNIT_CREATURE or {}     -- unit_id -> creature
RTS.GUID_UNIT = RTS.GUID_UNIT or {}             -- creature_guid -> unit_id
RTS.BUILDING_GOBJ = RTS.BUILDING_GOBJ or {}     -- building_id -> gobj
RTS.GUID_BUILDING = RTS.GUID_BUILDING or {}     -- gobj_guid -> building_id
RTS.NODE_GOBJ = RTS.NODE_GOBJ or {}             -- node_id -> gobj

local TICK_MS = 3000
local CHOP_RANGE = 6
local DEPOSIT_RANGE = 6
local BUILD_RANGE = 6
local ATTACK_RANGE_MELEE = 4
local CARRY_CAP = 10
local WORKER_CHOP_QTY = 5

-- Emote ids for visual feedback
local EMOTE_WORK_AXE   = 233   -- chopping wood
local EMOTE_WORK_PICK  = 234   -- mining stone
local EMOTE_WORK       = 173   -- generic hammer (building)
local EMOTE_CHEER      = 4     -- celebration
local EMOTE_ROAR       = 53    -- battle cry

-- Gameobject entries for effects
local GO_BLACK_SMOKE = 1604    -- construction smoke
local GO_FIRE        = 1766    -- destruction fire
local GO_BONFIRE     = 1831    -- celebration fire

local function jget_int(s, k)
    local v = s:match('"' .. k .. '"%s*:%s*(%-?%d+)')
    return v and tonumber(v) or nil
end
local function jget_float(s, k)
    local v = s:match('"' .. k .. '"%s*:%s*(%-?[%d%.]+)')
    return v and tonumber(v) or nil
end
local function jget_str(s, k) return AI_MMO.json_get_string(s, k) end

local function SidecarGet(path)
    local cmd = string.format('curl -sS --max-time 5 %q', AI_MMO.SIDECAR_URL .. path)
    local h = io.popen(cmd); if not h then return nil end
    local r = h:read("*a"); h:close(); return r
end

local function dist2(ax, ay, bx, by) local dx,dy=ax-bx,ay-by; return dx*dx+dy*dy end
local function distXY(ax, ay, bx, by) return math.sqrt(dist2(ax,ay,bx,by)) end

-- ---------- state parsing ----------

local function ParseStateBlock(json, key)
    -- Extract balanced [...] block by counting braces; lightweight & sufficient
    -- for the responses we get from sidecar.
    local out = {}
    local block = json:match('"' .. key .. '"%s*:%s*%[(.-)%]')
    if not block then return out end
    for entry in block:gmatch("{(.-)}") do
        out[#out + 1] = entry
    end
    return out
end

local function FetchMatchState(matchId)
    local resp = SidecarGet("/rts/state?match_id=" .. matchId)
    if not resp or resp == "" then return nil end
    return {
        raw = resp,
        states = ParseStateBlock(resp, "states"),
        units = ParseStateBlock(resp, "units"),
        buildings = ParseStateBlock(resp, "buildings"),
        queue = ParseStateBlock(resp, "queue"),
        nodes = ParseStateBlock(resp, "nodes"),
    }
end

-- ---------- world helpers ----------

local function CreatureForUnit(unitId, creatureGuid)
    local c = RTS.UNIT_CREATURE[unitId]
    if c then return c end
    if not creatureGuid or creatureGuid == 0 then return nil end
    -- Scan all players' nearby creatures (cheap because few players in arena)
    local players = GetPlayersInWorld and GetPlayersInWorld() or {}
    for _, p in ipairs(players) do
        if p.GetCreaturesInRange then
            local nearby = p:GetCreaturesInRange(200, 0, 0)
            if nearby then
                for _, cr in ipairs(nearby) do
                    if cr.GetGUIDLow and cr:GetGUIDLow() == creatureGuid then
                        RTS.UNIT_CREATURE[unitId] = cr
                        RTS.GUID_UNIT[creatureGuid] = unitId
                        return cr
                    end
                end
            end
        end
    end
    return nil
end

local function GobjForBuilding(buildingId, gobjGuid)
    local g = RTS.BUILDING_GOBJ[buildingId]
    if g then return g end
    if not gobjGuid or gobjGuid == 0 then return nil end
    local players = GetPlayersInWorld and GetPlayersInWorld() or {}
    for _, p in ipairs(players) do
        if p.GetGameObjectsInRange then
            local nearby = p:GetGameObjectsInRange(200, 0, 0)
            if nearby then
                for _, gg in ipairs(nearby) do
                    if gg.GetDBTableGUIDLow and gg:GetDBTableGUIDLow() == gobjGuid then
                        RTS.BUILDING_GOBJ[buildingId] = gg
                        RTS.GUID_BUILDING[gobjGuid] = buildingId
                        return gg
                    end
                end
            end
        end
    end
    return nil
end

-- ---------- worker FSM ----------

local function FindNearestNode(stateUnits, nodes, kind, cx, cy)
    local best, bestD2
    for _, n in ipairs(nodes) do
        local nkind = n:match('"kind"%s*:%s*"([^"]+)"')
        if nkind == kind then
            local nx = jget_float(n, "x"); local ny = jget_float(n, "y")
            local nz = jget_float(n, "z"); local nid = jget_int(n, "id")
            local rem = jget_int(n, "remaining") or 0
            if nx and ny and rem > 0 then
                local d = dist2(cx, cy, nx, ny)
                if not bestD2 or d < bestD2 then
                    best, bestD2 = { id = nid, x = nx, y = ny, z = nz }, d
                end
            end
        end
    end
    return best
end

local function FindOwnTH(buildings, ownerGuid)
    for _, b in ipairs(buildings) do
        local oid = jget_int(b, "owner_guid")
        local kind = b:match('"kind"%s*:%s*"([^"]+)"')
        if oid == ownerGuid and kind == "town_hall" then
            return {
                id = jget_int(b, "id"),
                x = jget_float(b, "x"),
                y = jget_float(b, "y"),
                z = jget_float(b, "z"),
            }
        end
    end
    return nil
end

local function FindBuildingById(buildings, bid)
    for _, b in ipairs(buildings) do
        if jget_int(b, "id") == bid then
            return {
                id = bid,
                kind = b:match('"kind"%s*:%s*"([^"]+)"'),
                gobj_guid = jget_int(b, "gobj_guid") or 0,
                hp = jget_int(b, "hp") or 0,
                build_progress = jget_int(b, "build_progress") or 100,
                completion_at = b:match('"completion_at"%s*:%s*"([^"]*)"'),
                x = jget_float(b, "x"), y = jget_float(b, "y"), z = jget_float(b, "z"),
            }
        end
    end
    return nil
end

local function FindUnitById(units, uid)
    for _, u in ipairs(units) do
        if jget_int(u, "id") == uid then
            return {
                id = uid,
                creature_guid = jget_int(u, "creature_guid") or 0,
                hp = jget_int(u, "hp") or 0,
                kind = u:match('"kind"%s*:%s*"([^"]+)"'),
            }
        end
    end
    return nil
end

local function StepWorker(unit, state)
    local uid = jget_int(unit, "id")
    local cguid = jget_int(unit, "creature_guid") or 0
    if cguid == 0 then return end
    local creature = CreatureForUnit(uid, cguid)
    if not creature or not creature.IsInWorld or not creature:IsInWorld() then return end

    local ust = unit:match('"state"%s*:%s*"([^"]+)"')
    local owner = jget_int(unit, "owner_guid")
    local carrying = jget_int(unit, "carrying_qty") or 0
    local rkind = unit:match('"resource_kind"%s*:%s*"([^"]+)"')
    local cx, cy, cz = creature:GetX(), creature:GetY(), creature:GetZ()

    -- BUILD state: walk to build target, hammer until complete
    if ust == "build" then
        local btargetId = jget_int(unit, "build_target_id")
        if not btargetId then return end
        local bldg = FindBuildingById(state.buildings, btargetId)
        if not bldg then return end
        local d = distXY(cx, cy, bldg.x, bldg.y)
        if d > BUILD_RANGE then
            pcall(function() creature:MoveTo(uid, bldg.x, bldg.y, bldg.z, true) end)
            return
        end
        -- Within range — play hammering emote each tick
        pcall(function() creature:HandleEmote(EMOTE_WORK) end)
        if bldg.build_progress >= 100 then return end
        -- Sidecar parses completion_at as "YYYY-MM-DD HH:MM:SS". We'll
        -- approximate with elapsed time tracking client-side: always try to
        -- complete; sidecar idempotently advances progress at /rts/cmd.
        AI_MMO.sidecar_post("/rts/cmd", {
            match_id = state.match_id,
            owner_guid = owner,
            cmd = "build_complete",
            pending_building_id = btargetId,
        })
        return
    end

    -- GATHER / RETURN: classic harvest loop
    if ust == "gather" or ust == "return" then
        if not rkind then return end
        if carrying >= CARRY_CAP or ust == "return" then
            -- Head to TH, deposit
            local th = FindOwnTH(state.buildings, owner)
            if not th then return end
            local d = distXY(cx, cy, th.x, th.y)
            if d > DEPOSIT_RANGE then
                pcall(function() creature:MoveTo(uid, th.x, th.y, th.z, true) end)
                return
            end
            -- Deposit + visual feedback
            AI_MMO.sidecar_post("/rts/worker/deposit", {
                unit_id = uid, qty = carrying,
            })
            pcall(function() creature:HandleEmote(EMOTE_CHEER) end)
            -- Floating-text-style boss emote
            pcall(function()
                local players = GetPlayersInWorld and GetPlayersInWorld() or {}
                for _, p in ipairs(players) do
                    if p:GetGUIDLow() == owner then
                        p:SendBroadcastMessage(string.format("[RTS-FX] +%d %s", carrying, rkind))
                        break
                    end
                end
            end)
            return
        else
            -- Find nearest live node, walk to it; if at it, "chop" (sidecar
            -- doesn't track chop timer per worker for v1; we add carrying
            -- locally by immediately requesting deposit when at node would
            -- decouple too much, so instead we simulate a 5-cycle tick).
            local node = FindNearestNode(state.units, state.nodes, rkind, cx, cy)
            if not node then return end
            local d = distXY(cx, cy, node.x, node.y)
            if d > CHOP_RANGE then
                pcall(function() creature:MoveTo(uid, node.x, node.y, node.z, true) end)
                return
            end
            -- At the node — emit a chop (sidecar bumps carrying_qty).
            -- Visual: chop / mine emote.
            local emote = (rkind == "wood") and EMOTE_WORK_AXE or EMOTE_WORK_PICK
            pcall(function() creature:HandleEmote(emote) end)
            AI_MMO.sidecar_post("/rts/worker/chop", { unit_id = uid })
            return
        end
    end

    -- IDLE: nothing to do
end

-- ---------- combat unit ----------

local function StepCombatUnit(unit, state)
    local uid = jget_int(unit, "id")
    local cguid = jget_int(unit, "creature_guid") or 0
    if cguid == 0 then return end
    local creature = CreatureForUnit(uid, cguid)
    if not creature or not creature:IsInWorld() then return end

    local ust = unit:match('"state"%s*:%s*"([^"]+)"')
    local kind = unit:match('"kind"%s*:%s*"([^"]+)"')
    local owner = jget_int(unit, "owner_guid")
    local cx, cy, cz = creature:GetX(), creature:GetY(), creature:GetZ()

    local UNIT_DMG = {
        worker = 5, grunt = 25, archer = 20, catapult = 80,
    }
    local UNIT_RANGE = {
        worker = ATTACK_RANGE_MELEE, grunt = ATTACK_RANGE_MELEE,
        archer = 25, catapult = 30,
    }
    local dmg = UNIT_DMG[kind] or 5
    local range = UNIT_RANGE[kind] or ATTACK_RANGE_MELEE

    if ust == "move" then
        local tx = jget_float(unit, "target_x")
        local ty = jget_float(unit, "target_y")
        local tz = jget_float(unit, "target_z")
        if tx and ty then
            local d = distXY(cx, cy, tx, ty)
            if d > 4 then
                pcall(function() creature:MoveTo(uid, tx, ty, tz or cz, true) end)
            end
        end
        return
    end

    if ust == "attack" then
        local targetUid = jget_int(unit, "target_unit_id")
        local targetBid = jget_int(unit, "target_building_id")
        if targetUid then
            local targ = FindUnitById(state.units, targetUid)
            if not targ or targ.hp <= 0 then return end
            local tcr = CreatureForUnit(targetUid, targ.creature_guid)
            if not tcr or not tcr:IsInWorld() then return end
            local tx, ty, tz = tcr:GetX(), tcr:GetY(), tcr:GetZ()
            local d = distXY(cx, cy, tx, ty)
            if d > range then
                pcall(function() creature:MoveTo(uid, tx, ty, tz, true) end)
                return
            end
            -- Visible attack: archers cast a Shoot visual; melee swings native
            if kind == "archer" then
                pcall(function() creature:CastSpell(tcr, 2480) end)   -- Shoot (Hunter)
            elseif kind == "catapult" then
                pcall(function() creature:CastSpell(tcr, 24375) end)  -- Catapult shot AOE
            else
                pcall(function() creature:HandleEmote(EMOTE_ROAR) end)
                pcall(function() creature:AttackStart(tcr) end)
            end
            AI_MMO.sidecar_post("/rts/damage", {
                attacker_unit_id = uid,
                target_kind = "unit", target_id = targetUid,
                damage = dmg,
            })
            -- Broadcast for floating damage number HUD
            local players = GetPlayersInWorld and GetPlayersInWorld() or {}
            for _, p in ipairs(players) do
                if p:GetGUIDLow() == owner then
                    p:SendBroadcastMessage(string.format("[RTS-DMG] dmg=%d kind=unit target=%d", dmg, targetUid))
                    break
                end
            end
            return
        end
        if targetBid then
            local bldg = FindBuildingById(state.buildings, targetBid)
            if not bldg or bldg.hp <= 0 then return end
            local d = distXY(cx, cy, bldg.x, bldg.y)
            if d > range + 2 then
                pcall(function() creature:MoveTo(uid, bldg.x, bldg.y, bldg.z, true) end)
                return
            end
            -- Visible attack vs building
            if kind == "archer" then
                pcall(function() creature:CastSpell(creature, 2480) end)   -- arrow shot
            elseif kind == "catapult" then
                pcall(function() creature:CastSpell(creature, 24375) end)  -- siege boom
            else
                pcall(function() creature:HandleEmote(EMOTE_ROAR) end)
            end
            local resp = AI_MMO.sidecar_post("/rts/damage", {
                attacker_unit_id = uid,
                target_kind = "building", target_id = targetBid,
                damage = dmg,
            })
            local players = GetPlayersInWorld and GetPlayersInWorld() or {}
            for _, p in ipairs(players) do
                if p:GetGUIDLow() == owner then
                    p:SendBroadcastMessage(string.format("[RTS-DMG] dmg=%d kind=building target=%d", dmg, targetBid))
                    break
                end
            end
            -- If we just destroyed it, spawn fire effect at building location
            if resp and resp:find('"destroyed"%s*:%s*true') then
                pcall(function()
                    creature:SummonGameObject(GO_FIRE, bldg.x, bldg.y, bldg.z, 0, 0)
                    creature:SummonGameObject(GO_BLACK_SMOKE, bldg.x, bldg.y, bldg.z + 2, 0, 0)
                end)
                -- Despawn the building gobject
                local g = RTS.BUILDING_GOBJ[targetBid]
                if g and g.RemoveFromWorld then
                    pcall(function() g:RemoveFromWorld(true) end)
                end
                RTS.BUILDING_GOBJ[targetBid] = nil
            end
            return
        end
    end
end

-- ---------- master tick ----------

local function MatchTick(matchId)
    local state = FetchMatchState(matchId)
    if not state then return end
    state.match_id = matchId

    -- Match ended? Clean up.
    local mStatus = state.raw:match('"status"%s*:%s*"([^"]+)"')
    if mStatus == "done" or mStatus == "aborted" then
        -- Despawn everything we tracked
        for _, c in pairs(RTS.UNIT_CREATURE) do
            pcall(function() if c.RemoveFromWorld then c:RemoveFromWorld(true) end end)
        end
        for _, g in pairs(RTS.BUILDING_GOBJ) do
            pcall(function() if g.RemoveFromWorld then g:RemoveFromWorld(true) end end)
        end
        for _, g in pairs(RTS.NODE_GOBJ) do
            pcall(function() if g.RemoveFromWorld then g:RemoveFromWorld(true) end end)
        end
        RTS.UNIT_CREATURE = {}; RTS.GUID_UNIT = {}
        RTS.BUILDING_GOBJ = {}; RTS.GUID_BUILDING = {}
        RTS.NODE_GOBJ = {}
        local m = RTS.MATCHES[matchId]
        if m then
            RTS.BY_PLAYER[m.player_a_guid] = nil
            RTS.BY_PLAYER[m.player_b_guid] = nil
            RTS.MATCHES[matchId] = nil
        end
        -- Announce winner with full screen "VICTORY!" via raid boss emote
        local winner = jget_int(state.raw, "winner_guid")
        local m = RTS.MATCHES[matchId]
        local players = GetPlayersInWorld and GetPlayersInWorld() or {}
        -- Restore titan scale for everyone in the match
        for _, p in ipairs(players) do
            local g = p:GetGUIDLow()
            if m and (g == m.player_a_guid or g == m.player_b_guid) then
                pcall(function() p:SetScale(1.0) end)
            end
        end
        local winnerName = nil
        if winner then
            for _, p in ipairs(players) do
                if p:GetGUIDLow() == winner then
                    winnerName = p:GetName()
                    p:SendBroadcastMessage("|cffffd700-=- VICTORY -=-|r")
                    p:SendBroadcastMessage("[RTS-FX] victory")
                    pcall(function() p:HandleEmote(EMOTE_CHEER) end)
                elseif m and p:GetGUIDLow() == m.player_a_guid then
                    p:SendBroadcastMessage("|cff999999-=- DEFEAT -=-|r")
                    p:SendBroadcastMessage("[RTS-FX] defeat")
                end
            end
            -- Post a world event so souls gossip about the skirmish
            if winnerName then
                local arenaName = (m and m.arena and m.arena.map == 1) and "the GM Island arena"
                    or "the Westfall war-grounds"
                AI_MMO.sidecar_post("/world/event", {
                    kind = "rts_victory",
                    actor_player_name = winnerName,
                    description = "won a commander's skirmish at " .. arenaName ..
                        ", routing an entire enemy host.",
                })
            end
        end
        return
    end

    -- Process trainings ready to fire (we still call /rts/tick directly
    -- below; that endpoint returns the queue rows that need spawning).

    for _, u in ipairs(state.units) do
        local kind = u:match('"kind"%s*:%s*"([^"]+)"')
        if kind == "worker" then StepWorker(u, state)
        else StepCombatUnit(u, state) end
    end

    -- Push live state to each match player for the HUD addon
    local m = RTS.MATCHES[matchId]
    if m then
        for _, guid in ipairs({ m.player_a_guid, m.player_b_guid }) do
            if guid and guid > 0 then
                local pState
                for _, s in ipairs(state.states) do
                    if jget_int(s, "player_guid") == guid then pState = s; break end
                end
                if pState then
                    local myUnits, myBuildings = 0, 0
                    for _, u in ipairs(state.units) do
                        if jget_int(u, "owner_guid") == guid then myUnits = myUnits + 1 end
                    end
                    for _, b in ipairs(state.buildings) do
                        if jget_int(b, "owner_guid") == guid then myBuildings = myBuildings + 1 end
                    end
                    local line = string.format(
                        "[RTS-STATE] gold=%d wood=%d stone=%d food=%d cap=%d units=%d buildings=%d",
                        jget_int(pState, "gold") or 0,
                        jget_int(pState, "wood") or 0,
                        jget_int(pState, "stone") or 0,
                        jget_int(pState, "food") or 0,
                        jget_int(pState, "food_cap") or 0,
                        myUnits, myBuildings)
                    local players = GetPlayersInWorld and GetPlayersInWorld() or {}
                    local target = nil
                    for _, p in ipairs(players) do
                        if p:GetGUIDLow() == guid then target = p; break end
                    end
                    if target then
                        target:SendBroadcastMessage(line)
                        -- Enemy list
                        target:SendBroadcastMessage("[RTS-ENEMY-START]")
                        for _, b in ipairs(state.buildings) do
                            local oid = jget_int(b, "owner_guid")
                            if oid and oid ~= guid then
                                local id = jget_int(b, "id") or 0
                                local kind = b:match('"kind"%s*:%s*"([^"]+)"') or "?"
                                local hp = jget_int(b, "hp") or 0
                                local hpmax = jget_int(b, "hp_max") or hp
                                target:SendBroadcastMessage(string.format(
                                    "[RTS-ENEMY] id=%d kind=%s hp=%d hpmax=%d",
                                    id, kind, hp, hpmax))
                            end
                        end
                        target:SendBroadcastMessage("[RTS-ENEMY-END]")
                        -- Friendly buildings (HP + progress) for the HUD
                        target:SendBroadcastMessage("[RTS-BLDG-START]")
                        for _, b in ipairs(state.buildings) do
                            if jget_int(b, "owner_guid") == guid then
                                local id = jget_int(b, "id") or 0
                                local kind = b:match('"kind"%s*:%s*"([^"]+)"') or "?"
                                local hp = jget_int(b, "hp") or 0
                                local hpmax = jget_int(b, "hp_max") or hp
                                local prog = jget_int(b, "build_progress") or 100
                                target:SendBroadcastMessage(string.format(
                                    "[RTS-BLDG] id=%d kind=%s hp=%d hpmax=%d progress=%d",
                                    id, kind, hp, hpmax, prog))
                            end
                        end
                        target:SendBroadcastMessage("[RTS-BLDG-END]")
                        -- Production queue (active trainings for this player)
                        target:SendBroadcastMessage("[RTS-QUEUE-START]")
                        local now = os.time()
                        for _, q in ipairs(state.queue) do
                            local qid = jget_int(q, "id")
                            local qbid = jget_int(q, "building_id")
                            local qkind = q:match('"unit_kind"%s*:%s*"([^"]+)"')
                            -- Only show queue rows for buildings owned by this player
                            local mine = false
                            for _, b in ipairs(state.buildings) do
                                if jget_int(b, "id") == qbid and jget_int(b, "owner_guid") == guid then
                                    mine = true; break
                                end
                            end
                            if mine and qid and qkind then
                                target:SendBroadcastMessage(string.format(
                                    "[RTS-QUEUE] id=%d kind=%s",
                                    qid, qkind))
                            end
                        end
                        target:SendBroadcastMessage("[RTS-QUEUE-END]")
                    end
                end
            end
        end
    end
end

-- Spawn a creature near (x,y,z). Uses Player:SummonCreature (works in this
-- fork), falls back to map and PerformIngameSpawn.
-- mod-ale fork: WorldObject:SpawnCreature
local function SpawnNearCoord(hostPlayer, mapId, entry, x, y, z)
    local creature = nil
    if hostPlayer and hostPlayer.SpawnCreature then
        pcall(function()
            creature = hostPlayer:SpawnCreature(entry, x + 3, y + 3, z, 0, 8, 0)
        end)
    end
    print(string.format("[ai-mmo] SpawnNearCoord entry=%d xyz=(%.0f,%.0f,%.0f) result=%s",
        entry, x, y, z, creature and "OK" or "FAIL"))
    return creature
end

-- Faction visual: AI units (owner=0) get scale 1.15 to look bigger/scarier
local function DressForFaction(creature, ownerGuid)
    if not creature then return end
    if ownerGuid == 0 then
        pcall(function() creature:SetScale(1.15) end)
    else
        pcall(function() creature:SetScale(1.0) end)
    end
end

local function GlobalTick()
    local resp = AI_MMO.sidecar_post("/rts/tick", {})
    if resp then
        local block = resp:match('"trainings_ready"%s*:%s*%[(.-)%]')
        if block then
            for entry in block:gmatch("{(.-)}") do
                local matchId = jget_int(entry, "match_id")
                local qid = jget_int(entry, "id")  -- nil for AI synthetic
                local kind = entry:match('"unit_kind"%s*:%s*"([^"]+)"')
                local owner = jget_int(entry, "owner_guid")
                local x = jget_float(entry, "x")
                local y = jget_float(entry, "y")
                local z = jget_float(entry, "z")
                local aiTarget = jget_int(entry, "ai_target_building_id")
                if matchId and kind and owner and x and y and z then
                    local m = RTS.MATCHES[matchId]
                    local mapId = m and m.arena and m.arena.map or 0
                    local entries = { worker = 1308, grunt = 68, archer = 295, catapult = 16802 }
                    local centry = entries[kind] or 1308
                    -- Pick a Player object to access the map (any player in
                    -- this match works; AI has no Player). If owner > 0 we
                    -- use that player; else fall back to player_a in cached
                    -- match state.
                    local hostPlayer = nil
                    local players = GetPlayersInWorld and GetPlayersInWorld() or {}
                    local hostGuid = (owner > 0) and owner or (m and m.player_a_guid or 0)
                    for _, p in ipairs(players) do
                        if p:GetGUIDLow() == hostGuid then hostPlayer = p; break end
                    end
                    if hostPlayer then
                        local creature = SpawnNearCoord(hostPlayer, mapId, centry, x, y, z)
                        if creature then
                            DressForFaction(creature, owner)
                            local cguid = creature.GetGUIDLow and creature:GetGUIDLow() or 0
                            AI_MMO.sidecar_post("/rts/unit/spawned", {
                                match_id = matchId, owner_guid = owner,
                                kind = kind, creature_guid = cguid,
                                queue_id = qid,
                                auto_attack_building_id = aiTarget,
                            })
                            if owner > 0 then
                                hostPlayer:SendBroadcastMessage(string.format("[RTS] %s ready.", kind))
                            end
                        end
                    end
                end
            end
        end
    end
    for matchId, _ in pairs(RTS.MATCHES) do
        pcall(function() MatchTick(matchId) end)
    end
end
CreateLuaEvent(GlobalTick, TICK_MS, 0)

-- ---------- in-match command dispatch (called from rts_match.lua) ----------

local function FindMyFirstIdleWorker(state, ownerGuid)
    for _, u in ipairs(state.units) do
        local oid = jget_int(u, "owner_guid")
        local kind = u:match('"kind"%s*:%s*"([^"]+)"')
        local st = u:match('"state"%s*:%s*"([^"]+)"')
        if oid == ownerGuid and kind == "worker" and (st == "idle" or st == "gather") then
            return jget_int(u, "id")
        end
    end
    return nil
end

local function FindMyBuildingByKind(state, ownerGuid, kind)
    for _, b in ipairs(state.buildings) do
        local oid = jget_int(b, "owner_guid")
        local k = b:match('"kind"%s*:%s*"([^"]+)"')
        local progress = jget_int(b, "build_progress") or 0
        if oid == ownerGuid and k == kind and progress == 100 then
            return jget_int(b, "id")
        end
    end
    return nil
end

local function FindEnemyByName(state, ownerGuid, name)
    -- Match against creature GUIDs of OTHER player's units.
    -- Fallback: find by creature name.
    local player = nil
    local players = GetPlayersInWorld and GetPlayersInWorld() or {}
    for _, p in ipairs(players) do
        if p:GetName() == name then player = p; break end
    end
    if player then return "player", player end
    -- Enemy unit by creature name? Skip — too fuzzy for v1.
    return nil
end

function RTS.HandleCommand(sender, rest, originalMsg)
    local guid = sender:GetGUIDLow()
    local matchId = RTS.BY_PLAYER[guid]
    if not matchId then
        sender:SendBroadcastMessage("[RTS] Not in a match.")
        return
    end

    -- train <kind>
    local trainKind = rest:match("^train%s+(%w+)")
    if trainKind then
        local state = FetchMatchState(matchId)
        if not state then return end
        state.match_id = matchId
        local building = nil
        if trainKind == "worker" then
            building = FindMyBuildingByKind(state, guid, "town_hall")
        else
            building = FindMyBuildingByKind(state, guid, "barracks")
        end
        if not building then
            sender:SendBroadcastMessage("[RTS] Need a " ..
                (trainKind == "worker" and "town hall" or "barracks") .. ".")
            return
        end
        local resp = AI_MMO.sidecar_post("/rts/cmd", {
            match_id = matchId, owner_guid = guid,
            cmd = "train", building_id = building, unit_kind = trainKind,
        })
        if not resp or resp:find('"error"') then
            local err = jget_str(resp or "", "error") or "couldn't train"
            sender:SendBroadcastMessage("[RTS] " .. err)
            return
        end
        local secs = jget_int(resp, "ready_in_s") or 0
        sender:SendBroadcastMessage(string.format("[RTS] Training %s (%ds).", trainKind, secs))
        return
    end

    -- build <kind> here
    local buildKind = rest:match("^build%s+(%w+)")
    if buildKind then
        local state = FetchMatchState(matchId)
        if not state then return end
        local worker = FindMyFirstIdleWorker(state, guid)
        if not worker then
            sender:SendBroadcastMessage("[RTS] Need an idle worker.")
            return
        end
        local resp = AI_MMO.sidecar_post("/rts/cmd", {
            match_id = matchId, owner_guid = guid,
            cmd = "build", build_kind = buildKind,
            worker_unit_id = worker,
            build_x = sender:GetX(), build_y = sender:GetY(), build_z = sender:GetZ(),
            build_o = sender:GetO(),
        })
        if not resp or resp:find('"error"') then
            local err = jget_str(resp or "", "error") or "couldn't build"
            sender:SendBroadcastMessage("[RTS] " .. err)
            return
        end
        -- Spawn the foundation gameobject + construction smoke
        local entry = jget_int(resp, "gobj_entry")
        if entry then
            local g = nil
            pcall(function()
                g = sender:SummonGameObject(entry, sender:GetX(), sender:GetY(), sender:GetZ(), sender:GetO(), 0)
            end)
            print(string.format("[ai-mmo] Build SpawnGobj entry=%d result=%s", entry, g and "OK" or "FAIL"))
            local bid = jget_int(resp, "building_id")
            if g and bid then
                RTS.BUILDING_GOBJ[bid] = g
                RTS.GUID_BUILDING[g.GetDBTableGUIDLow and g:GetDBTableGUIDLow() or 0] = bid
            end
            pcall(function()
                sender:SummonGameObject(GO_BLACK_SMOKE,
                    sender:GetX(), sender:GetY(), sender:GetZ() + 1, 0, 0)
            end)
        end
        local secs = jget_int(resp, "build_s") or 0
        sender:SendBroadcastMessage(string.format("[RTS] Building %s (%ds). Worker dispatched.", buildKind, secs))
        return
    end

    -- upgrade #N
    local upId = rest:match("^upgrade%s*#?(%d+)")
    if upId then
        local resp = AI_MMO.sidecar_post("/rts/cmd", {
            match_id = matchId, owner_guid = guid,
            cmd = "upgrade", building_id = tonumber(upId),
        })
        if not resp or resp:find('"error"') then
            local err = jget_str(resp or "", "error") or "couldn't upgrade"
            sender:SendBroadcastMessage("[RTS] " .. err)
            return
        end
        local lvl = jget_int(resp, "level") or 2
        sender:SendBroadcastMessage(string.format("[RTS] Upgraded building #%s to level %d.", upId, lvl))
        -- Rescale the gobj for a visible upgrade
        local g = RTS.BUILDING_GOBJ[tonumber(upId)]
        if g and g.SetScale then
            pcall(function() g:SetScale(1.0 + 0.2 * (lvl - 1)) end)
        end
        return
    end

    -- gather wood / gather stone
    local gKind = rest:match("^gather%s+(%w+)")
    if gKind then
        local resp = AI_MMO.sidecar_post("/rts/cmd", {
            match_id = matchId, owner_guid = guid,
            cmd = "order_gather", resource_kind = gKind,
        })
        sender:SendBroadcastMessage("[RTS] Workers gathering " .. gKind .. ".")
        return
    end

    -- attack <name>
    local atkName = originalMsg:match("[Aa]ttack%s+(%S+)")
    if atkName and rest:find("^attack") then
        local state = FetchMatchState(matchId)
        if not state then return end
        local kind, target = FindEnemyByName(state, guid, atkName)
        if kind == "player" then
            sender:SendBroadcastMessage("[RTS] Can't directly target players. Attack their buildings or units.")
            return
        end
        sender:SendBroadcastMessage("[RTS] Couldn't find target '" .. atkName .. "'.")
        return
    end

    -- rally here
    if rest == "rally here" or rest == "rally" then
        AI_MMO.sidecar_post("/rts/cmd", {
            match_id = matchId, owner_guid = guid,
            cmd = "order_rally",
            target_x = sender:GetX(), target_y = sender:GetY(), target_z = sender:GetZ(),
        })
        sender:SendBroadcastMessage("[RTS] Combat units rallying to you.")
        return
    end

    -- units / buildings: brief listings
    if rest == "units" then
        local state = FetchMatchState(matchId)
        if not state then return end
        local mine = {}
        for _, u in ipairs(state.units) do
            if jget_int(u, "owner_guid") == guid then
                mine[#mine + 1] = {
                    id = jget_int(u, "id"),
                    kind = u:match('"kind"%s*:%s*"([^"]+)"'),
                    state = u:match('"state"%s*:%s*"([^"]+)"'),
                    hp = jget_int(u, "hp") or 0,
                }
            end
        end
        sender:SendBroadcastMessage(string.format("[RTS] Units (%d):", #mine))
        for _, m in ipairs(mine) do
            sender:SendBroadcastMessage(string.format("  #%d %s [%s] HP%d",
                m.id, m.kind, m.state, m.hp))
        end
        return
    end

    if rest == "buildings" then
        local state = FetchMatchState(matchId)
        if not state then return end
        local mine = {}
        for _, b in ipairs(state.buildings) do
            if jget_int(b, "owner_guid") == guid then
                mine[#mine + 1] = {
                    id = jget_int(b, "id"),
                    kind = b:match('"kind"%s*:%s*"([^"]+)"'),
                    progress = jget_int(b, "build_progress") or 0,
                    hp = jget_int(b, "hp") or 0,
                }
            end
        end
        sender:SendBroadcastMessage(string.format("[RTS] Buildings (%d):", #mine))
        for _, m in ipairs(mine) do
            local p = m.progress < 100 and string.format(" build %d%%", m.progress) or ""
            sender:SendBroadcastMessage(string.format("  #%d %s HP%d%s",
                m.id, m.kind, m.hp, p))
        end
        return
    end

    sender:SendBroadcastMessage("[RTS] Unknown command. Try: rts blueprints / status / train <kind> / build <kind> / gather <wood|stone> / units / buildings.")
end

print("[ai-mmo] rts_units.lua loaded")
