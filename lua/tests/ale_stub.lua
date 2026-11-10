-- Minimal fake of the ALE (Eluna for AzerothCore) surface the soul adapter uses.
-- Lets lua/tests/*.lua drive 00_bootstrap.lua + 01_soul_adapter.lua offline.

local Stub = { events = {}, timers = {}, http = {}, calls = {}, players = {}, maps = {}, clock = 0 }
STUB = Stub

local real_getenv = os.getenv
Stub.env = { AI_MMO_SIDECAR_TOKEN = "test-token", AI_MMO_SIDECAR_URL = "http://sidecar" }
os.getenv = function(k) if Stub.env[k] ~= nil then return Stub.env[k] end return real_getenv(k) end

function RegisterPlayerEvent(id, fn)
    Stub.events[id] = Stub.events[id] or {}
    table.insert(Stub.events[id], fn)
end

function CreateLuaEvent(fn, delay, repeats)
    table.insert(Stub.timers, { fn = fn, delay = delay, repeats = repeats, due = Stub.clock + delay })
    return #Stub.timers
end

function HttpRequest(method, url, body, contentType, headers, cb)
    table.insert(Stub.http, { method = method, url = url, body = body, headers = headers, cb = cb })
    return true
end

function Stub.advance(ms)
    local target = Stub.clock + ms
    while true do
        local nextTimer, idx = nil, nil
        for i, t in ipairs(Stub.timers) do
            if not t.dead and t.due <= target and (not nextTimer or t.due < nextTimer.due) then nextTimer, idx = t, i end
        end
        if not nextTimer then break end
        Stub.clock = nextTimer.due
        if nextTimer.repeats == 1 then nextTimer.dead = true else nextTimer.due = nextTimer.due + nextTimer.delay end
        nextTimer.fn()
    end
    Stub.clock = target
end

function Stub.fire(id, ...)
    local result
    for _, fn in ipairs(Stub.events[id] or {}) do result = fn(id, ...) end
    return result
end

-- Respond to the oldest pending request whose url ends with `suffix`.
function Stub.respond(suffix, status, body)
    for i, req in ipairs(Stub.http) do
        if req.url:sub(-#suffix) == suffix then
            table.remove(Stub.http, i)
            req.cb(status, body, {})
            return req
        end
    end
    error("no pending request for " .. suffix)
end

function Stub.pending(suffix)
    local n = 0
    for _, req in ipairs(Stub.http) do if req.url:sub(-#suffix) == suffix then n = n + 1 end end
    return n
end

local function record(name, ...) table.insert(Stub.calls, { name = name, args = { ... } }) end

local Unit = {}
Unit.__index = Unit
function Unit:GetName() return self.name end
function Unit:GetLevel() return self.level or 1 end
function Unit:GetMapId() return self.map or 0 end
function Unit:GetX() return self.x or 0 end
function Unit:GetY() return self.y or 0 end
function Unit:GetZ() return self.z or 0 end
function Unit:GetO() return 0 end
function Unit:GetInstanceId() return self.instance or 0 end
function Unit:GetPhaseMask() return self.phase or 1 end
function Unit:GetDistance(other)
    return math.sqrt(((self.x or 0) - (other.x or 0)) ^ 2 + ((self.y or 0) - (other.y or 0)) ^ 2 + ((self.z or 0) - (other.z or 0)) ^ 2)
end
function Unit:IsInWorld() return self.offline ~= true end
function Unit:IsAlive() return self.dead ~= true end
function Unit:HandleEmoteCommand(id) record("emote", self.name, id) end
function Unit:SetStandState(s) record("stand", self.name, s) end
function Unit:MoveFollow(t, d, a) record("follow", self.name, t.name, d, a) end
function Unit:MoveTo(id, x, y, z) record("moveto", self.name, x, y, z) end
function Unit:MoveHome() record("home", self.name) end
function Unit:MoveIdle() record("idle", self.name) end
function Unit:MoveRandom(r) record("random", self.name, r) end

function Stub.player(t)
    t.kind = "player"
    setmetatable(t, Unit)
    t.GetGUIDLow = function(self) return self.guid end
    t.GetRace = function() return t.race or 1 end
    t.GetClass = function() return t.class or 1 end
    t.GetZoneId = function() return t.zone or 12 end
    t.IsBot = function() return t.bot == true end
    t.GetHealthPct = function() return 100 end
    t.GetPowerPct = function() return 50 end
    t.IsInCombat = function() return t.combat == true end
    t.GetTeam = function() return t.team or 0 end
    t.GetXP = function() return t.xp or 0 end
    t.GetCoinage = t.GetCoinage or function() return t.money or 0 end
    t.GetGroup = function() return nil end
    t.IsUsingLfg = function() return false end
    t.IsMoving = function() return false end
    t.GetMap = function() return { IsDungeon = function() return false end } end
    t.GetCreaturesInRange = function() return t.nearby or {} end
    t.Say = function(self, text) record("player_say", self.name, text) end
    t.SendWhisperToPlayer = function(self, text, to) record("whisper", self.name, to.name, text) return true end
    t.Whisper = function(self, text, _lang, to) record("self_whisper", self.name, to.name, text) end
    t.SendChatMessageToChannel = function(self, id, text) record("channel", self.name, id, text) return true end
    t.SendChatMessageToPlayer = function(self, type_, _lang, text, to) record("party", self.name, to.name, text) end
    t.GetPlayersInRange = function() return t.inRange or {} end
    t.SendBroadcastMessage = function(self, text) record("broadcast", self.name, text) end
    table.insert(Stub.players, t)
    return t
end

function Stub.creature(t)
    t.kind = "creature"
    setmetatable(t, Unit)
    t.GetDBTableGUIDLow = function() return t.spawn end
    t.GetGUID = function() return "creature-guid-" .. t.spawn end
    t.GetEntry = function() return t.entry or 80001 end
    t.GetSubName = function() return t.subname or "" end
    t.GetHomePosition = function() return t.x, t.y, t.z, 0 end
    t.SendUnitSay = function(self, text) record("creature_say", self.name, text) end
    t.SetWanderRadius = function(self, r) record("wander", self.name, r) end
    t.SetDefaultMovementType = function(self, m) record("movetype", self.name, m) end
    Stub.maps["creature-guid-" .. t.spawn] = t
    return t
end

function GetPlayersInWorld() return Stub.players end
function GetPlayerGUID(low) return "player-guid-" .. low end
function GetPlayerByGUID(full)
    for _, p in ipairs(Stub.players) do if "player-guid-" .. p.guid == full then return p end end
    return nil
end
function GetMapById() return { GetWorldObject = function(_, guid) return Stub.maps[guid] end } end

return Stub
