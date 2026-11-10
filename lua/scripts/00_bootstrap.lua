--[[
  Loaded first by Eluna. Sets up project-wide config and sidecar HTTP helpers.

  ALE's HttpRequest worker queue is the required path for RTS and other tick
  handlers. A legacy synchronous helper remains only for low-frequency soul
  compatibility calls; it must never be used by an RTS hook or timer.
--]]

AI_MMO = AI_MMO or {}

AI_MMO.SIDECAR_URL = os.getenv("AI_MMO_SIDECAR_URL") or "http://host.docker.internal:8787"
AI_MMO.SIDECAR_TOKEN = os.getenv("AI_MMO_SIDECAR_TOKEN") or ""
AI_MMO.RTS_V2_ENABLED = (os.getenv("AI_MMO_RTS_V2_ENABLED") or "0") == "1"
AI_MMO.ECONOMY_ENABLED = (os.getenv("AI_MMO_ECONOMY_ENABLED") or "0") == "1"
AI_MMO.LEGACY_RTS_ENABLED = (os.getenv("AI_MMO_LEGACY_RTS_ENABLED") or "0") == "1"
AI_MMO.RTS_RUNTIME_TOKEN = os.getenv("AI_MMO_RTS_RUNTIME_TOKEN") or ""
AI_MMO.RTS_SERVER_ID = os.getenv("AI_MMO_RTS_SERVER_ID") or "realm-01"
-- Compose sets this to the private ai-mmo-sidecar service. The fallback keeps
-- the old host-run development loop working on Docker Desktop.

-- Native Playerbots owns movement, positioning, combat, and ambient chatter.
-- Keep the old simulation helpers opt-in so they cannot fight the real bot
-- engine after consolidation. Persona dings and proactive social contact are
-- still useful and operate only on characters mapped in soul_playerbot.
AI_MMO.ENABLE_PLAYERBOT_DINGS = (os.getenv("AI_MMO_PLAYERBOT_DINGS") or "0") == "1"
AI_MMO.ENABLE_PLAYERBOT_AMBIENT_LFG = (os.getenv("AI_MMO_PLAYERBOT_PUBLIC_CHAT") or "0") == "1"
AI_MMO.ENABLE_PLAYERBOT_OVERNIGHT_CHAT = (os.getenv("AI_MMO_PLAYERBOT_OVERNIGHT_CHAT") or "0") == "1"
AI_MMO.ENABLE_PLAYERBOT_SOCIAL = true
AI_MMO.ENABLE_LEGACY_PLAYERBOT_ZONE_ASSIST = false
AI_MMO.ENABLE_LEGACY_INTERRUPTS = false

-- The 3.3.5a client chat renderer does not consistently decode UTF-8. Keep
-- Unicode in model responses and persistence, but normalize it at the final
-- game-client boundary so curly punctuation cannot render as mojibake.
local CLIENT_TEXT_REPLACEMENTS = {
    { "\226\128\152", "'" }, { "\226\128\153", "'" },
    { "\226\128\156", '"' }, { "\226\128\157", '"' },
    { "\226\128\147", "-" }, { "\226\128\148", "-" },
    { "\226\128\166", "..." }, { "\194\160", " " },
    { "\226\128\162", "*" }, { "\239\191\189", "?" },
}

function AI_MMO.client_text(value)
    local text = tostring(value or "")
    for _, replacement in ipairs(CLIENT_TEXT_REPLACEMENTS) do
        text = text:gsub(replacement[1], replacement[2])
    end
    -- Collapse unsupported UTF-8 sequences to one marker, then catch stray
    -- high bytes. Chat is single-line, so control whitespace becomes spaces.
    text = text:gsub("[\194-\244][\128-\191]*", "?")
    text = text:gsub("[\128-\255]", "?")
    text = text:gsub("[\r\n\t]", " ")
    return text
end

-- Tiny JSON encoder. Eluna's bundled Lua does not ship cjson; we write only
-- what we need. Strings are escaped for the cases we hit (quote, backslash, control).
local function encode_string(s)
    s = s:gsub("\\", "\\\\")
    s = s:gsub('"', '\\"')
    s = s:gsub("\n", "\\n")
    s = s:gsub("\r", "\\r")
    s = s:gsub("\t", "\\t")
    return '"' .. s .. '"'
end

local function encode(v)
    local t = type(v)
    if t == "nil" then return "null" end
    if t == "boolean" then return v and "true" or "false" end
    if t == "number" then return tostring(v) end
    if t == "string" then return encode_string(v) end
    if t == "table" then
        -- detect array vs object
        local n, max = 0, 0
        for k, _ in pairs(v) do
            n = n + 1
            if type(k) == "number" and k > max then max = k end
        end
        local is_array = (n == max)
        local parts = {}
        if is_array then
            for i = 1, max do parts[#parts + 1] = encode(v[i]) end
            return "[" .. table.concat(parts, ",") .. "]"
        else
            for k, val in pairs(v) do
                parts[#parts + 1] = encode_string(tostring(k)) .. ":" .. encode(val)
            end
            return "{" .. table.concat(parts, ",") .. "}"
        end
    end
    return "null"
end

AI_MMO.json_encode = encode

-- ALE exposes HttpRequest through a bounded worker queue. Use this for every
-- world-tick/runtime path so sidecar latency never stalls AzerothCore. The
-- legacy synchronous helper below remains only for low-frequency compatibility
-- paths that are not registered conversation/group callbacks.
AI_MMO.HTTP_MAX_INFLIGHT = 8
AI_MMO.HTTP_TIMEOUT_MS = 6500
AI_MMO.HTTP_INFLIGHT = AI_MMO.HTTP_INFLIGHT or 0
AI_MMO.HTTP_REQUEST_SEQUENCE = AI_MMO.HTTP_REQUEST_SEQUENCE or 0

local function finish_async_request(request, status, response, headers)
    if request.done then return end
    request.done = true
    AI_MMO.HTTP_INFLIGHT = math.max(0, AI_MMO.HTTP_INFLIGHT - 1)
    local ok, err = pcall(request.callback, status, response, headers or {})
    if not ok then
        print(string.format("[ai-mmo] async sidecar callback failed request=%d: %s",
            request.id, tostring(err)))
    end
end

function AI_MMO.sidecar_request_async(method, path, body, headers, callback)
    callback = callback or function() end
    if type(HttpRequest) ~= "function" then
        callback(0, nil, { error = "http_request_unavailable" })
        return false, "http_request_unavailable"
    end
    if AI_MMO.HTTP_INFLIGHT >= AI_MMO.HTTP_MAX_INFLIGHT then
        callback(0, nil, { error = "local_backpressure" })
        return false, "local_backpressure"
    end

    AI_MMO.HTTP_REQUEST_SEQUENCE = AI_MMO.HTTP_REQUEST_SEQUENCE + 1
    AI_MMO.HTTP_INFLIGHT = AI_MMO.HTTP_INFLIGHT + 1
    local request = {
        id = AI_MMO.HTTP_REQUEST_SEQUENCE,
        done = false,
        callback = callback,
    }
    local url = AI_MMO.SIDECAR_URL .. path
    local requestHeaders = {}
    for key, value in pairs(headers or {}) do requestHeaders[key] = value end
    if not requestHeaders.Authorization and not requestHeaders.authorization then
        if AI_MMO.SIDECAR_TOKEN == "" then
            finish_async_request(request, 0, nil, { error = "internal_token_unavailable" })
            return false, "internal_token_unavailable"
        end
        requestHeaders.Authorization = "Bearer " .. AI_MMO.SIDECAR_TOKEN
    end
    local responseCallback = function(status, response, responseHeaders)
        finish_async_request(request, tonumber(status) or 0, response, responseHeaders)
    end

    local ok, err
    if method == "GET" or method == "HEAD" or method == "DELETE" then
        ok, err = pcall(HttpRequest, method, url, requestHeaders, responseCallback)
    else
        ok, err = pcall(HttpRequest, method, url, encode(body or {}),
            "application/json", requestHeaders, responseCallback)
    end
    if not ok then
        finish_async_request(request, 0, nil, { error = tostring(err) })
        return false, tostring(err)
    end

    if type(CreateLuaEvent) == "function" then
        CreateLuaEvent(function()
            if not request.done then
                finish_async_request(request, 0, nil, { error = "timeout" })
            end
        end, AI_MMO.HTTP_TIMEOUT_MS, 1)
    end
    return true, request.id
end

function AI_MMO.sidecar_get_async(path, headers, callback)
    return AI_MMO.sidecar_request_async("GET", path, nil, headers, callback)
end

function AI_MMO.sidecar_post_async(path, body, headers, callback)
    return AI_MMO.sidecar_request_async("POST", path, body, headers, callback)
end

-- Quick-and-dirty JSON value-by-key extractor for the small responses we get
-- back from the sidecar. Not a full parser — only handles single-level string
-- and number values. Sufficient for {"say": "...", "model": "..."} shapes.
function AI_MMO.json_get_string(json, key)
    local pat = '"' .. key .. '"%s*:%s*"(.-)"'
    local v = json:match(pat)
    if v then
        v = v:gsub('\\"', '"')
        v = v:gsub("\\n", "\n")
        v = v:gsub("\\\\", "\\")
    end
    return v
end

-- Small recursive-descent JSON decoder for the unified adapter, whose actions
-- arrive as arrays of nested objects. Returns value, or nil plus an error.
-- JSON null decodes to nil. \u escapes outside ASCII become "?", because
-- client_text() would replace them anyway.
local function decode_error(pos, what)
    error({ json_error = string.format("%s at %d", what, pos) }, 0)
end

local decode_value

local function skip_ws(s, pos)
    return s:find("[^ \t\r\n]", pos) or (#s + 1)
end

local ESCAPES = { ['"'] = '"', ["\\"] = "\\", ["/"] = "/", b = "\b", f = "\f", n = "\n", r = "\r", t = "\t" }

local function decode_string(s, pos)
    local parts = {}
    local i = pos + 1
    while true do
        local j = s:find('["\\]', i)
        if not j then decode_error(pos, "unterminated string") end
        parts[#parts + 1] = s:sub(i, j - 1)
        if s:sub(j, j) == '"' then return table.concat(parts), j + 1 end
        local esc = s:sub(j + 1, j + 1)
        if esc == "u" then
            local hex = s:sub(j + 2, j + 5)
            if not hex:match("^%x%x%x%x$") then decode_error(j, "bad unicode escape") end
            local code = tonumber(hex, 16)
            parts[#parts + 1] = code < 128 and string.char(code) or "?"
            i = j + 6
        elseif ESCAPES[esc] then
            parts[#parts + 1] = ESCAPES[esc]
            i = j + 2
        else
            decode_error(j, "bad escape")
        end
    end
end

local function decode_array(s, pos)
    local out, n = {}, 0
    pos = skip_ws(s, pos + 1)
    if s:sub(pos, pos) == "]" then return out, pos + 1 end
    while true do
        local value
        value, pos = decode_value(s, pos)
        n = n + 1
        out[n] = value
        pos = skip_ws(s, pos)
        local c = s:sub(pos, pos)
        if c == "]" then return out, pos + 1 end
        if c ~= "," then decode_error(pos, "expected , or ]") end
        pos = skip_ws(s, pos + 1)
    end
end

local function decode_object(s, pos)
    local out = {}
    pos = skip_ws(s, pos + 1)
    if s:sub(pos, pos) == "}" then return out, pos + 1 end
    while true do
        if s:sub(pos, pos) ~= '"' then decode_error(pos, "expected key") end
        local key
        key, pos = decode_string(s, pos)
        pos = skip_ws(s, pos)
        if s:sub(pos, pos) ~= ":" then decode_error(pos, "expected :") end
        local value
        value, pos = decode_value(s, skip_ws(s, pos + 1))
        out[key] = value
        pos = skip_ws(s, pos)
        local c = s:sub(pos, pos)
        if c == "}" then return out, pos + 1 end
        if c ~= "," then decode_error(pos, "expected , or }") end
        pos = skip_ws(s, pos + 1)
    end
end

decode_value = function(s, pos)
    pos = skip_ws(s, pos)
    local c = s:sub(pos, pos)
    if c == "{" then return decode_object(s, pos) end
    if c == "[" then return decode_array(s, pos) end
    if c == '"' then return decode_string(s, pos) end
    if s:sub(pos, pos + 3) == "true" then return true, pos + 4 end
    if s:sub(pos, pos + 4) == "false" then return false, pos + 5 end
    if s:sub(pos, pos + 3) == "null" then return nil, pos + 4 end
    local num = s:match("^-?%d+%.?%d*[eE]?[-+]?%d*", pos)
    if num and num ~= "" and num ~= "-" then return tonumber(num), pos + #num end
    decode_error(pos, "unexpected character")
end

function AI_MMO.json_decode(text)
    if type(text) ~= "string" or text == "" then return nil, "empty" end
    local ok, value, pos = pcall(decode_value, text, 1)
    if not ok then
        return nil, type(value) == "table" and value.json_error or tostring(value)
    end
    if skip_ws(text, pos) <= #text then return nil, "trailing data at " .. pos end
    return value
end

-- Unified soul adapter (docs/UNIFIED_SOUL_ADAPTER.md). Each legacy script
-- returns early once the adapter owns its feature, so a feature is never run
-- twice. AI_MMO_ADAPTER_V1=1 turns the adapter on; the owned set grows phase by
-- phase until the legacy scripts are deleted.
AI_MMO.ADAPTER_V1 = (os.getenv("AI_MMO_ADAPTER_V1") or "0") == "1"
AI_MMO.ADAPTER_FEATURES = {
    presence = true, world_events = true, observe = true,
    npc_chat = true, trade = true, chatter = true, decide = true, jobs = true,
    bot_chat = true, group = true, social = true, public_chat = true, population = true, program = true,
    economy = true,
}

function AI_MMO.adapter_owns(feature)
    return AI_MMO.ADAPTER_V1 and AI_MMO.ADAPTER_FEATURES[feature] == true
end

-- Synchronous POST via curl. Returns the response body as a string, or nil.
-- BLOCKS THE TICK. It remains for low-frequency compatibility only; registered
-- conversation/group callbacks and both RTS implementations must not call it.
function AI_MMO.sidecar_post(path, body)
    if AI_MMO.SIDECAR_TOKEN == "" or
       not AI_MMO.SIDECAR_TOKEN:match("^[A-Za-z0-9._~%-]+$") then
        return nil
    end
    local url = AI_MMO.SIDECAR_URL .. path
    local json = AI_MMO.json_encode(body)

    -- Write body to a temp file to avoid shell-escaping the JSON.
    local tmp = os.tmpname()
    local f = io.open(tmp, "w")
    if not f then return nil end
    f:write(json)
    f:close()

    local cmd = string.format(
        'curl -sS --max-time 8 -X POST -H "content-type: application/json" -H "Authorization: Bearer %s" --data-binary @%q %q',
        AI_MMO.SIDECAR_TOKEN, tmp, url
    )

    local handle = io.popen(cmd)
    if not handle then
        os.remove(tmp)
        return nil
    end
    local resp = handle:read("*a")
    handle:close()
    os.remove(tmp)

    return resp
end

-- Synchronous authenticated GET for legacy economy compatibility. New event
-- handlers should use sidecar_get_async instead so network latency never
-- blocks the world thread.
function AI_MMO.sidecar_get(path)
    if AI_MMO.SIDECAR_TOKEN == "" or
       not AI_MMO.SIDECAR_TOKEN:match("^[A-Za-z0-9._~%-]+$") then
        return nil
    end

    local cmd = string.format(
        'curl -sS --max-time 8 -H "Authorization: Bearer %s" %q',
        AI_MMO.SIDECAR_TOKEN, AI_MMO.SIDECAR_URL .. path
    )
    local handle = io.popen(cmd)
    if not handle then return nil end
    local resp = handle:read("*a")
    handle:close()
    return resp
end

-- Shared, mapping-based bot identity. Account-id heuristics become incorrect
-- as soon as a server has more/fewer accounts than the original developer DB.
-- Positive mappings are permanent for the process; misses expire quickly so
-- materialization or a late-starting sidecar is discovered without a reload.
local PLAYERBOT_MAPPING_CACHE = {}
local PLAYERBOT_MISS_TTL_SEC = 30
local PLAYERBOT_LOOKUP_WAITERS = {}

local function playerbot_guid(playerOrGuid)
    local guid = nil
    if type(playerOrGuid) == "number" then
        guid = playerOrGuid
    elseif playerOrGuid and playerOrGuid.GetGUIDLow then
        local ok, value = pcall(function() return playerOrGuid:GetGUIDLow() end)
        if ok then guid = value end
    end
    return guid
end

function AI_MMO.cached_playerbot_soul(playerOrGuid)
    local guid = playerbot_guid(playerOrGuid)
    if not guid then return nil end
    local cached = PLAYERBOT_MAPPING_CACHE[guid]
    return cached and cached.soul_id or nil
end

-- The unified adapter only sends bot.group for bots the sidecar verified as
-- soul-mapped; record that so the group library accepts them.
function AI_MMO.mark_playerbot_verified(playerOrGuid)
    local guid = playerbot_guid(playerOrGuid)
    if guid and not PLAYERBOT_MAPPING_CACHE[guid] then
        PLAYERBOT_MAPPING_CACHE[guid] = { soul_id = true }
    end
end

-- Nonblocking mapping lookup for registered chat/group handlers. Concurrent
-- requests for the same character are coalesced so a burst of chat cannot
-- exhaust ALE's bounded HTTP worker queue.
function AI_MMO.find_playerbot_soul_async(playerOrGuid, callback)
    callback = callback or function() end
    local guid = playerbot_guid(playerOrGuid)
    if not guid then
        callback(nil, "invalid_guid")
        return false, "invalid_guid"
    end

    local cached = PLAYERBOT_MAPPING_CACHE[guid]
    if cached and cached.soul_id then
        callback(cached.soul_id, nil)
        return true, "cached"
    end
    if cached and cached.checked_at and
       (os.time() - cached.checked_at) < PLAYERBOT_MISS_TTL_SEC then
        callback(nil, nil)
        return true, "cached_miss"
    end

    if PLAYERBOT_LOOKUP_WAITERS[guid] then
        PLAYERBOT_LOOKUP_WAITERS[guid][#PLAYERBOT_LOOKUP_WAITERS[guid] + 1] = callback
        return true, "coalesced"
    end
    PLAYERBOT_LOOKUP_WAITERS[guid] = { callback }

    return AI_MMO.sidecar_post_async("/playerbot/lookup", {
        character_guid = guid,
    }, nil, function(status, response)
        local soulId = nil
        if status >= 200 and status < 300 and response then
            soulId = tonumber(response:match('"soul_id"%s*:%s*(%d+)'))
        end
        PLAYERBOT_MAPPING_CACHE[guid] = {
            soul_id = soulId,
            checked_at = os.time(),
        }
        local waiters = PLAYERBOT_LOOKUP_WAITERS[guid] or {}
        PLAYERBOT_LOOKUP_WAITERS[guid] = nil
        for _, waiter in ipairs(waiters) do
            local ok, err = pcall(waiter, soulId,
                (status >= 200 and status < 300) and nil or "lookup_failed")
            if not ok then
                print(string.format("[ai-mmo] async Playerbot lookup callback failed guid=%d: %s",
                    guid, tostring(err)))
            end
        end
    end)
end

function AI_MMO.find_playerbot_soul(playerOrGuid)
    local guid = playerbot_guid(playerOrGuid)
    if not guid then return nil end

    local cached = PLAYERBOT_MAPPING_CACHE[guid]
    if cached and cached.soul_id then return cached.soul_id end
    if cached and cached.checked_at and
       (os.time() - cached.checked_at) < PLAYERBOT_MISS_TTL_SEC then
        return nil
    end

    local resp = AI_MMO.sidecar_post("/playerbot/lookup", {
        character_guid = guid,
    })
    if not resp then
        PLAYERBOT_MAPPING_CACHE[guid] = { checked_at = os.time() }
        return nil
    end
    local soulId = tonumber(resp:match('"soul_id"%s*:%s*(%d+)'))
    PLAYERBOT_MAPPING_CACHE[guid] = {
        soul_id = soulId,
        checked_at = os.time(),
    }
    return soulId
end

function AI_MMO.is_soul_playerbot(player)
    return AI_MMO.find_playerbot_soul(player) ~= nil
end

function AI_MMO.is_playerbot_session(player)
    if not player or not player.IsBot then return false end
    local ok, value = pcall(function() return player:IsBot() end)
    return ok and value == true
end

print("[ai-mmo] bootstrap loaded; sidecar=" .. AI_MMO.SIDECAR_URL)
