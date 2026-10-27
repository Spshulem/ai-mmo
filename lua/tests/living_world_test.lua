-- Run from repository root with Lua 5.2. No game/server/network required.
local handlers, requests, players = {}, {}, {}
AI_MMO = {}
function RegisterPlayerEvent(event, callback)
    handlers[event] = handlers[event] or {}
    table.insert(handlers[event], callback)
end
function GetPlayerByName(name) return players[name] end
function AI_MMO.sidecar_post_async(_, _, _, callback)
    table.insert(requests, callback)
    return true
end
local function player(id)
    local p = { alive = true }
    function p:GetGUIDLow() return id end
    function p:GetName() return "Test" .. id end
    function p:IsInWorld() return self.alive end
    players[p:GetName()] = p
    return p
end
local function event(id, p) for _, fn in ipairs(handlers[id] or {}) do fn(id, p) end end
dofile("lua/scripts/living_world.lua")
local p, calls = player(1), 0
assert(AI_MMO.with_playerbot_request(p, "/soul/program/current", {}, function() calls = calls + 1 end))
assert(not AI_MMO.with_playerbot_request(p, "/soul/program/current", {}, function() end))
event(4, p)
p.alive = false
local replacement = player(1)
event(3, replacement)
requests[1](200, "old session result")
assert(calls == 0, "old generation callback ran")
assert(AI_MMO.with_playerbot_request(replacement, "/soul/program/current", {}, function(fresh, response)
    assert(fresh == replacement and response == "fresh")
    calls = calls + 1
end))
requests[2](200, "fresh")
requests[2](200, "duplicate")
assert(calls == 1, "callback was not exactly once")
for i = 2, 5 do assert(AI_MMO.with_playerbot_request(player(i), "/soul/program/current", {}, function() end)) end
assert(not AI_MMO.with_playerbot_request(player(6), "/soul/program/current", {}, function() end), "global cap exceeded")
for i = 3, 6 do requests[i](0, nil) end
AI_MMO.sidecar_post_async = function(_, _, _, callback) callback(0, nil); return false end
local failed = 0
local queued, completed = AI_MMO.with_playerbot_request(replacement, "/soul/program/current", {}, function(_, response)
    assert(response == nil)
    failed = failed + 1
end)
assert(not queued and completed and failed == 1, "immediate failure was not settled exactly once")
assert(not AI_MMO.with_playerbot_request(replacement, "/arbitrary", {}, function() end))
print("PASS: async transport generation, duplicate, cap, timeout, immediate failure, allowlist")
