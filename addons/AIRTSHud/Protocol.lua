AIRTSHud = AIRTSHud or {}
if type(AIRTSHud.Protocol) ~= "table" then AIRTSHud.Protocol = {} end

local Addon = AIRTSHud
local Protocol = Addon.Protocol

Protocol.MAX_MESSAGE_BYTES = 240
Protocol.CHUNK_PAYLOAD_BYTES = 120
Protocol.CHUNK_TTL_SECONDS = 15
Protocol.MAX_REORDER_BUFFER = 32
Protocol.pending = {}
Protocol.chunks = {}
Protocol.clientSequence = 0

local function now()
    if GetTime then return GetTime() end
    return os and os.time and os.time() or 0
end

function Protocol.Escape(value)
    value = tostring(value or "")
    return (value:gsub("([^%w%-%._~])", function(char)
        return string.format("%%%02X", string.byte(char))
    end))
end

function Protocol.Unescape(value)
    value = tostring(value or "")
    return (value:gsub("%%(%x%x)", function(hex)
        return string.char(tonumber(hex, 16))
    end))
end

function Protocol.EncodePairs(values)
    local keys = {}
    for key in pairs(values or {}) do table.insert(keys, tostring(key)) end
    table.sort(keys)
    local out = {}
    for _, key in ipairs(keys) do
        table.insert(out, Protocol.Escape(key) .. "=" .. Protocol.Escape(values[key]))
    end
    return table.concat(out, ";")
end

function Protocol.DecodePairs(payload)
    local values = {}
    for pair in string.gmatch(tostring(payload or ""), "[^;]+") do
        local at = string.find(pair, "=", 1, true)
        if at then
            local key = Protocol.Unescape(string.sub(pair, 1, at - 1))
            values[key] = Protocol.Unescape(string.sub(pair, at + 1))
        end
    end
    return values
end

function Protocol.Checksum(payload)
    local a, b = 1, 0
    payload = tostring(payload or "")
    for index = 1, #payload do
        a = (a + string.byte(payload, index)) % 65521
        b = (b + a) % 65521
    end
    return string.format("%08x", b * 65536 + a)
end

function Protocol.EncodeEnvelope(matchId, epoch, sequence, messageType, payload)
    return table.concat({
        tostring(Addon.PROTOCOL_VERSION),
        Protocol.Escape(matchId),
        tostring(tonumber(epoch) or 0),
        tostring(tonumber(sequence) or 0),
        Protocol.Escape(messageType),
        Protocol.Escape(payload),
    }, "|")
end

function Protocol.DecodeEnvelope(message)
    local fields = {}
    local start = 1
    for _ = 1, 5 do
        local separator = string.find(message, "|", start, true)
        if not separator then return nil, "malformed_envelope" end
        table.insert(fields, string.sub(message, start, separator - 1))
        start = separator + 1
    end
    table.insert(fields, string.sub(message, start))
    local version = tonumber(fields[1])
    if version ~= Addon.PROTOCOL_VERSION then return nil, "protocol_mismatch" end
    local envelope = {
        version = version,
        matchId = Protocol.Unescape(fields[2]),
        epoch = tonumber(fields[3]) or 0,
        sequence = tonumber(fields[4]) or 0,
        type = Protocol.Unescape(fields[5]),
        payload = Protocol.Unescape(fields[6]),
    }
    if envelope.type == "" then return nil, "missing_type" end
    return envelope
end

function Protocol.Chunk(snapshotId, payload)
    payload = tostring(payload or "")
    local checksum = Protocol.Checksum(payload)
    local count = math.max(1, math.ceil(#payload / Protocol.CHUNK_PAYLOAD_BYTES))
    local parts = {}
    for index = 1, count do
        local first = ((index - 1) * Protocol.CHUNK_PAYLOAD_BYTES) + 1
        local data = string.sub(payload, first, first + Protocol.CHUNK_PAYLOAD_BYTES - 1)
        parts[index] = Protocol.EncodePairs({
            id = snapshotId,
            index = index,
            total = count,
            checksum = checksum,
            data = data,
        })
    end
    return parts, checksum
end

function Protocol:ExpireChunks()
    local current = now()
    for id, assembly in pairs(self.chunks) do
        if current - assembly.createdAt > self.CHUNK_TTL_SECONDS then
            self.chunks[id] = nil
            Addon:AddAlert("RTS snapshot expired; requesting a resync.", "warning")
            self:RequestResync()
        end
    end
end

function Protocol:AcceptChunk(payload)
    local values = self.DecodePairs(payload)
    local id = values.id
    local index = tonumber(values.index)
    local total = tonumber(values.total)
    if not id or not index or not total or index < 1 or index > total or total > 128 then
        return nil, "invalid_chunk"
    end
    local assembly = self.chunks[id]
    if not assembly then
        assembly = { total = total, checksum = values.checksum, parts = {}, received = 0, createdAt = now() }
        self.chunks[id] = assembly
    end
    if assembly.total ~= total or assembly.checksum ~= values.checksum then
        self.chunks[id] = nil
        return nil, "chunk_metadata_mismatch"
    end
    if not assembly.parts[index] then
        assembly.parts[index] = values.data or ""
        assembly.received = assembly.received + 1
    end
    if assembly.received ~= total then return nil end
    local joined = table.concat(assembly.parts)
    self.chunks[id] = nil
    if self.Checksum(joined) ~= assembly.checksum then return nil, "checksum_mismatch" end
    return joined
end

local function numericOr(value, fallback)
    local number = tonumber(value)
    if number == nil then return fallback end
    return number
end

local function decodeList(value, fields)
    local rows = {}
    for record in string.gmatch(tostring(value or ""), "[^,]+") do
        local parts = {}
        for part in string.gmatch(record .. "~", "(.-)~") do table.insert(parts, Protocol.Unescape(part)) end
        local row = {}
        for index, field in ipairs(fields) do row[field] = parts[index] end
        if row.id and row.id ~= "" then
            row.health = tonumber(row.health) or row.health
            row.maxHealth = tonumber(row.maxHealth) or row.maxHealth
            row.group = tonumber(row.group) or row.group
            row.x = tonumber(row.x) or row.x
            row.y = tonumber(row.y) or row.y
            table.insert(rows, row)
        end
    end
    return rows
end

function Protocol:ApplyPayload(messageType, payload)
    local values = self.DecodePairs(payload)
    if messageType == "WELCOME" then
        Addon:ApplyState({
            connection = "connected",
            arena = values.arena or "",
            team = values.team or "",
            commander = values.commander or "human",
            objective = values.objective or "Destroy the enemy town hall",
        })
        Addon:Emit("MATCH_START", values)
    elseif messageType == "SNAPSHOT" or messageType == "DELTA" then
        local delta = {
            stateVersion = numericOr(values.state_version, Addon.state.stateVersion),
            gold = numericOr(values.gold, Addon.state.gold),
            wood = numericOr(values.wood, Addon.state.wood),
            stone = numericOr(values.stone, Addon.state.stone),
            foodUsed = numericOr(values.food_used, Addon.state.foodUsed),
            foodCap = numericOr(values.food_cap, Addon.state.foodCap),
            timer = numericOr(values.timer, Addon.state.timer),
            objective = values.objective or Addon.state.objective,
        }
        if values.units then
            delta.units = decodeList(values.units, { "id", "kind", "health", "maxHealth", "group", "x", "y", "team" })
        end
        if values.buildings then
            delta.buildings = decodeList(values.buildings, { "id", "kind", "health", "maxHealth", "group", "x", "y", "team" })
        end
        if values.queues then
            delta.queues = decodeList(values.queues, { "id", "kind", "label", "remaining" })
        end
        Addon:ApplyState(delta)
    elseif messageType == "COMMAND_ACK" then
        if values.status == "rejected" then
            Addon:AddAlert(values.reason or "Command rejected", "error")
        else
            Addon:AddAlert(values.message or "Command accepted", "success")
        end
        Addon:Emit("COMMAND_ACK", values)
    elseif messageType == "ALERT" then
        Addon:AddAlert(values.text or payload, values.severity or "info")
    elseif messageType == "MATCH_END" then
        Addon.state.result = values.result or "completed"
        Addon.state.objective = values.reason or Addon.state.result
        Addon:Emit("MATCH_END", values)
        Addon:Emit("STATE_CHANGED", Addon.state)
    elseif messageType == "UPGRADE_REQUIRED" then
        Addon:SetConnection("incompatible", values.required or "unknown")
        Addon:AddAlert("AIRTSHud update required. Chat commands remain available.", "error")
    end
end

function Protocol:Deliver(envelope)
    local terminal = envelope.type == "MATCH_END"
    if envelope.type == "SNAPSHOT_PART" then
        local snapshot, err = self:AcceptChunk(envelope.payload)
        if err then
            Addon:AddAlert("RTS snapshot failed: " .. err, "error")
            self:RequestResync()
        elseif snapshot then
            self:ApplyPayload("SNAPSHOT", snapshot)
        end
    else
        self:ApplyPayload(envelope.type, envelope.payload)
    end
    Addon.state.sequence = envelope.sequence
    self:Send("ACK", self.EncodePairs({ sequence = envelope.sequence }))
    if terminal then Addon:ResetMatch("No active match") end
end

function Protocol:Receive(message)
    self:ExpireChunks()
    local envelope, err = self.DecodeEnvelope(message)
    if not envelope then
        if err == "protocol_mismatch" then
            Addon:SetConnection("incompatible", "protocol")
            Addon:AddAlert("RTS protocol mismatch; update AIRTSHud.", "error")
        end
        return false, err
    end

    if Addon.state.matchId ~= "" then
        if envelope.matchId ~= Addon.state.matchId then return false, "wrong_match" end
        if envelope.epoch < Addon.state.epoch then return false, "stale_epoch" end
        if envelope.epoch > Addon.state.epoch then
            Addon:ResetMatch("Recovering newer match epoch")
        end
    end
    Addon.state.matchId = envelope.matchId
    Addon.state.epoch = envelope.epoch

    local expected = Addon.state.sequence + 1
    if envelope.sequence < expected then
        self:Send("ACK", self.EncodePairs({ sequence = Addon.state.sequence }))
        return true, "duplicate"
    end
    if envelope.sequence > expected then
        if envelope.sequence - expected > self.MAX_REORDER_BUFFER then
            self:RequestResync()
            return false, "sequence_gap"
        end
        self.pending[envelope.sequence] = envelope
        self:RequestResync()
        return true, "buffered"
    end

    self:Deliver(envelope)
    while self.pending[Addon.state.sequence + 1] do
        local nextEnvelope = self.pending[Addon.state.sequence + 1]
        self.pending[Addon.state.sequence + 1] = nil
        self:Deliver(nextEnvelope)
    end
    return true
end

function Protocol:Send(messageType, payload)
    self.clientSequence = self.clientSequence + 1
    local encoded = self.EncodeEnvelope(
        Addon.state.matchId,
        Addon.state.epoch,
        self.clientSequence,
        messageType,
        payload or ""
    )
    if #encoded > self.MAX_MESSAGE_BYTES then return false, "message_too_large" end
    if SendAddonMessage then
        local player = UnitName and UnitName("player") or nil
        SendAddonMessage(Addon.PREFIX, encoded, "WHISPER", player)
        return true
    end
    return false, "transport_unavailable"
end

function Protocol:RequestResync()
    return self:Send("RESYNC", self.EncodePairs({
        sequence = Addon.state.sequence,
        state_version = Addon.state.stateVersion,
    }))
end

function Protocol:Hello()
    Addon:SetConnection("connecting")
    return self:Send("HELLO", self.EncodePairs({
        addon_version = Addon.VERSION,
        protocol = Addon.PROTOCOL_VERSION,
        capabilities = "snapshot,delta,commands,reconnect",
    }))
end

local transport = CreateFrame and CreateFrame("Frame") or nil
if transport then
    transport:RegisterEvent("PLAYER_LOGIN")
    transport:RegisterEvent("PLAYER_ENTERING_WORLD")
    transport:RegisterEvent("CHAT_MSG_ADDON")
    transport:SetScript("OnEvent", function(_, event, ...)
        if event == "PLAYER_LOGIN" then
            if RegisterAddonMessagePrefix then RegisterAddonMessagePrefix(Addon.PREFIX) end
            Protocol:Hello()
        elseif event == "PLAYER_ENTERING_WORLD" then
            if Addon.state.matchId ~= "" then Protocol:RequestResync() end
        elseif event == "CHAT_MSG_ADDON" then
            local prefix, message = ...
            if prefix == Addon.PREFIX then Protocol:Receive(message) end
        end
    end)
end
