--[[
  RTS buildings: tower auto-attack tick + building destruction handling.

  Towers periodically scan for enemy units in range and apply damage via
  the sidecar (authoritative HP). When a building hits 0 HP, the sidecar
  echoes destroyed=true and we despawn the gameobject.
--]]

RTS = RTS or {}

if not (AI_MMO and AI_MMO.LEGACY_RTS_ENABLED) then
    print("[ai-mmo] legacy rts_buildings.lua disabled")
    return
end
RTS.MATCHES = RTS.MATCHES or {}
RTS.BUILDING_GOBJ = RTS.BUILDING_GOBJ or {}

local TOWER_TICK_MS = 4000

local function jget_int(s, k)
    local v = s:match('"' .. k .. '"%s*:%s*(%-?%d+)')
    return v and tonumber(v) or nil
end
local function jget_float(s, k)
    local v = s:match('"' .. k .. '"%s*:%s*(%-?[%d%.]+)')
    return v and tonumber(v) or nil
end
local function distXY(ax, ay, bx, by)
    local dx,dy=ax-bx,ay-by; return math.sqrt(dx*dx+dy*dy)
end

local function FindNearestEnemyInRange(towerB, scan, ownerGuid, range)
    local tx, ty = towerB.x, towerB.y
    local best, bestD
    for _, u in ipairs(scan.units) do
        if u.creature_guid and u.creature_guid > 0 then
            local cr = nil
            -- Look up the cached creature
            for unitId, c in pairs(RTS.UNIT_CREATURE or {}) do
                if c and c.GetGUIDLow and c:GetGUIDLow() == u.creature_guid then
                    cr = c; break
                end
            end
            if cr and cr:IsInWorld() then
                local d = distXY(tx, ty, cr:GetX(), cr:GetY())
                if d <= range and (not bestD or d < bestD) then
                    best = { unit_id = u.unit_id, creature = cr, d = d }
                    bestD = d
                end
            end
        end
    end
    return best
end

local function ParseScanUnits(json)
    local out = {}
    local block = json:match('"targets"%s*:%s*%[(.-)%]')
    if not block then return out end
    for entry in block:gmatch("{(.-)}") do
        out[#out + 1] = {
            unit_id = jget_int(entry, "unit_id"),
            creature_guid = jget_int(entry, "creature_guid"),
        }
    end
    return out
end

local function TowerTick()
    for matchId, m in pairs(RTS.MATCHES) do
        -- Pull match state to know which buildings are towers
        local cmd = string.format('curl -sS --max-time 5 %q',
            AI_MMO.SIDECAR_URL .. "/rts/state?match_id=" .. matchId)
        local h = io.popen(cmd); if not h then break end
        local resp = h:read("*a"); h:close()
        if resp and resp ~= "" then
            local block = resp:match('"buildings"%s*:%s*%[(.-)%]')
            if block then
                for entry in block:gmatch("{(.-)}") do
                    local kind = entry:match('"kind"%s*:%s*"([^"]+)"')
                    local progress = jget_int(entry, "build_progress") or 0
                    if kind == "tower" and progress == 100 then
                        local bid = jget_int(entry, "id")
                        local owner = jget_int(entry, "owner_guid")
                        local b = {
                            id = bid, owner_guid = owner,
                            x = jget_float(entry, "x"),
                            y = jget_float(entry, "y"),
                            z = jget_float(entry, "z"),
                        }
                        -- Scan
                        local scanResp = AI_MMO.sidecar_post("/rts/tower/scan", {
                            building_id = bid,
                        })
                        if scanResp then
                            local scan = {
                                units = ParseScanUnits(scanResp),
                                range = jget_int(scanResp, "range") or 30,
                                dmg = jget_int(scanResp, "dmg") or 35,
                            }
                            local target = FindNearestEnemyInRange(b, scan, owner, scan.range)
                            if target then
                                AI_MMO.sidecar_post("/rts/damage", {
                                    attacker_building_id = bid,
                                    target_kind = "unit",
                                    target_id = target.unit_id,
                                    damage = scan.dmg,
                                })
                            end
                        end
                    end
                end
            end
        end
    end
end
CreateLuaEvent(TowerTick, TOWER_TICK_MS, 0)

-- Shrine aura: every 8s heal nearby allied units for 15 hp.
local SHRINE_TICK_MS = 8000
local SHRINE_RANGE = 25
local SHRINE_HEAL = 15

local function ShrineTick()
    for matchId, _ in pairs(RTS.MATCHES) do
        local cmd = string.format('curl -sS --max-time 5 %q',
            AI_MMO.SIDECAR_URL .. "/rts/state?match_id=" .. matchId)
        local h = io.popen(cmd); if not h then break end
        local resp = h:read("*a"); h:close()
        if resp and resp ~= "" then
            local bblock = resp:match('"buildings"%s*:%s*%[(.-)%]')
            local ublock = resp:match('"units"%s*:%s*%[(.-)%]')
            if bblock and ublock then
                for bEntry in bblock:gmatch("{(.-)}") do
                    local kind = bEntry:match('"kind"%s*:%s*"([^"]+)"')
                    local progress = jget_int(bEntry, "build_progress") or 0
                    if kind == "shrine" and progress == 100 then
                        local sx = jget_float(bEntry, "x")
                        local sy = jget_float(bEntry, "y")
                        local owner = jget_int(bEntry, "owner_guid")
                        if sx and sy then
                            for uEntry in ublock:gmatch("{(.-)}") do
                                if jget_int(uEntry, "owner_guid") == owner then
                                    local hp = jget_int(uEntry, "hp") or 0
                                    local hpMax = jget_int(uEntry, "hp_max") or hp
                                    local cguid = jget_int(uEntry, "creature_guid") or 0
                                    if cguid > 0 and hp > 0 and hp < hpMax then
                                        local cr = nil
                                        for _, c in pairs(RTS.UNIT_CREATURE or {}) do
                                            if c and c.GetGUIDLow and c:GetGUIDLow() == cguid then
                                                cr = c; break
                                            end
                                        end
                                        if cr and cr:IsInWorld() then
                                            local d = distXY(sx, sy, cr:GetX(), cr:GetY())
                                            if d <= SHRINE_RANGE then
                                                local uid = jget_int(uEntry, "id")
                                                local newHp = math.min(hpMax, hp + SHRINE_HEAL)
                                                local healed = newHp - hp
                                                if healed > 0 then
                                                    AI_MMO.sidecar_post("/rts/heal", {
                                                        target_id = uid,
                                                        amount = healed,
                                                    })
                                                    pcall(function() cr:CastSpell(cr, 25357) end) -- Healing Wave visual
                                                end
                                            end
                                        end
                                    end
                                end
                            end
                        end
                    end
                end
            end
        end
    end
end
CreateLuaEvent(ShrineTick, SHRINE_TICK_MS, 0)

print("[ai-mmo] rts_buildings.lua loaded")
