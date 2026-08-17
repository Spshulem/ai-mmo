-- RTS v2 native-world adapter. The sidecar owns economy, combat, timing, and
-- victory. This file materializes/synchronizes tagged match+epoch objects and
-- performs idempotent, match-scoped cleanup/origin restoration.

if not AI_MMO or not AI_MMO.RTS_V2_ENABLED then return end

RTS_V2_RUNTIME = RTS_V2_RUNTIME or {}
local Runtime = RTS_V2_RUNTIME
local Bridge = RTS_V2_BRIDGE

Runtime.matches = Runtime.matches or {}
Runtime.by_player = Runtime.by_player or {}
Runtime.pending_events = Runtime.pending_events or {}
Runtime.event_sequences = Runtime.event_sequences or {}
Runtime.events_inflight = Runtime.events_inflight or false
Runtime.reconcile_inflight = Runtime.reconcile_inflight or false
Runtime.reconcile_retry_scheduled = Runtime.reconcile_retry_scheduled or false
Runtime.recovery_inflight = Runtime.recovery_inflight or {}

local ARENAS = {
    [1] = { map = 0, a = { x = -10612, y = 1181, z = 35, o = 0 }, b = { x = -10292, y = 1151, z = 40, o = math.pi } },
    [2] = { map = 1, a = { x = 16124, y = 16266, z = 13.5, o = 0 }, b = { x = 16324, y = 16266, z = 13.5, o = math.pi } },
    [3] = { map = 0, a = { x = -9170, y = 150, z = 72, o = 0 }, b = { x = -8870, y = 150, z = 76, o = math.pi } },
}

local UNIT_ENTRY = { worker = 1308, grunt = 68, archer = 295, catapult = 16802 }
local BUILDING_ENTRY = { town_hall = 19006, barracks = 19003, lumber_mill = 19008, tower = 19289, shrine = 19054 }
local NODE_ENTRY = { gold_mine = 175557, tree = 175566, stone_deposit = 175557 }
local CLEANUP_RETRY_BASE_MS = 1000
local CLEANUP_RETRY_MAX_MS = 15000
local RECONNECT_GRACE_SEC = 90
local EVENT_BATCH_MAX = 100
local EVENT_QUEUE_MAX = 1000
local RECONCILE_RETRY_MAX = 5

local function json_string(json, key) return Bridge.JsonString(json, key) end
local function json_number(json, key) return Bridge.JsonNumber(json, key) end

local function player_guid(player)
    if Bridge and Bridge.PlayerGuid then return Bridge.PlayerGuid(player) end
    if type(player) == "number" then return player end
    if type(player) == "string" and player:match("^%d+$") then return tonumber(player) end
    if not player or not player.GetGUIDLow then return nil end
    local ok, value = pcall(function() return player:GetGUIDLow() end)
    if not ok then return nil end
    return tonumber(value)
end

local function resolve_player(playerOrGuid)
    if Bridge and Bridge.ResolvePlayer then return Bridge.ResolvePlayer(playerOrGuid) end
    local guid = player_guid(playerOrGuid)
    if not guid then return nil end
    if type(playerOrGuid) ~= "number" and type(playerOrGuid) ~= "string" then
        local ok, online = pcall(function() return playerOrGuid:IsInWorld() end)
        if ok and online then return playerOrGuid end
    end
    for _, player in ipairs(GetPlayersInWorld and GetPlayersInWorld() or {}) do
        if player_guid(player) == guid then
            local ok, online = pcall(function() return player:IsInWorld() end)
            if ok and online then return player end
        end
    end
    return nil
end

local function native_guid(object)
    if not object or not object.GetGUIDLow then return nil end
    local ok, value = pcall(function() return object:GetGUIDLow() end)
    if not ok or value == nil then return nil end
    value = tostring(value)
    if not value:match("^%d+$") then return nil end
    return value
end

local function first_online_player(match)
    for guid in pairs(match and match.player_guids or {}) do
        local player = resolve_player(guid)
        if player then return player end
    end
    for _, stale in ipairs(match and match.players or {}) do
        local player = resolve_player(stale)
        if player then return player end
    end
    return nil
end

local function next_runtime_sequence(match)
    local key = tostring(match.match_id) .. ":" .. tostring(match.epoch)
    local floor = os.time() * 1000
    Runtime.event_sequences[key] = math.max(Runtime.event_sequences[key] or floor, floor) + 1
    return Runtime.event_sequences[key]
end

local function queue_runtime_event(match, eventType, entityId, guid, payload)
    if not match or not match.match_id or not match.epoch then return false end
    if #Runtime.pending_events >= EVENT_QUEUE_MAX then
        print(string.format("[ai-mmo] RTS runtime event queue full match=%s epoch=%s type=%s",
            tostring(match.match_id), tostring(match.epoch), tostring(eventType)))
        return false
    end
    Runtime.pending_events[#Runtime.pending_events + 1] = {
        event_id = Bridge.UUID(),
        match_id = match.match_id,
        epoch = match.epoch,
        sequence = next_runtime_sequence(match),
        type = eventType,
        entity_id = entityId,
        native_guid = guid,
        observed_at_ms = os.time() * 1000,
        payload = payload or {},
    }
    return true
end

function Runtime.FlushEvents()
    if Runtime.events_inflight or #Runtime.pending_events == 0 then return end
    local count = math.min(#Runtime.pending_events, EVENT_BATCH_MAX)
    local events = {}
    for index = 1, count do events[index] = Runtime.pending_events[index] end
    Runtime.events_inflight = true
    Bridge.Post("/rts/v2/runtime/" .. AI_MMO.RTS_SERVER_ID .. "/events:batch", {
        events = events,
    }, function(status)
        Runtime.events_inflight = false
        if status ~= 200 then return end
        for _ = 1, count do table.remove(Runtime.pending_events, 1) end
    end)
end

local function decode_list(value)
    local rows = {}
    for record in tostring(value or ""):gmatch("[^,]+") do
        local parts = {}
        for part in (record .. "~"):gmatch("(.-)~") do parts[#parts + 1] = Bridge.Unescape(part) end
        if parts[1] and parts[1] ~= "" then
            rows[#rows + 1] = {
                id = parts[1], kind = parts[2], health = tonumber(parts[3]), max_health = tonumber(parts[4]),
                group = tonumber(parts[5]), x = tonumber(parts[6]) or 0, y = tonumber(parts[7]) or 0, team = parts[8],
            }
        end
    end
    return rows
end

local function player_by_actor(actor)
    local guid = tonumber(tostring(actor or ""):match("player:(%d+)"))
    if not guid then return nil end
    for _, player in ipairs(GetPlayersInWorld and GetPlayersInWorld() or {}) do
        if player:GetGUIDLow() == guid then return player end
    end
    return nil
end

local function world_position(arena, logicalX, logicalY)
    local centerX, centerY = (arena.a.x + arena.b.x) / 2, (arena.a.y + arena.b.y) / 2
    local dx, dy = arena.b.x - arena.a.x, arena.b.y - arena.a.y
    local length = math.sqrt(dx * dx + dy * dy)
    local ux, uy = dx / length, dy / length
    local vx, vy = -uy, ux
    local scale = length / 200
    return centerX + ux * logicalX * scale + vx * logicalY * scale,
           centerY + uy * logicalX * scale + vy * logicalY * scale,
           (arena.a.z + arena.b.z) / 2
end

local function spawn(match, row, category)
    if match.bindings[row.id] then return match.bindings[row.id] end
    local anchor = first_online_player(match)
    if not anchor then return nil end
    local arena = ARENAS[match.arena_id]
    if not arena then return nil end
    local x, y, z = world_position(arena, row.x, row.y)
    local object = nil
    if category == "unit" then
        local entry = UNIT_ENTRY[row.kind]
        if entry and anchor.SpawnCreature then pcall(function() object = anchor:SpawnCreature(entry, x, y, z, 0, 8, 0) end) end
    else
        local entry = category == "building" and BUILDING_ENTRY[row.kind] or NODE_ENTRY[row.kind]
        if entry and anchor.SummonGameObject then pcall(function() object = anchor:SummonGameObject(entry, x, y, z, 0, 0) end) end
    end
    if object then
        local guid = native_guid(object)
        match.bindings[row.id] = {
            object = object, native_guid = guid, category = category, kind = row.kind,
            health = row.health, x = row.x, y = row.y,
        }
        if guid then
            queue_runtime_event(match, "entity_spawned", row.id, guid, {
                category = category, blueprint_id = row.kind, team_id = row.team,
            })
        end
        print(string.format("[ai-mmo] RTS spawn match=%s epoch=%d entity=%s kind=%s",
            match.match_id, match.epoch, row.id, row.kind))
    end
    return match.bindings[row.id]
end

local function despawn(match, entityId, binding, reason)
    if not binding or not binding.object or binding.despawned then return false end
    local guid = binding.native_guid or native_guid(binding.object)
    local invoked = false
    local ok = pcall(function()
        if binding.object.DespawnOrUnsummon then
            binding.object:DespawnOrUnsummon(1)
            invoked = true
        elseif binding.object.RemoveFromWorld then
            binding.object:RemoveFromWorld()
            invoked = true
        end
    end)
    if not ok or not invoked then return false end
    binding.despawned = true
    if guid then
        queue_runtime_event(match, "entity_despawned", entityId, guid, {
            category = binding.category, reason = reason or "not_live",
        })
    end
    return true
end

function Runtime.FindByPlayer(player)
    local guid = player_guid(player)
    if not guid then return nil end
    local id = Runtime.by_player[guid]
    local match = id and Runtime.matches[id] or nil
    if not match or match.cleaned then
        Runtime.by_player[guid] = nil
        return nil
    end
    local participant = false
    match.player_guids = match.player_guids or {}
    for index, candidate in ipairs(match.players or {}) do
        if player_guid(candidate) == guid then
            match.players[index] = player
            match.player_guids[guid] = true
            participant = true
            break
        end
    end
    if not participant and match.player_guids[guid] then
        match.players[#match.players + 1] = player
        participant = true
    end
    if not participant then
        Runtime.by_player[guid] = nil
        return nil
    end
    return match
end

local function attach_player(match, player)
    local guid = player_guid(player)
    if not match or not guid then return false end
    match.players = match.players or {}
    match.player_guids = match.player_guids or {}
    for index, candidate in ipairs(match.players) do
        if player_guid(candidate) == guid then
            match.players[index] = player
            match.player_guids[guid] = true
            Runtime.by_player[guid] = match.match_id
            return true
        end
    end
    match.players[#match.players + 1] = player
    match.player_guids[guid] = true
    Runtime.by_player[guid] = match.match_id
    return true
end

function Runtime.SetConnection(match, player, state, force)
    local guid = player_guid(player)
    if not match or not guid or match.cleaned then return end
    match.connection_states = match.connection_states or {}
    if not force and match.connection_states[guid] == state then return end
    match.connection_states[guid] = state
    match.connection_tokens = match.connection_tokens or {}
    local token = Bridge.UUID()
    match.connection_tokens[guid] = token
    local actor = Bridge.Actor(guid)
    local function send(attempt)
        Bridge.Post("/rts/v2/adapter/connection", {
            actor_id = actor, match_id = match.match_id,
            epoch = match.epoch, state = state,
        }, function(status, response)
            if match.connection_tokens[guid] ~= token then return end
            if status ~= 200 then
                if attempt < RECONCILE_RETRY_MAX and not match.cleaned then
                    CreateLuaEvent(function()
                        if match.connection_tokens[guid] == token then send(attempt + 1) end
                    end, math.min(1000 * (2 ^ (attempt - 1)), 15000), 1)
                end
                return
            end
            if state ~= "disconnected" then return end
            local deadlineMs = json_number(response, "reconnectDeadlineMs")
            if deadlineMs then
                match.disconnect_deadlines = match.disconnect_deadlines or {}
                match.disconnect_deadlines[guid] = math.floor((deadlineMs + 999) / 1000)
            end
        end)
    end
    send(1)
end

function Runtime.SyncPayload(match, payload)
    if not match or match.cleaned or match.cleanup_requested then return end
    local values = Bridge.DecodePairs(payload)
    match.state_version = tonumber(values.state_version) or match.state_version
    local seen = {}
    for _, category in ipairs({ "unit", "building", "resource_node" }) do
        local key = category == "unit" and "units" or category == "building" and "buildings" or "nodes"
        for _, row in ipairs(decode_list(values[key])) do
            seen[row.id] = true
            local binding = spawn(match, row, category)
            if binding and binding.object then
                if row.health and row.health ~= binding.health and binding.object.SetHealth then
                    pcall(function() binding.object:SetHealth(math.max(1, row.health)) end)
                    binding.health = row.health
                end
                if category == "unit" and (row.x ~= binding.x or row.y ~= binding.y) then
                    local arena = ARENAS[match.arena_id]
                    local x, y, z = world_position(arena, row.x, row.y)
                    pcall(function()
                        if binding.object.MoveTo then binding.object:MoveTo(math.random(1, 0x7fffffff), x, y, z) end
                    end)
                    binding.x, binding.y = row.x, row.y
                end
            end
        end
    end
    for id, binding in pairs(match.bindings) do
        if not seen[id] then
            if despawn(match, id, binding, "authoritative_entity_removed") then
                match.bindings[id] = nil
            end
        end
    end
end

local function start_native(match, response)
    local payload = json_string(response, "payload")
    if not payload then return end
    local values = Bridge.DecodePairs(payload)
    match.arena_id = tonumber(values.arena) or 1
    local arena = ARENAS[match.arena_id]
    for index, guid in ipairs(match.participant_order or {}) do
        local player = resolve_player(guid)
        if player then
            local base = index == 1 and arena.a or arena.b
            pcall(function() player:Teleport(arena.map, base.x, base.y, base.z, base.o) end)
            pcall(function() player:SetScale(2.5) end)
        end
    end
    CreateLuaEvent(function()
        Runtime.SyncPayload(match, payload)
        local anchor = first_online_player(match)
        if not anchor then
            Runtime.Cleanup(match, "aborted", "participants_offline_before_activation")
            return
        end
        Bridge.Post("/rts/v2/adapter/activate", {
            actor_id = Bridge.Actor(anchor), match_id = match.match_id, epoch = match.epoch,
        }, function(status, activation)
            if status ~= 200 then
                for guid in pairs(match.player_guids or {}) do
                    local player = resolve_player(guid)
                    if player then
                        player:SendBroadcastMessage("[RTS] Arena activation failed; aborting safely and restoring your origin.")
                    end
                end
                Runtime.Cleanup(match, "aborted", "activation_failed")
                return
            end
            match.status = json_string(activation, "status") or "active"
            match.state_version = json_number(activation, "state_version") or match.state_version
            local activePayload = json_string(activation, "payload")
            if activePayload then Runtime.SyncPayload(match, activePayload) end
            for guid in pairs(match.player_guids or {}) do
                local participantGuid = guid
                local player = resolve_player(participantGuid)
                if player then
                    Bridge.Post("/rts/v2/adapter/snapshot", {
                        actor_id = Bridge.Actor(participantGuid), match_id = match.match_id,
                    }, function(snapshotStatus, snapshot)
                        local livePlayer = resolve_player(participantGuid)
                        if snapshotStatus == 200 and livePlayer then Bridge.SendState(livePlayer, snapshot, true) end
                    end)
                    player:SendBroadcastMessage("[RTS] Match active. AIRTSHud is connected; .rts status and .rts surrender remain available.")
                end
            end
        end)
    end, 900, 1)
end

function Runtime.Start(players, response)
    local matchId = json_string(response, "match_id")
    local epoch = json_number(response, "epoch") or 1
    if not matchId or not players[1] then return end
    local match = Runtime.matches[matchId] or {
        match_id = matchId, epoch = epoch, state_version = json_number(response, "state_version") or 0,
        status = json_string(response, "status") or "provisioning", bindings = {}, players = {},
        inflight = false, cleaned = false, cleanup_requested = false,
        cleanup_inflight = false, cleanup_retry_scheduled = false,
        cleanup_attempts = 0, terminal_sent = false, heartbeat_at = 0,
        heartbeat_inflight = false, player_guids = {}, connection_states = {},
        disconnect_deadlines = {},
    }
    if tonumber(match.epoch) ~= epoch then return end
    match.players = match.players or {}
    match.player_guids = match.player_guids or {}
    match.participant_order = match.participant_order or {}
    match.connection_states = match.connection_states or {}
    match.disconnect_deadlines = match.disconnect_deadlines or {}
    Runtime.matches[matchId] = match
    for _, player in ipairs(players) do
        if player then
            attach_player(match, player)
            local guid = player_guid(player)
            local ordered = false
            for _, existing in ipairs(match.participant_order) do
                if existing == guid then ordered = true; break end
            end
            if guid and not ordered then match.participant_order[#match.participant_order + 1] = guid end
            local ok, online = pcall(function() return player:IsInWorld() end)
            if ok and online then
                if guid then match.disconnect_deadlines[guid] = nil end
                Runtime.SetConnection(match, player, "connected", false)
            end
        end
    end
    start_native(match, response)
end

local function restore_from_payload(match, payload)
    local actions = decode_list(payload)
    local restored, failed = 0, 0
    for _, row in ipairs(actions) do
        local actor, map, x, y, z, orientation, scale = row.id, tonumber(row.kind), row.health, row.max_health, row.group, row.x, row.y
        local player = player_by_actor(actor)
        if player then
            local teleported, teleportResult = pcall(function()
                return player:Teleport(map, x, y, z, orientation or 0)
            end)
            local scaled, scaleResult = pcall(function()
                return player:SetScale(scale or 1)
            end)
            if teleported and teleportResult ~= false and scaled and scaleResult ~= false then
                restored = restored + 1
                -- A failed acknowledgement is safe: the durable
                -- restore_pending row will make login recovery repeat the
                -- idempotent teleport rather than lose the origin.
                Bridge.Post("/rts/v2/adapter/restore/ack", {
                    actor_id = actor, match_id = match.match_id,
                }, function() end)
            else
                failed = failed + 1
            end
        end
    end
    return restored, failed
end

local function finalize_cleanup(match)
    if not match or match.cleaned then return end
    for entityId, binding in pairs(match.bindings) do
        despawn(match, entityId, binding, "match_cleanup")
    end
    match.bindings = {}
    match.cleaned = true
    match.cleanup_inflight = false
    match.cleanup_retry_scheduled = false
    for guid in pairs(match.player_guids or {}) do
        if Runtime.by_player[guid] == match.match_id then Runtime.by_player[guid] = nil end
    end
    for _, player in ipairs(match.players or {}) do
        local guid = player_guid(player)
        if guid and Runtime.by_player[guid] == match.match_id then Runtime.by_player[guid] = nil end
    end
    Runtime.matches[match.match_id] = nil
end

local function cleanup_retry_delay(attempts)
    local exponent = math.min(math.max((tonumber(attempts) or 1) - 1, 0), 4)
    return math.min(CLEANUP_RETRY_BASE_MS * (2 ^ exponent), CLEANUP_RETRY_MAX_MS)
end

local function schedule_cleanup_retry(match)
    if not match or match.cleaned or match.cleanup_retry_scheduled then return end
    match.cleanup_retry_scheduled = true
    local delay = cleanup_retry_delay(match.cleanup_attempts)
    print(string.format("[ai-mmo] RTS cleanup retry match=%s epoch=%d attempt=%d delay_ms=%d",
        tostring(match.match_id), tonumber(match.epoch) or 0,
        tonumber(match.cleanup_attempts) or 0, delay))
    CreateLuaEvent(function()
        match.cleanup_retry_scheduled = false
        if not match.cleaned then
            Runtime.Cleanup(match, match.cleanup_terminal_status, match.cleanup_reason)
        end
    end, delay, 1)
end

local function verify_pending_restores(match, callback)
    local online, seen = {}, {}
    for _, player in ipairs(match.players or {}) do
        if player and player:IsInWorld() then
            local guid = player:GetGUIDLow()
            if not seen[guid] then
                seen[guid] = true
                online[#online + 1] = player
            end
        end
    end
    if #online == 0 then callback(true); return end

    local remaining, succeeded = #online, true
    for _, player in ipairs(online) do
        local actor = Bridge.Actor(player)
        Bridge.Post("/rts/v2/adapter/restore", { actor_id = actor }, function(status, response)
            if status ~= 200 or not response then
                succeeded = false
            else
                local payload = json_string(response, "restore_payload")
                local restoreMatchId = json_string(response, "match_id")
                if payload and payload ~= "" and restoreMatchId then
                    local _, failed = restore_from_payload({ match_id = restoreMatchId }, payload)
                    if failed > 0 then succeeded = false end
                end
            end
            remaining = remaining - 1
            if remaining == 0 then callback(succeeded) end
        end)
    end
end

local function finish_local_cleanup(match, response)
    local restore = response and json_string(response, "restore_payload")
    if restore and restore ~= "" then
        local _, failed = restore_from_payload(match, restore)
        if failed == 0 then finalize_cleanup(match)
        else schedule_cleanup_retry(match) end
        return
    end

    -- The finish commit may have succeeded while its response was lost. An
    -- idempotent retry then returns an empty restore list, so query each
    -- online participant's durable restore_pending row before dropping local
    -- match state. Offline participants remain recoverable on their next login.
    verify_pending_restores(match, function(ok)
        if ok then finalize_cleanup(match)
        else schedule_cleanup_retry(match) end
    end)
end

function Runtime.Cleanup(match, terminalStatus, reason)
    if not match or match.cleaned then return end
    match.cleanup_requested = true
    match.cleanup_terminal_status = match.cleanup_terminal_status or terminalStatus or "completed"
    match.cleanup_reason = match.cleanup_reason or reason or "match_complete"
    if match.cleanup_inflight or match.cleanup_retry_scheduled then return end

    local anchor = match.players and match.players[1]
    if not anchor then
        match.cleanup_attempts = (match.cleanup_attempts or 0) + 1
        schedule_cleanup_retry(match)
        return
    end
    match.cleanup_inflight = true
    match.cleanup_attempts = (match.cleanup_attempts or 0) + 1
    Bridge.Post("/rts/v2/adapter/finish", {
        actor_id = Bridge.Actor(anchor), match_id = match.match_id, epoch = match.epoch,
        terminal_status = match.cleanup_terminal_status, reason = match.cleanup_reason,
    }, function(status, response)
        match.cleanup_inflight = false
        if status ~= 200 or not response then
            schedule_cleanup_retry(match)
            return
        end
        finish_local_cleanup(match, response)
    end)
end

local ACTION_TYPES = {
    bind_entity = true, cleanup_match = true, despawn_entity = true,
    resume_match = true, spawn_entity = true,
}

local function valid_match_id(value)
    return type(value) == "string" and
        value:match("^[%x][%x][%x][%x][%x][%x][%x][%x]%-[%x][%x][%x][%x]%-[%x][%x][%x][%x]%-[%x][%x][%x][%x]%-[%x][%x][%x][%x][%x][%x][%x][%x][%x][%x][%x][%x]$") ~= nil
end

local function decode_actions(payload)
    local actions = {}
    for record in tostring(payload or ""):gmatch("[^,]+") do
        local fields = {}
        for part in (record .. "~"):gmatch("(.-)~") do
            fields[#fields + 1] = Bridge.Unescape(part)
        end
        local epoch = tonumber(fields[3])
        if ACTION_TYPES[fields[1]] and valid_match_id(fields[2]) and
            epoch and epoch > 0 and epoch == math.floor(epoch) then
            actions[#actions + 1] = {
                type = fields[1], match_id = fields[2], epoch = epoch,
                entity_id = fields[4], native_guid = fields[5],
                blueprint_id = fields[6], team_id = fields[7], reason = fields[8],
            }
        end
    end
    return actions
end

local function exact_local_match(action)
    local match = Runtime.matches[action.match_id]
    if not match or match.cleaned or tonumber(match.epoch) ~= action.epoch then return nil end
    return match
end

local function request_match_snapshot(match)
    if not match or match.snapshot_inflight or match.cleanup_requested then return end
    local player = first_online_player(match)
    if not player then return end
    match.snapshot_inflight = true
    Bridge.Post("/rts/v2/adapter/snapshot", {
        actor_id = Bridge.Actor(player), match_id = match.match_id,
    }, function(status, response)
        match.snapshot_inflight = false
        if status ~= 200 or not response or match.cleanup_requested then return end
        local responseMatchId = json_string(response, "match_id")
        local responseEpoch = json_number(response, "epoch")
        local payload = json_string(response, "payload") or json_string(response, "snapshot_payload")
        if responseMatchId == match.match_id and responseEpoch == match.epoch and payload then
            Runtime.SyncPayload(match, payload)
        end
    end)
end

local function resume_local_match(match)
    if not match or match.resume_inflight or match.cleanup_requested then return end
    local player = first_online_player(match)
    if not player then return end
    match.resume_inflight = true
    Bridge.Post("/rts/v2/adapter/active", { actor_id = Bridge.Actor(player) }, function(status, response)
        match.resume_inflight = false
        if status ~= 200 or not response or match.cleanup_requested then return end
        if json_string(response, "match_id") ~= match.match_id or
            json_number(response, "epoch") ~= match.epoch then return end
        Runtime.Start(match.players, response)
    end)
end

function Runtime.ApplyReconcilePayload(payload)
    local snapshots = {}
    for _, action in ipairs(decode_actions(payload)) do
        local match = exact_local_match(action)
        if match then
            if action.type == "despawn_entity" then
                local binding = match.bindings[action.entity_id]
                local guid = binding and (binding.native_guid or native_guid(binding.object)) or nil
                if binding and guid and guid == action.native_guid and
                    despawn(match, action.entity_id, binding, action.reason or "reconcile") then
                    match.bindings[action.entity_id] = nil
                end
            elseif action.type == "bind_entity" then
                local binding = match.bindings[action.entity_id]
                local guid = binding and (binding.native_guid or native_guid(binding.object)) or nil
                if binding and guid == action.native_guid then binding.native_guid = guid end
            elseif action.type == "spawn_entity" then
                snapshots[match.match_id] = match
            elseif action.type == "cleanup_match" then
                local terminal = (match.status == "completed" or match.status == "expired" or match.status == "aborted")
                    and match.status or "aborted"
                Runtime.Cleanup(match, terminal, action.reason or "reconcile_cleanup")
            elseif action.type == "resume_match" then
                resume_local_match(match)
            end
        end
    end
    for _, match in pairs(snapshots) do request_match_snapshot(match) end
end

function Runtime.CurrentBindings()
    local entities = {}
    for _, match in pairs(Runtime.matches) do
        if match and not match.cleaned then
            for entityId, binding in pairs(match.bindings or {}) do
                local guid = binding.native_guid or native_guid(binding.object)
                if guid then
                    entities[#entities + 1] = {
                        native_guid = guid, match_id = match.match_id,
                        epoch = match.epoch, entity_id = entityId,
                    }
                end
            end
        end
    end
    table.sort(entities, function(left, right)
        local a = tostring(left.match_id) .. ":" .. tostring(left.epoch) .. ":" .. tostring(left.entity_id)
        local b = tostring(right.match_id) .. ":" .. tostring(right.epoch) .. ":" .. tostring(right.entity_id)
        return a < b
    end)
    while #entities > 1000 do table.remove(entities) end
    return entities
end

function Runtime.Reconcile()
    if Runtime.reconcile_inflight then return end
    Runtime.reconcile_inflight = true
    Bridge.Post("/rts/v2/runtime/" .. AI_MMO.RTS_SERVER_ID .. "/reconcile", {
        entities = Runtime.CurrentBindings(),
    }, function(status, response)
        Runtime.reconcile_inflight = false
        if status == 200 and response then
            Runtime.reconcile_attempts = 0
            local payload = json_string(response, "action_payload")
            if payload then Runtime.ApplyReconcilePayload(payload) end
            return
        end
        Runtime.reconcile_attempts = (Runtime.reconcile_attempts or 0) + 1
        if Runtime.reconcile_attempts > RECONCILE_RETRY_MAX or Runtime.reconcile_retry_scheduled then return end
        Runtime.reconcile_retry_scheduled = true
        local delay = math.min(1000 * (2 ^ (Runtime.reconcile_attempts - 1)), 15000)
        CreateLuaEvent(function()
            Runtime.reconcile_retry_scheduled = false
            Runtime.Reconcile()
        end, delay, 1)
    end)
end

function Runtime.Tick()
    local tickStarted = os.clock()
    Runtime.FlushEvents()
    for _, match in pairs(Runtime.matches) do
        if not match.cleaned and not match.cleanup_requested then
            local reconnectExpired = false
            for _, deadline in pairs(match.disconnect_deadlines or {}) do
                if deadline and os.time() >= deadline then reconnectExpired = true; break end
            end
            if reconnectExpired then
                Runtime.Cleanup(match, "aborted", "reconnect_timeout")
            else
                local tickPlayer = first_online_player(match)
                if tickPlayer and not match.inflight then
                    match.inflight = true
                    Bridge.Post("/rts/v2/adapter/tick", {
                        actor_id = Bridge.Actor(tickPlayer), match_id = match.match_id,
                    }, function(status, response)
                        match.inflight = false
                        if match.cleanup_requested then return end
                        if status ~= 200 or not response then return end
                        local newStatus = json_string(response, "status") or match.status
                        local payload = json_string(response, "snapshot_payload") or json_string(response, "payload")
                        if payload then
                            Runtime.SyncPayload(match, payload)
                            if tickPlayer:IsInWorld() then
                                Bridge.Send(tickPlayer, match.match_id, match.epoch, "SNAPSHOT", payload)
                            end
                            for _, other in ipairs(match.players) do
                                if other ~= tickPlayer and other and other:IsInWorld() then
                                    Bridge.Post("/rts/v2/adapter/snapshot", {
                                        actor_id = Bridge.Actor(other), match_id = match.match_id,
                                    }, function(snapshotStatus, snapshot)
                                        local otherPayload = snapshotStatus == 200 and json_string(snapshot, "payload") or nil
                                        if otherPayload then Bridge.Send(other, match.match_id, match.epoch, "SNAPSHOT", otherPayload) end
                                        if newStatus == "completed" then
                                            Bridge.Send(other, match.match_id, match.epoch, "MATCH_END", Bridge.EncodePairs({
                                                result = json_string(snapshot, "actor_result") or "completed",
                                                reason = json_string(snapshot, "finish_reason") or "match_complete",
                                            }))
                                        end
                                    end)
                                end
                            end
                        end
                        match.status = newStatus
                        if newStatus == "completed" and not match.terminal_sent then
                            match.terminal_sent = true
                            if tickPlayer:IsInWorld() then
                                Bridge.Send(tickPlayer, match.match_id, match.epoch, "MATCH_END", Bridge.EncodePairs({
                                    result = json_string(response, "actor_result") or "completed",
                                    reason = json_string(response, "finish_reason") or "match_complete",
                                }))
                            end
                            CreateLuaEvent(function()
                                Runtime.Cleanup(match, "completed", json_string(response, "finish_reason") or "match_complete")
                            end, 2500, 1)
                        end
                    end)
                end
                if not match.heartbeat_inflight and os.time() - (match.heartbeat_at or 0) >= 8 then
                    match.heartbeat_at = os.time()
                    match.heartbeat_inflight = true
                    queue_runtime_event(match, "heartbeat", nil, nil, {
                        world_tick_dispatch_ms = math.floor((os.clock() - tickStarted) * 1000000 + 0.5) / 1000,
                        http_inflight = tonumber(AI_MMO.HTTP_INFLIGHT) or 0,
                    })
                    Bridge.Post("/rts/v2/runtime/" .. AI_MMO.RTS_SERVER_ID .. "/lease", {
                        operation = "heartbeat", match_id = match.match_id, epoch = match.epoch, ttl_ms = 15000,
                    }, function()
                        match.heartbeat_inflight = false
                    end)
                end
            end
        end
    end
end

local function request_origin_restore(playerOrGuid)
    local guid = player_guid(playerOrGuid)
    if not guid then return end
    Bridge.Post("/rts/v2/adapter/restore", { actor_id = Bridge.Actor(guid) }, function(restoreStatus, restoreResponse)
        local payload = restoreStatus == 200 and json_string(restoreResponse, "restore_payload") or nil
        local matchId = restoreResponse and json_string(restoreResponse, "match_id")
        if payload and matchId then
            restore_from_payload({ match_id = matchId }, payload)
            local player = resolve_player(guid)
            if player then player:SendBroadcastMessage("[RTS] Your interrupted match origin was restored.") end
        end
    end)
end

local function recover_live_player(player)
    local guid = player_guid(player)
    if not guid or Runtime.recovery_inflight[guid] then return end
    local match = Runtime.FindByPlayer(player)
    if match and match.cleanup_requested then
        request_origin_restore(player)
        return
    end
    if match then
        local deadline = guid and match.disconnect_deadlines and match.disconnect_deadlines[guid] or nil
        if deadline and os.time() >= deadline then
            Runtime.Cleanup(match, "aborted", "reconnect_timeout")
            return
        end
        if guid then match.disconnect_deadlines[guid] = nil end
    end
    Runtime.recovery_inflight[guid] = true
    Bridge.Post("/rts/v2/adapter/active", { actor_id = Bridge.Actor(guid) }, function(status, response)
        Runtime.recovery_inflight[guid] = nil
        local responseMatchId = response and json_string(response, "match_id")
        if status == 200 and responseMatchId then
            local livePlayer = resolve_player(guid)
            if not livePlayer then return end
            local responseEpoch = json_number(response, "epoch")
            local current = Runtime.matches[responseMatchId]
            if current and tonumber(current.epoch) == responseEpoch then
                attach_player(current, livePlayer)
                Runtime.Start({ livePlayer }, response)
            else
                Runtime.Start({ livePlayer }, response)
            end
            return
        end
        request_origin_restore(guid)
    end)
end

function Runtime.RecoverOnlinePlayers()
    for _, player in ipairs(GetPlayersInWorld and GetPlayersInWorld() or {}) do
        if player and not AI_MMO.is_playerbot_session(player) then recover_live_player(player) end
    end
end

function Runtime.HandleLogin(_event, player)
    if not player or AI_MMO.is_playerbot_session(player) then return end
    player:RegisterEvent(function(_e, _d, _r, live)
        recover_live_player(live)
    end, 2000, 1)
end

function Runtime.HandleLogout(_event, player)
    if not player or AI_MMO.is_playerbot_session(player) then return end
    local match = Runtime.FindByPlayer(player)
    local guid = player_guid(player)
    if not match or not guid or match.cleanup_requested then return end
    match.disconnect_deadlines = match.disconnect_deadlines or {}
    match.disconnect_deadlines[guid] = os.time() + RECONNECT_GRACE_SEC
    Runtime.SetConnection(match, player, "disconnected", true)
end

RegisterPlayerEvent(3, Runtime.HandleLogin)
RegisterPlayerEvent(4, Runtime.HandleLogout)

CreateLuaEvent(function() Runtime.Tick() end, 1000, 0)
CreateLuaEvent(function() Runtime.Reconcile() end, 1500, 1)
CreateLuaEvent(function() Runtime.RecoverOnlinePlayers() end, 2500, 1)
CreateLuaEvent(function() Runtime.Reconcile() end, 30000, 0)
print("[ai-mmo] rts_runtime.lua loaded; scoped native registry, reconciliation, and recovery tick active")
