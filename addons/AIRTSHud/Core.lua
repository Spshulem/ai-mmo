AIRTSHud = AIRTSHud or {}

local Addon = AIRTSHud

Addon.NAME = "AIRTSHud"
Addon.VERSION = "1.0.1"
Addon.PROTOCOL_VERSION = 1
Addon.PREFIX = "AIMMO_RTS"
Addon.MAX_ALERTS = 5

Addon.defaults = {
    enabled = true,
    scale = 1.0,
    textScale = 1.0,
    reduceMotion = false,
    point = "TOP",
    relativePoint = "TOP",
    x = 0,
    y = -42,
}

Addon.state = {
    connection = "disconnected",
    matchId = "",
    epoch = 0,
    sequence = 0,
    stateVersion = 0,
    arena = "",
    team = "",
    commander = "",
    gold = 0,
    wood = 0,
    stone = 0,
    foodUsed = 0,
    foodCap = 0,
    timer = 0,
    objective = "No active match",
    selected = nil,
    groups = {},
    units = {},
    buildings = {},
    queues = {},
    alerts = {},
    result = nil,
}

Addon.listeners = {}

local function copyDefaults(target, defaults)
    for key, value in pairs(defaults) do
        if target[key] == nil then target[key] = value end
    end
end

function Addon:On(eventName, callback)
    if type(callback) ~= "function" then return end
    self.listeners[eventName] = self.listeners[eventName] or {}
    table.insert(self.listeners[eventName], callback)
end

function Addon:Emit(eventName, ...)
    local listeners = self.listeners[eventName]
    if not listeners then return end
    for _, callback in ipairs(listeners) do
        local ok, err = pcall(callback, ...)
        if not ok and DEFAULT_CHAT_FRAME then
            DEFAULT_CHAT_FRAME:AddMessage("|cffff5555AIRTSHud:|r " .. tostring(err))
        end
    end
end

function Addon:SetConnection(status, detail)
    self.state.connection = status or "disconnected"
    self.state.connectionDetail = detail
    self:Emit("CONNECTION_CHANGED", self.state.connection, detail)
end

function Addon:ResetMatch(reason)
    local fresh = {}
    for key, value in pairs(self.state) do fresh[key] = value end
    fresh.matchId = ""
    fresh.epoch = 0
    fresh.sequence = 0
    fresh.stateVersion = 0
    fresh.arena = ""
    fresh.team = ""
    fresh.commander = ""
    fresh.gold = 0
    fresh.wood = 0
    fresh.stone = 0
    fresh.foodUsed = 0
    fresh.foodCap = 0
    fresh.timer = 0
    fresh.objective = reason or "No active match"
    fresh.selected = nil
    fresh.groups = {}
    fresh.units = {}
    fresh.buildings = {}
    fresh.queues = {}
    fresh.alerts = {}
    fresh.result = nil
    self.state = fresh
    self:Emit("STATE_CHANGED", self.state)
end

function Addon:ApplyState(delta)
    if type(delta) ~= "table" then return end
    for key, value in pairs(delta) do self.state[key] = value end
    self:Emit("STATE_CHANGED", self.state)
end

function Addon:AddAlert(text, severity)
    if not text or text == "" then return end
    local alerts = self.state.alerts
    table.insert(alerts, 1, { text = text, severity = severity or "info", at = time() })
    while #alerts > self.MAX_ALERTS do table.remove(alerts) end
    self:Emit("ALERT", alerts[1])
end

function Addon:InitializeSavedVariables()
    AIRTSHudDB = AIRTSHudDB or {}
    copyDefaults(AIRTSHudDB, self.defaults)
    self.db = AIRTSHudDB
end

function Addon:Print(message)
    if DEFAULT_CHAT_FRAME then
        DEFAULT_CHAT_FRAME:AddMessage("|cff58c7ffAI RTS:|r " .. tostring(message))
    end
end

local loader = CreateFrame and CreateFrame("Frame") or nil
if loader then
    loader:RegisterEvent("ADDON_LOADED")
    loader:SetScript("OnEvent", function(_, event, name)
        if event == "ADDON_LOADED" and name == Addon.NAME then
            Addon:InitializeSavedVariables()
            Addon:Emit("READY")
        end
    end)
end
