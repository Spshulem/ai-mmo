-- Live Playerbot -> population admission bridge.
--
-- Playerbots remains authoritative for online/offline rotation and every game
-- action. This script only reports changed, observable signals so the sidecar
-- can persist an auditable simulated/embodied/hot classification. Work is
-- bounded to four bots per tick and every HTTP call uses ALE's async queue.

local UPDATE_INTERVAL_MS = 10000
local MAX_UPDATES_PER_TICK = 4
local MAX_SCANS_PER_TICK = 32
local NEAR_HUMAN_RANGE = 150
local LAST_REPORTED = {}
local INFLIGHT = {}
local QUEUED = {}
local BOT_CURSOR = 1

local function IsInWorld(unit)
    if not unit or not unit.IsInWorld then return false end
    local ok, value = pcall(function() return unit:IsInWorld() end)
    return ok and value == true
end

local function SafeBool(fn)
    local ok, value = pcall(fn)
    return ok and value == true
end

local function IsHuman(player)
    return IsInWorld(player) and not AI_MMO.is_playerbot_session(player)
end

local function NearbyHuman(bot, humans)
    for _, human in ipairs(humans) do
        if human:GetMapId() == bot:GetMapId() then
            local ok, distance = pcall(function() return bot:GetDistance(human) end)
            if ok and distance <= NEAR_HUMAN_RANGE then return true end
        end
    end
    return false
end

local function Snapshot(bot, humans, scheduledNow)
    local group = nil
    pcall(function() group = bot:GetGroup() end)
    local map = nil
    pcall(function() map = bot:GetMap() end)
    return {
        nearHuman = scheduledNow and NearbyHuman(bot, humans) or false,
        inCombat = scheduledNow and SafeBool(function() return bot:IsInCombat() end) or false,
        inGroup = scheduledNow and group ~= nil or false,
        inLfg = scheduledNow and SafeBool(function() return bot:IsUsingLfg() end) or false,
        inInstance = scheduledNow and map ~= nil and map.IsDungeon and
            SafeBool(function() return map:IsDungeon() end) or false,
        scheduledNow = scheduledNow,
    }
end

local function Fingerprint(signals)
    return table.concat({
        signals.nearHuman and "1" or "0", signals.inCombat and "1" or "0",
        signals.inGroup and "1" or "0", signals.inLfg and "1" or "0",
        signals.inInstance and "1" or "0", signals.scheduledNow and "1" or "0",
    }, ":")
end

local function SendReport(guid, soulId, signals, fingerprint)
    INFLIGHT[guid] = true
    AI_MMO.sidecar_post_async("/population/admission", {
        soul_id = soulId,
        signals = signals,
    }, nil, function(status)
        INFLIGHT[guid] = nil
        if status >= 200 and status < 300 then LAST_REPORTED[guid] = fingerprint end
        local queued = QUEUED[guid]
        QUEUED[guid] = nil
        if queued and LAST_REPORTED[guid] ~= queued.fingerprint then
            SendReport(guid, soulId, queued.signals, queued.fingerprint)
        end
    end)
end

local function Report(bot, humans, scheduledNow)
    if not bot then return false end
    local guid = bot:GetGUIDLow()
    if not guid then return false end
    local signals = Snapshot(bot, humans, scheduledNow)
    local fingerprint = Fingerprint(signals)
    if LAST_REPORTED[guid] == fingerprint then return false end
    if INFLIGHT[guid] then
        QUEUED[guid] = { signals = signals, fingerprint = fingerprint }
        return false
    end
    local soulId = AI_MMO.cached_playerbot_soul(guid)
    if soulId then
        SendReport(guid, soulId, signals, fingerprint)
        return true
    end
    QUEUED[guid] = { signals = signals, fingerprint = fingerprint }
    AI_MMO.find_playerbot_soul_async(guid, function(mappedSoulId)
        if mappedSoulId and not INFLIGHT[guid] then
            local queued = QUEUED[guid]
            QUEUED[guid] = nil
            if queued and LAST_REPORTED[guid] ~= queued.fingerprint then
                SendReport(guid, mappedSoulId, queued.signals, queued.fingerprint)
            end
        end
    end)
    return true -- mapping attempts consume the same dispatch budget as reports
end

local function AdmissionTick()
    local players = GetPlayersInWorld and GetPlayersInWorld() or {}
    local humans, bots = {}, {}
    for _, player in ipairs(players) do
        if IsHuman(player) then
            humans[#humans + 1] = player
        elseif IsInWorld(player) and AI_MMO.is_playerbot_session(player) then
            bots[#bots + 1] = player
        end
    end
    local sent, examined = 0, 0
    for offset = 0, #bots - 1 do
        if sent >= MAX_UPDATES_PER_TICK or examined >= MAX_SCANS_PER_TICK then break end
        local index = ((BOT_CURSOR + offset - 1) % #bots) + 1
        local bot = bots[index]
        examined = examined + 1
        if Report(bot, humans, true) then sent = sent + 1 end
    end
    if #bots > 0 then BOT_CURSOR = ((BOT_CURSOR + examined - 1) % #bots) + 1 end
end

local function ReconcileTick()
    AI_MMO.sidecar_post_async("/population/reconcile", {}, nil, function() end)
end

RegisterPlayerEvent(3, function(_event, player)
    if not player or not AI_MMO.is_playerbot_session(player) then return end
    local stagger = 3000 + ((player:GetGUIDLow() % 20) * 250)
    player:RegisterEvent(function(_e, _delay, _repeats, bot)
        if IsInWorld(bot) then Report(bot, {}, true) end
    end, stagger, 1)
end)

RegisterPlayerEvent(4, function(_event, player)
    if not player or not AI_MMO.is_playerbot_session(player) then return end
    Report(player, {}, false)
end)

CreateLuaEvent(AdmissionTick, UPDATE_INTERVAL_MS, 0)
CreateLuaEvent(AdmissionTick, 5000, 1)
CreateLuaEvent(ReconcileTick, 60000, 0)
CreateLuaEvent(ReconcileTick, 7000, 1)

print("[ai-mmo] living_population.lua loaded; bounded live admission telemetry ready")
