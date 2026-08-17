local runtime_path = arg and arg[1] or "lua/scripts/rts_runtime.lua"

local function fail(message)
    error("RTS runtime reconciliation test failed: " .. tostring(message), 2)
end

local function assert_true(value, message)
    if not value then fail(message) end
end

local function assert_equal(actual, expected, message)
    if actual ~= expected then
        fail(string.format("%s (expected=%s actual=%s)", message, tostring(expected), tostring(actual)))
    end
end

local scheduled, posts, handlers = {}, {}, {}
local uuid_sequence = 0

function CreateLuaEvent(callback, delay, repeats)
    if repeats == 1 then scheduled[#scheduled + 1] = { callback = callback, delay = delay } end
    return #scheduled
end

function RegisterPlayerEvent(event, callback) handlers[event] = callback end
function GetPlayersInWorld() return {} end

AI_MMO = {
    RTS_V2_ENABLED = true,
    RTS_SERVER_ID = "test-runtime",
    HTTP_INFLIGHT = 2,
    is_playerbot_session = function() return false end,
}

local function unescape(value)
    return (tostring(value or ""):gsub("%%(%x%x)", function(hex)
        return string.char(tonumber(hex, 16))
    end))
end

local function json_string(json, key)
    return type(json) == "string" and json:match('"' .. key .. '"%s*:%s*"(.-)"') or nil
end

local function decode_pairs(payload)
    local values = {}
    for pair in tostring(payload or ""):gmatch("[^;]+") do
        local at = pair:find("=", 1, true)
        if at then values[unescape(pair:sub(1, at - 1))] = unescape(pair:sub(at + 1)) end
    end
    return values
end

local post_handler = nil
RTS_V2_BRIDGE = {
    UUID = function()
        uuid_sequence = uuid_sequence + 1
        return string.format("00000000-0000-4000-8000-%012d", uuid_sequence)
    end,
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

local function native(guid)
    local value = { guid = guid, despawns = 0 }
    function value:GetGUIDLow() return self.guid end
    function value:DespawnOrUnsummon() self.despawns = self.despawns + 1 end
    function value:SetHealth() end
    function value:MoveTo() end
    return value
end

local function player(guid)
    local value = { guid = guid, online = true, spawned = {}, messages = {} }
    function value:GetGUIDLow() return self.guid end
    function value:IsInWorld() return self.online end
    function value:SpawnCreature()
        local object = native(500 + #self.spawned + 1)
        self.spawned[#self.spawned + 1] = object
        return object
    end
    function value:SummonGameObject() return self:SpawnCreature() end
    function value:RegisterEvent(callback, delay)
        scheduled[#scheduled + 1] = { callback = function() callback(0, 0, 0, self) end, delay = delay }
    end
    function value:SendBroadcastMessage(message) self.messages[#self.messages + 1] = message end
    function value:Teleport() return true end
    function value:SetScale() return true end
    return value
end

local chunk = loadfile(runtime_path)
assert_true(chunk, "could not load rts_runtime.lua")
chunk()
scheduled, posts = {}, {}
RTS_V2_RUNTIME.matches = {}
RTS_V2_RUNTIME.by_player = {}
RTS_V2_RUNTIME.pending_events = {}
RTS_V2_RUNTIME.events_inflight = false

-- Native materialization and removal must be reported with the exact durable
-- match identity, epoch, entity ID, and native GUID.
local match_id = "11111111-1111-4111-8111-111111111111"
local live = player(7)
local match = {
    match_id = match_id, epoch = 3, arena_id = 1, state_version = 0,
    status = "active", bindings = {}, players = { live }, player_guids = { [7] = true },
    connection_states = {}, disconnect_deadlines = {}, cleaned = false,
    cleanup_requested = false, heartbeat_at = os.time(),
}
RTS_V2_RUNTIME.matches[match_id] = match
RTS_V2_RUNTIME.by_player[7] = match_id
RTS_V2_RUNTIME.SyncPayload(match,
    "state_version=1;units=entity-a~worker~100~100~~0~0~team_a;buildings=;nodes=")
assert_true(match.bindings["entity-a"], "snapshot should materialize the missing unit")
assert_equal(match.bindings["entity-a"].native_guid, "501", "spawn must retain the native GUID")
assert_equal(#RTS_V2_RUNTIME.pending_events, 1, "spawn must enqueue one runtime event")

local accepted_events = nil
post_handler = function(path, body, callback)
    assert_equal(path, "/rts/v2/runtime/test-runtime/events:batch", "events use the authenticated runtime route")
    accepted_events = body.events
    callback(200, '{"accepted":1}')
    return true
end
RTS_V2_RUNTIME.FlushEvents()
assert_equal(#accepted_events, 1, "one native spawn should be batched")
assert_equal(accepted_events[1].type, "entity_spawned", "spawn event type")
assert_equal(accepted_events[1].match_id, match_id, "spawn event match scope")
assert_equal(accepted_events[1].epoch, 3, "spawn event epoch")
assert_equal(accepted_events[1].native_guid, "501", "spawn event native GUID")

RTS_V2_RUNTIME.SyncPayload(match, "state_version=2;units=;buildings=;nodes=")
assert_equal(live.spawned[1].despawns, 1, "authoritative removal should despawn its native object")
assert_equal(RTS_V2_RUNTIME.pending_events[1].type, "entity_despawned", "despawn must be reported")
RTS_V2_RUNTIME.pending_events = {}

-- Reconcile actions may never search globally: a stale epoch or wrong GUID is
-- ignored, while an exact identity removes only that match's binding.
local other_id = "22222222-2222-4222-8222-222222222222"
local first_native, other_native = native(601), native(602)
match.bindings["shared"] = { object = first_native, native_guid = "601", category = "unit" }
local other = {
    match_id = other_id, epoch = 3, arena_id = 1, bindings = {
        shared = { object = other_native, native_guid = "602", category = "unit" },
    }, players = {}, player_guids = {}, cleaned = false, cleanup_requested = false,
}
RTS_V2_RUNTIME.matches[other_id] = other
RTS_V2_RUNTIME.ApplyReconcilePayload(
    "despawn_entity~" .. match_id .. "~2~shared~601~~~stale_epoch," ..
    "despawn_entity~" .. match_id .. "~3~shared~999~~~wrong_guid")
assert_equal(first_native.despawns, 0, "stale or mismatched action must be ignored")
assert_equal(other_native.despawns, 0, "another match must remain untouched")
RTS_V2_RUNTIME.ApplyReconcilePayload(
    "despawn_entity~" .. match_id .. "~3~shared~601~~~orphan")
assert_equal(first_native.despawns, 1, "exact scoped action should despawn once")
assert_equal(other_native.despawns, 0, "scoped reconciliation must not globally clean")

-- Startup reconciliation reports only the bindings this runtime actually
-- owns and applies the compact response asynchronously.
local reconciled = false
post_handler = function(path, body, callback)
    assert_equal(path, "/rts/v2/runtime/test-runtime/reconcile", "startup reconciliation route")
    assert_equal(#body.entities, 1, "only the remaining native binding should be reported")
    assert_equal(body.entities[1].match_id, other_id, "reported binding preserves match scope")
    callback(200, '{"action_payload":"despawn_entity~' .. other_id .. '~3~shared~602~~~orphan"}')
    reconciled = true
    return true
end
RTS_V2_RUNTIME.Reconcile()
assert_true(reconciled, "startup reconciliation callback should complete")
assert_equal(other_native.despawns, 1, "compact reconcile action should be applied")

-- Logout persists disconnection and starts a 90-second grace; expiry aborts
-- through the normal finish/restore path while the heartbeat loop stays async.
RTS_V2_RUNTIME.pending_events = {}
RTS_V2_RUNTIME.matches = { [match_id] = match }
match.bindings = {}
match.cleaned = false
match.cleanup_requested = false
match.players = { live }
match.player_guids = { [7] = true }
match.disconnect_deadlines = {}
match.connection_states = { [7] = "connected" }
RTS_V2_RUNTIME.matches[match_id] = match
RTS_V2_RUNTIME.by_player[7] = match_id
post_handler = function(path, body, callback)
    if path == "/rts/v2/adapter/connection" then
        assert_equal(body.state, "disconnected", "logout must persist disconnected state")
        callback(200, '{"reconnectDeadlineMs":9999999999999}')
    elseif path == "/rts/v2/adapter/finish" then
        assert_equal(body.terminal_status, "aborted", "grace expiry must abort")
        assert_equal(body.reason, "reconnect_timeout", "grace expiry reason")
        callback(200, '{"restore_payload":""}')
    else
        fail("unexpected reconnect path " .. tostring(path))
    end
    return true
end
RTS_V2_RUNTIME.HandleLogout(4, live)
assert_equal(match.connection_states[7], "disconnected", "local connection state should update")
live.online = false
match.disconnect_deadlines[7] = os.time() - 1
RTS_V2_RUNTIME.Tick()
assert_true(match.cleaned, "expired reconnect grace must converge through cleanup")

-- A stale by_player entry must not short-circuit login recovery.
scheduled, posts = {}, {}
live.online = true
RTS_V2_RUNTIME.by_player[7] = "33333333-3333-4333-8333-333333333333"
local active_requested = false
post_handler = function(path, _body, callback)
    if path == "/rts/v2/adapter/active" then
        active_requested = true
        callback(200, '{"active":null}')
    elseif path == "/rts/v2/adapter/restore" then
        callback(200, '{"restore":null}')
    else
        fail("unexpected login recovery path " .. tostring(path))
    end
    return true
end
RTS_V2_RUNTIME.HandleLogin(3, live)
assert_equal(#scheduled, 1, "login recovery should remain delayed and nonblocking")
scheduled[1].callback()
assert_true(active_requested, "stale by_player mapping must be discarded before active lookup")
assert_true(RTS_V2_RUNTIME.by_player[7] == nil, "stale by_player mapping should be cleared")

print("RTS runtime reconciliation tests: PASS")
