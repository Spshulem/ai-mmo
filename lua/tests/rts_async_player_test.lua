local bridge_path = arg and arg[1] or "lua/scripts/rts_bridge.lua"
local runtime_path = arg and arg[2] or "lua/scripts/rts_runtime.lua"

local function fail(message)
    error("RTS async player safety test failed: " .. tostring(message), 2)
end

local function assert_true(value, message)
    if not value then fail(message) end
end

local function assert_equal(actual, expected, message)
    if actual ~= expected then
        fail(string.format("%s (expected=%s actual=%s)", message, tostring(expected), tostring(actual)))
    end
end

local requests, world_players, logs = {}, {}, {}
local native_print = print

function print(message)
    logs[#logs + 1] = tostring(message)
end

function RegisterServerEvent() end
function RegisterPlayerEvent() end
function CreateLuaEvent() return 1 end
function GetPlayersInWorld() return world_players end

AI_MMO = {
    RTS_V2_ENABLED = true,
    RTS_RUNTIME_TOKEN = "fixture-runtime-token",
    RTS_SERVER_ID = "fixture-runtime",
    HTTP_INFLIGHT = 0,
    is_playerbot_session = function() return false end,
    sidecar_post_async = function(path, body, _headers, callback)
        requests[#requests + 1] = { path = path, body = body, callback = callback }
        return true, #requests
    end,
}

local function player(guid)
    local value = { guid = guid, valid = true, online = true }
    function value:GetGUIDLow()
        if not self.valid then error("invalidated object") end
        return self.guid
    end
    function value:IsInWorld()
        if not self.valid then error("invalidated object") end
        return self.online
    end
    return value
end

assert_true(loadfile(bridge_path), "could not load rts_bridge.lua")
assert_true(loadfile(runtime_path), "could not load rts_runtime.lua")
assert(loadfile(bridge_path))()
assert(loadfile(runtime_path))()
requests, logs = {}, {}

-- ALE/Eluna may invalidate a Player userdata as soon as the event which
-- started an HttpRequest returns. Startup recovery must therefore retain the
-- low GUID, not that userdata, and resolve the current Player in the callback.
local stale = player(17)
world_players = { stale }
RTS_V2_RUNTIME.RecoverOnlinePlayers()
assert_equal(#requests, 1, "startup recovery should queue one active-match lookup")
assert_equal(requests[1].path, "/rts/v2/adapter/active", "startup recovery route")
assert_equal(requests[1].body.actor_id, "player:17", "lookup must snapshot the actor GUID")

stale.valid = false
local fresh = player(17)
world_players = { fresh }
requests[1].callback(200, '{"active":null}', {})

assert_equal(#requests, 2, "no active match should queue durable origin recovery")
assert_equal(requests[2].path, "/rts/v2/adapter/restore", "origin recovery route")
assert_equal(requests[2].body.actor_id, "player:17", "callback must use the captured GUID")
assert_true(RTS_V2_BRIDGE.ResolvePlayer(17) == fresh, "callback resolution should return fresh userdata")
assert_true(RTS_V2_BRIDGE.Actor(stale) == nil, "invalidated userdata must fail closed")

requests[2].callback(200, '{"restore":null}', {})
for _, message in ipairs(logs) do
    assert_true(not message:find("async callback failed", 1, true),
        "invalidated userdata must not escape into an async callback")
end

native_print("RTS async player safety tests: PASS")
