local runtime_path = arg and arg[1] or "lua/scripts/rts_runtime.lua"

local function fail(message)
    error("RTS runtime recovery test failed: " .. tostring(message), 2)
end

local function assert_true(value, message)
    if not value then fail(message) end
end

local function assert_equal(actual, expected, message)
    if actual ~= expected then
        fail(string.format("%s (expected=%s actual=%s)", message, tostring(expected), tostring(actual)))
    end
end

local scheduled = {}
local posts = {}
local post_handler = nil
local world_players = {}

function CreateLuaEvent(callback, delay, repeats)
    if repeats == 1 then
        scheduled[#scheduled + 1] = { callback = callback, delay = delay }
    end
    return #scheduled
end

function RegisterPlayerEvent() end
function GetPlayersInWorld() return world_players end

AI_MMO = {
    RTS_V2_ENABLED = true,
    RTS_SERVER_ID = "test-runtime",
    is_playerbot_session = function() return false end,
}

local function json_string(json, key)
    if type(json) ~= "string" then return nil end
    return json:match('"' .. key .. '"%s*:%s*"(.-)"')
end

local function unescape(value)
    return (tostring(value or ""):gsub("%%(%x%x)", function(hex)
        return string.char(tonumber(hex, 16))
    end))
end

local function decode_pairs(payload)
    local result = {}
    for pair in tostring(payload or ""):gmatch("[^;]+") do
        local at = pair:find("=", 1, true)
        if at then result[unescape(pair:sub(1, at - 1))] = unescape(pair:sub(at + 1)) end
    end
    return result
end

RTS_V2_BRIDGE = {
    UUID = function() return "00000000-0000-4000-8000-000000000001" end,
    JsonString = json_string,
    JsonNumber = function(json, key)
        return tonumber(type(json) == "string" and json:match('"' .. key .. '"%s*:%s*(%-?%d+)') or nil)
    end,
    DecodePairs = decode_pairs,
    Unescape = unescape,
    Actor = function(playerOrGuid)
        local guid = type(playerOrGuid) == "number" and playerOrGuid or playerOrGuid:GetGUIDLow()
        return "player:" .. tostring(guid)
    end,
    EncodePairs = function() return "" end,
    Send = function() return true end,
    SendState = function() return true end,
    Post = function(path, body, callback)
        posts[#posts + 1] = { path = path, body = body }
        if not post_handler then fail("unexpected HTTP post " .. tostring(path)) end
        return post_handler(path, body, callback or function() end)
    end,
}

local function player(guid)
    local value = { guid = guid, teleports = {}, scales = {}, messages = {}, online = true }
    function value:GetGUIDLow() return self.guid end
    function value:IsInWorld() return self.online end
    function value:Teleport(map, x, y, z, orientation)
        self.teleports[#self.teleports + 1] = { map, x, y, z, orientation }
        return true
    end
    function value:SetScale(scale)
        self.scales[#self.scales + 1] = scale
        return true
    end
    function value:SendBroadcastMessage(message)
        self.messages[#self.messages + 1] = message
    end
    function value:RegisterEvent(callback)
        self.login_callback = callback
    end
    return value
end

local function reset_runtime()
    scheduled = {}
    posts = {}
    RTS_V2_RUNTIME.matches = {}
    RTS_V2_RUNTIME.by_player = {}
end

local function run_next_event(expected_delay)
    local event = table.remove(scheduled, 1)
    assert_true(event, "expected a scheduled one-shot event")
    if expected_delay then assert_equal(event.delay, expected_delay, "unexpected retry delay") end
    event.callback()
end

local runtime_chunk = loadfile(runtime_path)
assert_true(runtime_chunk, "could not load rts_runtime.lua")
runtime_chunk()

-- A transient finish failure must retain native bindings and participant
-- identity until the retry commits and restores the player.
reset_runtime()
local first_player = player(1)
world_players = { first_player }
local native = { despawns = 0 }
function native:DespawnOrUnsummon() self.despawns = self.despawns + 1 end
local first_match = {
    match_id = "11111111-1111-4111-8111-111111111111",
    epoch = 1,
    state_version = 4,
    status = "completed",
    bindings = { unit = { object = native } },
    players = { first_player },
    inflight = false,
    cleaned = false,
    heartbeat_at = 0,
}
RTS_V2_RUNTIME.matches[first_match.match_id] = first_match
RTS_V2_RUNTIME.by_player[first_player.guid] = first_match.match_id

local finish_calls = 0
post_handler = function(path, _body, callback)
    if path == "/rts/v2/adapter/finish" then
        finish_calls = finish_calls + 1
        if finish_calls == 1 then callback(503, nil)
        else callback(200, '{"restore_payload":"player%3A1~0~1~2~3~4~1"}') end
    elseif path == "/rts/v2/adapter/restore/ack" then
        callback(200, '{"acknowledged":true}')
    else
        fail("unexpected cleanup path " .. tostring(path))
    end
    return true
end

RTS_V2_RUNTIME.Cleanup(first_match, "completed", "primary_destroyed")
assert_true(first_match.cleanup_requested, "cleanup should stop normal runtime work immediately")
assert_true(not first_match.cleaned, "failed finish must not mark cleanup complete")
assert_equal(native.despawns, 0, "failed finish must retain native bindings")
assert_true(RTS_V2_RUNTIME.matches[first_match.match_id] == first_match,
    "failed finish must retain local match state")
assert_equal(RTS_V2_RUNTIME.by_player[first_player.guid], first_match.match_id,
    "failed finish must retain participant ownership")
run_next_event(1000)
assert_true(first_match.cleaned, "successful retry should complete cleanup")
assert_equal(finish_calls, 2, "cleanup should retry finish exactly once in the fixture")
assert_equal(native.despawns, 1, "native binding should despawn only after finish and restore")
assert_equal(first_player.teleports[#first_player.teleports][1], 0, "player map should be restored")
assert_equal(first_player.teleports[#first_player.teleports][2], 1, "player x should be restored")
assert_equal(first_player.scales[#first_player.scales], 1, "player scale should be restored")
assert_true(RTS_V2_RUNTIME.matches[first_match.match_id] == nil,
    "completed cleanup should release local match state")

-- Activation failure must enter the same abort/restore state machine and the
-- normal tick must not send commands or heartbeats while that cleanup waits.
reset_runtime()
local second_player = player(2)
world_players = { second_player }
local activation_finish_calls = 0
post_handler = function(path, body, callback)
    if path == "/rts/v2/adapter/connection" then
        assert_equal(body.state, "connected", "match start must persist the live connection")
        callback(200, '{}')
    elseif path == "/rts/v2/adapter/activate" then
        callback(503, nil)
    elseif path == "/rts/v2/adapter/finish" then
        activation_finish_calls = activation_finish_calls + 1
        assert_equal(body.terminal_status, "aborted", "activation failure must abort")
        assert_equal(body.reason, "activation_failed", "activation failure reason must be durable")
        if activation_finish_calls == 1 then callback(503, nil)
        else callback(200, '{"restore_payload":"player%3A2~1~11~12~13~1~1"}') end
    elseif path == "/rts/v2/adapter/restore/ack" then
        callback(200, '{"acknowledged":true}')
    else
        fail("unexpected activation recovery path " .. tostring(path))
    end
    return true
end

RTS_V2_RUNTIME.Start({ second_player },
    '{"match_id":"22222222-2222-4222-8222-222222222222","epoch":1,' ..
    '"state_version":0,"status":"provisioning",' ..
    '"payload":"arena=1;state_version=0;units=;buildings=;nodes="}')
run_next_event(900)
local second_match = RTS_V2_RUNTIME.matches["22222222-2222-4222-8222-222222222222"]
assert_true(second_match and second_match.cleanup_requested,
    "activation failure must request cleanup")
local posts_before_tick = #posts
RTS_V2_RUNTIME.Tick()
assert_equal(#posts, posts_before_tick, "cleanup-pending match must not tick or heartbeat")
run_next_event(1000)
assert_true(second_match.cleaned, "activation abort retry should finish cleanup")
assert_equal(activation_finish_calls, 2, "activation abort should retry transient finish failure")
assert_equal(second_player.teleports[#second_player.teleports][1], 1,
    "activation abort should restore the original map")
assert_equal(second_player.teleports[#second_player.teleports][2], 11,
    "activation abort should restore the original x")

print("RTS runtime recovery tests: PASS")
