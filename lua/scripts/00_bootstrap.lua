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
    -- Already-misdecoded Windows-1252 punctuation, before normal UTF-8 folding.
    { "\195\162\226\130\172\226\132\162", "'" },
    { "\195\162\226\130\172\203\156", "'" },
    { "\195\162\226\130\172\197\147", '"' },
    { "\195\162\226\130\172\194\157", '"' },
    { "\195\162\226\130\172\226\128\156", "-" },
    { "\195\162\226\130\172\226\128\157", "-" },
    { "\195\162\226\130\172\194\166", "..." },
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
    if t == "number" then
        if v ~= v or v == math.huge or v == -math.huge then error('nonfinite JSON number') end
        -- Lua 5.2 tostring uses too few digits for a double round trip. Native
        -- coordinates and exact contract terms must survive JSON unchanged.
        return string.format('%.17g', v)
    end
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

local function write_private_temp(contents)
    local path = os.tmpname()
    local file = io.open(path, "w")
    if not file then return nil end
    file:write(contents)
    file:close()
    local chmod_ok = os.execute(string.format("chmod 600 %q", path))
    if chmod_ok ~= true and chmod_ok ~= 0 then
        os.remove(path)
        return nil
    end
    return path
end

-- ALE exposes HttpRequest through a bounded worker queue. Use this for every
-- world-tick/runtime path so sidecar latency never stalls AzerothCore. The
-- legacy synchronous helper below remains only for low-frequency compatibility
-- paths that are not registered conversation/group callbacks.
AI_MMO.HTTP_MAX_INFLIGHT = 8
AI_MMO.HTTP_TIMEOUT_MS = 6500
AI_MMO.HTTP_INFLIGHT = 0
AI_MMO.HTTP_REQUEST_SEQUENCE = AI_MMO.HTTP_REQUEST_SEQUENCE or 0
local inflightRequests = {}

local function finish_async_request(request, status, response, headers)
    if request.done then return end
    request.done = true
    inflightRequests[request.id] = nil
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
    local encodedBody
    if method ~= 'GET' and method ~= 'HEAD' and method ~= 'DELETE' then
        local valid, value = pcall(encode, body or {})
        if not valid then
            callback(0, nil, { error = 'invalid_json_body' })
            return false, 'invalid_json_body'
        end
        encodedBody = value
    end
    -- Reserve two slots for directed replies. Background work cannot occupy
    -- the entire transport during a busy population/program refresh.
    local directed = path == '/playerbot/chat' and body and body.player_guid and not body.proactive
    -- Compiling a behavior program waits for a structured model response.
    -- Keep reads/strategy acknowledgements short, without cutting off valid
    -- planner responses at the ordinary 6.5-second lookup deadline.
    local planning = method == 'POST' and path == '/soul/program'
    local authorityDecide = method == 'POST' and path == '/soul/authority/decide'
    local timeoutMs = authorityDecide and 45000 or (directed or planning) and 15000 or 8500
    -- Actor heartbeats are prerequisites for safe work. Background planners
    -- must not starve them, even while a large population is recovering.
    -- Keep the existing two directed-chat slots and total concurrency cap.
    local nativeEnabled = os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED') == '1'
    local heartbeat = method == 'POST' and
        (path == '/living-world/native/boot' or path == '/living-world/native/session')
    -- Every authenticated native control-plane request may advance the same
    -- serial evidence chain. Cohort discovery, fresh demand, meeting planning
    -- and delivery must not be starved behind population/model background work.
    -- The shared cap still preserves two additional slots for directed chat.
    -- Quest candidate reads and one-shot claims are also native control-plane
    -- work. Giving them the cooperation reserve prevents ordinary observation
    -- traffic from starving an already-approved soul activity at realm scale.
    local cooperation = path:match('^/living%-world/native/')
        or path:match('^/soul/life/quest%-executions/')
        or path:match('^/soul/life/')
        or path:match('^/soul/authority/')
        or path == '/playerbot/coordination-event'
        -- Stimuli and terminal outcomes must reach the durable inbox even
        -- while background models are busy. Keep the same total/chat caps.
        or method == 'POST' and path == '/soul/life/events'
        or method == 'GET' and path:match('^/living%-world/souls/%d+/item%-demand/%d+$')
    -- A serial agreement continuation needs capacity alongside its heartbeat.
    -- Ordinary population work leaves both slots free; human replies retain
    -- their two additional slots and the total request cap stays unchanged.
    local now = os.time()
    local expired = {}
    for id, req in pairs(inflightRequests) do
        if req.done then
            inflightRequests[id] = nil
        elseif now - req.started_at >= req.timeout_sec then
            expired[#expired + 1] = req
        end
    end
    for _, req in ipairs(expired) do
        finish_async_request(req, 0, nil, { error = "timeout" })
    end
    local stage2 = os.getenv('AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED') == '1'
    local maxInflight = AI_MMO.HTTP_MAX_INFLIGHT
    local reserve = nativeEnabled and not heartbeat and not cooperation and (stage2 and 6 or 4) or 2
    local limit = directed and maxInflight or (maxInflight - reserve)
    if AI_MMO.HTTP_INFLIGHT >= limit then
        callback(0, nil, { error = "local_backpressure" })
        return false, "local_backpressure"
    end

    AI_MMO.HTTP_REQUEST_SEQUENCE = AI_MMO.HTTP_REQUEST_SEQUENCE + 1
    AI_MMO.HTTP_INFLIGHT = AI_MMO.HTTP_INFLIGHT + 1
    local request = {
        id = AI_MMO.HTTP_REQUEST_SEQUENCE,
        done = false,
        callback = callback,
        started_at = now,
        timeout_sec = math.ceil(timeoutMs / 1000) + 2,
    }
    inflightRequests[request.id] = request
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
        ok, err = pcall(HttpRequest, method, url, encodedBody,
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
        end, timeoutMs, 1)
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

function AI_MMO.json_get_number(json, key)
    if type(json) ~= "string" then return nil end
    local pat = '"' .. key .. '"%s*:%s*(-?%d+%.?%d*)'
    local v = json:match(pat)
    return v and tonumber(v) or nil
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
    local bodyFile = write_private_temp(json)
    local headerFile = write_private_temp(
        "content-type: application/json\nAuthorization: Bearer " .. AI_MMO.SIDECAR_TOKEN .. "\n")
    if not bodyFile or not headerFile then
        if bodyFile then os.remove(bodyFile) end
        if headerFile then os.remove(headerFile) end
        return nil
    end

    local cmd = string.format(
        'curl -sS --max-time 8 -X POST --header @%q --data-binary @%q %q',
        headerFile, bodyFile, url
    )

    local handle = io.popen(cmd)
    if not handle then
        os.remove(bodyFile)
        os.remove(headerFile)
        return nil
    end
    local resp = handle:read("*a")
    handle:close()
    os.remove(bodyFile)
    os.remove(headerFile)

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

    local headerFile = write_private_temp(
        "Authorization: Bearer " .. AI_MMO.SIDECAR_TOKEN .. "\n")
    if not headerFile then return nil end
    local cmd = string.format(
        'curl -sS --max-time 8 --header @%q %q',
        headerFile, AI_MMO.SIDECAR_URL .. path)
    local handle = io.popen(cmd)
    if not handle then
        os.remove(headerFile)
        return nil
    end
    local resp = handle:read("*a")
    handle:close()
    os.remove(headerFile)
    return resp
end

-- Shared, mapping-based bot identity. Account-id heuristics become incorrect
-- as soon as a server has more/fewer accounts than the original developer DB.
-- Positive mappings are permanent for the process; misses expire quickly so
-- materialization or a late-starting sidecar is discovered without a reload.
local PLAYERBOT_MAPPING_CACHE = {}
if os.getenv("AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED") == "1" then
    for g, s in pairs({[100000]=3,[100001]=4,[100002]=13,[100003]=14,[100004]=15,[100005]=16,[100006]=18,[100007]=19,[100008]=20,[100009]=21,[100010]=22,[100011]=23,[100012]=24,[100013]=27,[100014]=28,[100015]=29,[100016]=30,[100017]=31,[100018]=32,[100019]=34,[100020]=35,[100021]=36,[100022]=38,[100023]=39,[100024]=40,[100025]=41,[100026]=42,[100027]=43,[100028]=46,[100029]=49,[100030]=51,[100031]=52,[100032]=54,[100033]=55,[100034]=56,[100035]=57,[100036]=58,[100037]=60,[100038]=64,[100039]=65,[100040]=67,[100041]=68,[100042]=70,[100043]=71,[100044]=72,[100045]=73,[100046]=74,[100047]=75,[100048]=76,[100049]=77,[100050]=78}) do
        PLAYERBOT_MAPPING_CACHE[g] = { soul_id = s, checked_at = 0 }
    end
    for g = 100053, 103002 do
        PLAYERBOT_MAPPING_CACHE[g] = { soul_id = g - 99974, checked_at = 0 }
    end
end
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
        local succeeded = status >= 200 and status < 300
        if succeeded and response then
            soulId = tonumber(response:match('"soul_id"%s*:%s*(%d+)'))
        end
        -- Transport failures are unknown, not authoritative mapping misses.
        -- Caching them would suppress the native reporter's bounded retries.
        if succeeded then
            PLAYERBOT_MAPPING_CACHE[guid] = {
                soul_id = soulId,
                checked_at = os.time(),
            }
        end
        local waiters = PLAYERBOT_LOOKUP_WAITERS[guid] or {}
        PLAYERBOT_LOOKUP_WAITERS[guid] = nil
        local errorName=nil
        if not succeeded then errorName="lookup_failed" end
        for _, waiter in ipairs(waiters) do
            local ok, err = pcall(waiter, soulId,errorName)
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
    if not resp then return nil end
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
