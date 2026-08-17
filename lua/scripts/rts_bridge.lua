-- RTS v2 asynchronous transport, addon protocol, and chat fallback.
-- Deterministic rules live in the sidecar domain. Native spawn/sync/cleanup
-- lives in rts_runtime.lua. Nothing in this file blocks the world thread.

if not AI_MMO or not AI_MMO.RTS_V2_ENABLED then return end

RTS_V2_BRIDGE = RTS_V2_BRIDGE or {}
local Bridge = RTS_V2_BRIDGE
local PREFIX = "AIMMO_RTS"
local PROTOCOL = 1
local MAX_MESSAGE_BYTES = 240
local MAX_CHUNKS = 128
local MAX_RAW_CHUNK_BYTES = 120

Bridge.MAX_MESSAGE_BYTES = MAX_MESSAGE_BYTES
Bridge.MAX_CHUNKS = MAX_CHUNKS
Bridge.MAX_RAW_CHUNK_BYTES = MAX_RAW_CHUNK_BYTES

Bridge.sequences = Bridge.sequences or {}

local function trim(value)
    value = tostring(value or "")
    return value:gsub("^%s+", ""):gsub("%s+$", "")
end

local function escape(value)
    return (tostring(value or ""):gsub("([^%w%-%._~])", function(char)
        return string.format("%%%02X", string.byte(char))
    end))
end

local function unescape(value)
    return (tostring(value or ""):gsub("%%(%x%x)", function(hex)
        return string.char(tonumber(hex, 16))
    end))
end

local function checksum(payload)
    local a, b = 1, 0
    for index = 1, #payload do
        a = (a + string.byte(payload, index)) % 65521
        b = (b + a) % 65521
    end
    return string.format("%08x", b * 65536 + a)
end

local function encode_pairs(values)
    local keys, out = {}, {}
    for key in pairs(values or {}) do keys[#keys + 1] = tostring(key) end
    table.sort(keys)
    for _, key in ipairs(keys) do out[#out + 1] = escape(key) .. "=" .. escape(values[key]) end
    return table.concat(out, ";")
end

local function decode_pairs(payload)
    local values = {}
    for pair in tostring(payload or ""):gmatch("[^;]+") do
        local at = pair:find("=", 1, true)
        if at then values[unescape(pair:sub(1, at - 1))] = unescape(pair:sub(at + 1)) end
    end
    return values
end

local function json_string(json, key)
    if type(json) ~= "string" then return nil end
    local value = json:match('"' .. key .. '"%s*:%s*"(.-)"')
    if not value then return nil end
    return value:gsub('\\"', '"'):gsub("\\n", "\n"):gsub("\\r", "\r"):gsub("\\t", "\t"):gsub("\\\\", "\\")
end

local function json_number(json, key)
    if type(json) ~= "string" then return nil end
    return tonumber(json:match('"' .. key .. '"%s*:%s*(%-?%d+)'))
end

function Bridge.UUID()
    local stamp = os.time() % 0x100000000
    return string.format("%08x-%04x-4%03x-%x%03x-%04x%08x",
        (stamp + math.random(0, 0x7fffffff)) % 0x100000000,
        math.random(0, 0xffff), math.random(0, 0x0fff),
        8 + math.random(0, 3), math.random(0, 0x0fff),
        math.random(0, 0xffff), math.random(0, 0x7fffffff))
end

function Bridge.PlayerGuid(playerOrGuid)
    if type(playerOrGuid) == "number" then
        if playerOrGuid > 0 and playerOrGuid == math.floor(playerOrGuid) then return playerOrGuid end
        return nil
    end
    if type(playerOrGuid) == "string" and playerOrGuid:match("^%d+$") then
        local guid = tonumber(playerOrGuid)
        if guid and guid > 0 then return guid end
        return nil
    end
    local ok, guid = pcall(function()
        if not playerOrGuid or not playerOrGuid.GetGUIDLow then return nil end
        return playerOrGuid:GetGUIDLow()
    end)
    guid = ok and tonumber(guid) or nil
    if not guid or guid <= 0 or guid ~= math.floor(guid) then return nil end
    return guid
end

function Bridge.ResolvePlayer(playerOrGuid)
    local guid = Bridge.PlayerGuid(playerOrGuid)
    if not guid then return nil end
    if type(playerOrGuid) ~= "number" and type(playerOrGuid) ~= "string" then
        local ok, online = pcall(function() return playerOrGuid:IsInWorld() end)
        if ok and online then return playerOrGuid end
    end
    for _, candidate in ipairs(GetPlayersInWorld and GetPlayersInWorld() or {}) do
        if Bridge.PlayerGuid(candidate) == guid then
            local ok, online = pcall(function() return candidate:IsInWorld() end)
            if ok and online then return candidate end
        end
    end
    return nil
end

function Bridge.Actor(playerOrGuid)
    local guid = Bridge.PlayerGuid(playerOrGuid)
    return guid and ("player:" .. tostring(guid)) or nil
end

function Bridge.JsonString(json, key) return json_string(json, key) end
function Bridge.JsonNumber(json, key) return json_number(json, key) end
function Bridge.DecodePairs(payload) return decode_pairs(payload) end
function Bridge.EncodePairs(values) return encode_pairs(values) end
function Bridge.Unescape(value) return unescape(value) end

function Bridge.Post(path, body, callback)
    local headers = {
        Authorization = "Bearer " .. AI_MMO.RTS_RUNTIME_TOKEN,
        ["X-Request-ID"] = Bridge.UUID(),
    }
    return AI_MMO.sidecar_post_async(path, body, headers, function(status, response, responseHeaders)
        local ok, err = pcall(callback or function() end, status, response, responseHeaders)
        if not ok then print("[ai-mmo] RTS async callback failed: " .. tostring(err)) end
    end)
end

local function sequence_key(player, matchId)
    return tostring(player:GetGUIDLow()) .. ":" .. tostring(matchId)
end

local function sequence(player, matchId)
    local key = sequence_key(player, matchId)
    Bridge.sequences[key] = (Bridge.sequences[key] or 0) + 1
    return Bridge.sequences[key]
end

local function next_sequence(player, matchId)
    return (Bridge.sequences[sequence_key(player, matchId)] or 0) + 1
end

local function envelope(matchId, epoch, seq, messageType, payload)
    return table.concat({ PROTOCOL, escape(matchId), tonumber(epoch) or 0, tonumber(seq) or 0,
        escape(messageType), escape(payload or "") }, "|")
end

local function send_raw(player, matchId, epoch, messageType, payload)
    if not player or not player:IsInWorld() then return false end
    local message = envelope(matchId, epoch, sequence(player, matchId), messageType, payload)
    if #message > MAX_MESSAGE_BYTES then return false end
    local ok = pcall(function() player:SendAddonMessage(PREFIX, message, 7, player) end)
    return ok
end

local function planned_chunk(matchId, epoch, sequenceNumber, id, index, total, digest, data)
    local chunk = encode_pairs({ id = id, index = index, total = total, checksum = digest, data = data })
    return chunk, envelope(matchId, epoch, sequenceNumber, "SNAPSHOT_PART", chunk)
end

local function plan_chunks(player, matchId, epoch, payload, id, digest)
    local baseSequence = next_sequence(player, matchId) - 1
    local rawParts = {}
    local cursor = 1
    while cursor <= #payload do
        local index = #rawParts + 1
        if index > MAX_CHUNKS then return nil end
        local low = 1
        local high = math.min(MAX_RAW_CHUNK_BYTES, #payload - cursor + 1)
        local best = 0
        while low <= high do
            local size = math.floor((low + high) / 2)
            local data = payload:sub(cursor, cursor + size - 1)
            -- Size against the longest legal total field. Rebuilding with the
            -- actual total can only make the final envelope the same size or
            -- shorter, while sequence and index use their exact values.
            local _, candidate = planned_chunk(
                matchId, epoch, baseSequence + index, id, index, MAX_CHUNKS, digest, data)
            if #candidate <= MAX_MESSAGE_BYTES then
                best = size
                low = size + 1
            else
                high = size - 1
            end
        end
        if best == 0 then return nil end
        rawParts[index] = payload:sub(cursor, cursor + best - 1)
        cursor = cursor + best
    end

    local total = #rawParts
    if total < 1 or total > MAX_CHUNKS then return nil end
    local chunks = {}
    for index, data in ipairs(rawParts) do
        local chunk, candidate = planned_chunk(
            matchId, epoch, baseSequence + index, id, index, total, digest, data)
        if #candidate > MAX_MESSAGE_BYTES then return nil end
        chunks[index] = chunk
    end
    return chunks
end

function Bridge.Send(player, matchId, epoch, messageType, payload)
    payload = tostring(payload or "")
    if not player or not player:IsInWorld() then return false end
    local candidate = envelope(matchId, epoch, next_sequence(player, matchId), messageType, payload)
    if #candidate <= MAX_MESSAGE_BYTES then return send_raw(player, matchId, epoch, messageType, payload) end
    local id = Bridge.UUID()
    local digest = checksum(payload)
    local chunks = plan_chunks(player, matchId, epoch, payload, id, digest)
    if not chunks then return false end
    for _, chunk in ipairs(chunks) do
        if not send_raw(player, matchId, epoch, "SNAPSHOT_PART", chunk) then return false end
    end
    return true
end

function Bridge.SendState(player, response, welcome)
    local matchId = json_string(response, "match_id")
    local epoch = json_number(response, "epoch")
    local payload = json_string(response, "payload") or json_string(response, "snapshot_payload")
    if not matchId or not epoch or not payload then return false end
    if welcome then
        local state = decode_pairs(payload)
        send_raw(player, matchId, epoch, "WELCOME", encode_pairs({
            arena = state.arena or "", team = state.team or "",
            commander = state.commander or "human",
            objective = state.objective or "Destroy the enemy primary town hall",
        }))
    end
    return Bridge.Send(player, matchId, epoch, "SNAPSHOT", payload)
end

local function parse_envelope(message)
    local fields, start = {}, 1
    for _ = 1, 5 do
        local at = message:find("|", start, true)
        if not at then return nil end
        fields[#fields + 1] = message:sub(start, at - 1)
        start = at + 1
    end
    fields[#fields + 1] = message:sub(start)
    return {
        version = tonumber(fields[1]), match_id = unescape(fields[2]), epoch = tonumber(fields[3]) or 0,
        sequence = tonumber(fields[4]) or 0, type = unescape(fields[5]), payload = unescape(fields[6]),
    }
end

local function split_ids(value)
    local result = {}
    for item in tostring(value or ""):gmatch("[^,]+") do result[#result + 1] = item end
    return result
end

local function bounded_entity_summary(value, label)
    local count, shown = 0, {}
    for record in tostring(value or ""):gmatch("[^,]+") do
        count = count + 1
        if #shown < 5 then
            local parts = {}
            for part in (record .. "~"):gmatch("(.-)~") do parts[#parts + 1] = unescape(part) end
            local shortId = tostring(parts[1] or "?"):match(":entity:(.+)$") or tostring(parts[1] or "?")
            shown[#shown + 1] = string.format("%s#%s %s/%s",
                tostring(parts[2] or "entity"), shortId,
                tostring(parts[3] or "?"), tostring(parts[4] or "?"))
        end
    end
    local suffix = count > #shown and string.format(" (+%d more)", count - #shown) or ""
    return string.format("[RTS] %s %d: %s%s", label, count,
        #shown > 0 and table.concat(shown, ", ") or "none", suffix)
end

local function send_chat_snapshot(player, match, section)
    Bridge.Post("/rts/v2/adapter/snapshot", {
        actor_id = Bridge.Actor(player), match_id = match.match_id,
    }, function(status, response)
        local payload = status == 200 and response and json_string(response, "payload") or nil
        if not payload then
            player:SendBroadcastMessage("[RTS] State is temporarily unavailable.")
            return
        end
        local state = decode_pairs(payload)
        if section == "units" then
            player:SendBroadcastMessage(bounded_entity_summary(state.units, "units"))
        elseif section == "buildings" then
            player:SendBroadcastMessage(bounded_entity_summary(state.buildings, "buildings"))
        else
            player:SendBroadcastMessage(string.format(
                "[RTS] %s | gold %s wood %s stone %s | food %s/%s | %ss remaining",
                tostring(json_string(response, "status") or "active"),
                tostring(state.gold or 0), tostring(state.wood or 0), tostring(state.stone or 0),
                tostring(state.food_used or 0), tostring(state.food_cap or 0), tostring(state.timer or 0)))
        end
    end)
end

local function intent_from(values)
    local kind = values.type
    if kind == "move" then return { type = kind, entity_ids = split_ids(values.entity_ids), x = tonumber(values.x), y = tonumber(values.y) }
    elseif kind == "attack" then return { type = kind, entity_ids = split_ids(values.entity_ids), target_id = values.target_id }
    elseif kind == "stop" then return { type = kind, entity_ids = split_ids(values.entity_ids) }
    elseif kind == "set_group" then return { type = kind, entity_ids = split_ids(values.entity_ids), group = tonumber(values.group) }
    elseif kind == "assign_workers" then return { type = kind, worker_ids = split_ids(values.worker_ids), resource_node_id = values.resource_node_id }
    elseif kind == "build" then return { type = kind, worker_id = values.worker_id, building_type = values.building_type, x = tonumber(values.x), y = tonumber(values.y) }
    elseif kind == "train" then return { type = kind, building_id = values.building_id, unit_type = values.unit_type }
    elseif kind == "upgrade" then return { type = kind, building_id = values.building_id, upgrade_type = values.upgrade_type }
    elseif kind == "cancel" then return { type = kind, queue_id = values.queue_id }
    elseif kind == "surrender" then return { type = kind } end
    return nil
end

local function handle_addon(_event, sender, _chatType, prefix, message, _target)
    if prefix ~= PREFIX or not sender or not sender:IsInWorld() then return end
    if AI_MMO.is_playerbot_session(sender) then return end
    local parsed = parse_envelope(message or "")
    if not parsed then return end
    if parsed.version ~= PROTOCOL then
        Bridge.Send(sender, parsed.match_id, parsed.epoch, "UPGRADE_REQUIRED", encode_pairs({ required = PROTOCOL }))
        return
    end
    local runtime = RTS_V2_RUNTIME
    local match = runtime and runtime.FindByPlayer(sender) or nil
    if parsed.type == "HELLO" then
        if match then Bridge.Post("/rts/v2/adapter/snapshot", {
            actor_id = Bridge.Actor(sender), match_id = match.match_id,
        }, function(status, response)
            if status == 200 then Bridge.SendState(sender, response, true) end
        end) end
        return
    end
    if parsed.type == "ACK" then return end
    if parsed.type == "RESYNC" then
        if not match then return end
        Bridge.Post("/rts/v2/adapter/snapshot", {
            actor_id = Bridge.Actor(sender), match_id = match.match_id,
        }, function(status, response)
            if status == 200 then Bridge.SendState(sender, response, false) end
        end)
        return
    end
    if parsed.type ~= "COMMAND" or not match or parsed.match_id ~= match.match_id or parsed.epoch ~= match.epoch then return end
    local values = decode_pairs(parsed.payload)
    local intent = intent_from(values)
    if not intent or not values.command_id then
        Bridge.Send(sender, match.match_id, match.epoch, "COMMAND_ACK", encode_pairs({ status = "rejected", reason = "Malformed command" }))
        return
    end
    Bridge.Post("/rts/v2/adapter/command", {
        command_id = values.command_id, actor_id = Bridge.Actor(sender), match_id = match.match_id,
        epoch = match.epoch, expected_version = tonumber(values.expected_version) or 0, intent = intent,
    }, function(status, response)
        local payload = json_string(response, "payload")
        if payload then Bridge.Send(sender, match.match_id, match.epoch, "COMMAND_ACK", payload) end
        local snapshot = json_string(response, "snapshot_payload")
        if snapshot then
            Bridge.Send(sender, match.match_id, match.epoch, "SNAPSHOT", snapshot)
            if runtime then runtime.SyncPayload(match, snapshot) end
        end
        if status ~= 200 and not payload then
            Bridge.Send(sender, match.match_id, match.epoch, "COMMAND_ACK", encode_pairs({ status = "rejected", reason = "Command rejected" }))
        end
    end)
end

RegisterServerEvent(30, handle_addon)

local function origin(player)
    local scale = 1
    pcall(function() scale = player:GetScale() end)
    return {
        actor_id = Bridge.Actor(player), map = player:GetMapId(), x = player:GetX(), y = player:GetY(),
        z = player:GetZ(), orientation = player:GetO(), scale = scale,
    }
end

local function start_solo(player, arena, difficulty)
    local commandId = Bridge.UUID()
    player:SendBroadcastMessage("[RTS] Reserving arena " .. tostring(arena) .. "...")
    Bridge.Post("/rts/v2/adapter/solo", {
        command_id = commandId, actor_id = Bridge.Actor(player), arena_id = arena,
        difficulty = difficulty, origin = origin(player),
    }, function(status, response)
        if status ~= 201 or not response then
            player:SendBroadcastMessage("[RTS] Could not reserve a match.")
            return
        end
        if RTS_V2_RUNTIME then RTS_V2_RUNTIME.Start({ player }, response) end
    end)
end

local function find_player(name)
    local found = nil
    pcall(function() found = GetPlayerByName(name) end)
    return found
end

local function challenge(player, name, arena, difficulty)
    local opponent = find_player(name)
    if not opponent or not opponent:IsInWorld() or AI_MMO.is_playerbot_session(opponent) then
        player:SendBroadcastMessage("[RTS] That player is not online.") return
    end
    local commandId = Bridge.UUID()
    Bridge.Post("/rts/v2/adapter/challenge", {
        command_id = commandId, actor_id = Bridge.Actor(player), opponent_id = Bridge.Actor(opponent),
        arena_id = arena, difficulty = difficulty, origin = origin(player),
    }, function(status)
        if status ~= 201 then player:SendBroadcastMessage("[RTS] Challenge failed.") return end
        player:SendBroadcastMessage("[RTS] Challenge sent to " .. opponent:GetName() .. ".")
        opponent:SendBroadcastMessage("[RTS] " .. player:GetName() .. " challenged you. Type .rts accept or .rts decline within 90 seconds.")
    end)
end

local function resolve_challenge(player, accept)
    Bridge.Post("/rts/v2/adapter/pending", { actor_id = Bridge.Actor(player) }, function(status, pendingResponse)
        local matchId = pendingResponse and json_string(pendingResponse, "match_id")
        if status ~= 200 or not matchId then player:SendBroadcastMessage("[RTS] No pending challenge.") return end
        local epoch = json_number(pendingResponse, "epoch") or 1
        local version = json_number(pendingResponse, "state_version") or 0
        local path = accept and "/rts/v2/adapter/challenge/accept" or "/rts/v2/adapter/challenge/decline"
        local body = {
            command_id = Bridge.UUID(), actor_id = Bridge.Actor(player), match_id = matchId,
            epoch = epoch, expected_version = version,
        }
        local challengerId = json_string(pendingResponse, "challenger_id")
        local challenger = nil
        if challengerId then
            local guid = tonumber(challengerId:match("player:(%d+)"))
            for _, candidate in ipairs(GetPlayersInWorld and GetPlayersInWorld() or {}) do
                if candidate:GetGUIDLow() == guid then challenger = candidate break end
            end
        end
        if accept then
            if not challenger or not challenger:IsInWorld() then player:SendBroadcastMessage("[RTS] Challenger went offline.") return end
            body.origins = { origin(challenger), origin(player) }
        end
        Bridge.Post(path, body, function(resolveStatus, response)
            if resolveStatus ~= 200 then player:SendBroadcastMessage("[RTS] Challenge resolution failed.") return end
            if accept then RTS_V2_RUNTIME.Start({ challenger, player }, response)
            else player:SendBroadcastMessage("[RTS] Challenge declined.") end
        end)
    end)
end

local function command_hook(_event, player, command)
    if not player or type(command) ~= "string" then return end
    local raw = trim(command:gsub("^%.", ""))
    if not raw:lower():find("^rts") then return end
    local rest = trim(raw:sub(4))
    local lower = rest:lower()
    local arena, difficulty = lower:match("^solo%s+(%d+)%s+(%w+)")
    if lower == "solo" then start_solo(player, 1, "normal")
    elseif arena then start_solo(player, tonumber(arena), difficulty)
    elseif lower:match("^solo%s+(%d+)$") then start_solo(player, tonumber(lower:match("(%d+)")), "normal")
    elseif lower:find("^challenge%s+") then
        local name = rest:match("^[Cc][Hh][Aa][Ll][Ll][Ee][Nn][Gg][Ee]%s+(%S+)")
        if name then challenge(player, name, 1, "normal") end
    elseif lower == "accept" then resolve_challenge(player, true)
    elseif lower == "decline" then resolve_challenge(player, false)
    elseif lower == "status" or lower == "" then
        local match = RTS_V2_RUNTIME and RTS_V2_RUNTIME.FindByPlayer(player)
        if match then send_chat_snapshot(player, match, "status")
        else player:SendBroadcastMessage("[RTS] No active match.") end
    elseif lower == "units" or lower == "buildings" then
        local match = RTS_V2_RUNTIME and RTS_V2_RUNTIME.FindByPlayer(player)
        if match then send_chat_snapshot(player, match, lower)
        else player:SendBroadcastMessage("[RTS] No active match.") end
    elseif lower == "surrender" or lower == "ff" or lower == "concede" then
        local match = RTS_V2_RUNTIME and RTS_V2_RUNTIME.FindByPlayer(player)
        if not match then player:SendBroadcastMessage("[RTS] No active match.")
        else
            Bridge.Post("/rts/v2/adapter/command", {
                command_id = Bridge.UUID(), actor_id = Bridge.Actor(player), match_id = match.match_id,
                epoch = match.epoch, expected_version = match.state_version, intent = { type = "surrender" },
            }, function(_, response)
                local payload = response and json_string(response, "snapshot_payload")
                if payload then RTS_V2_RUNTIME.SyncPayload(match, payload) end
            end)
        end
    else
        player:SendBroadcastMessage("[RTS] .rts solo [1-3] [easy|normal|hard], challenge <player>, accept, decline, status, units, buildings, surrender")
    end
    return false
end
RegisterPlayerEvent(42, command_hook)

print("[ai-mmo] rts_bridge.lua loaded; async AIMMO_RTS v1 transport active")
