--[[
  Unified soul adapter for AzerothCore 3.3.5 (docs/UNIFIED_SOUL_ADAPTER.md,
  protocol v2 identity in docs/ADAPTER_PROTOCOL_V2.md; observations and leases
  live in 01_soul_adapter_v2.lua).

  Reports engine events to the sidecar and carries out the actions it returns.
  No soul decisions live here: only references, a soul-creature registry the
  sidecar fills in, an outbox, a poll loop, a world snapshot, and the action
  executor. The C++ AiSoulBridge implements the same contract for WoW Forever.
--]]

-- Features this core hands to the sidecar. AI_MMO_ADAPTER_FEATURES (comma
-- separated) narrows the set so a realm whose own scripts still own a feature
-- (party control, say) can move over one feature at a time.
local ALL_FEATURES = {
    "presence", "world_events", "observe", "npc_chat", "trade", "chatter", "decide", "jobs",
    "bot_chat", "group", "social", "public_chat", "population", "program", "economy",
}

local function configured_features()
    local raw = os.getenv("AI_MMO_ADAPTER_FEATURES") or ""
    local owned = {}
    if raw == "" then
        for _, name in ipairs(ALL_FEATURES) do owned[name] = true end
    else
        for name in raw:gmatch("[%w_]+") do owned[name] = true end
    end
    return owned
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

local function json_decode(text)
    if type(text) ~= "string" or text == "" then return nil, "empty" end
    local ok, value, pos = pcall(decode_value, text, 1)
    if not ok then
        return nil, type(value) == "table" and value.json_error or tostring(value)
    end
    if skip_ws(text, pos) <= #text then return nil, "trailing data at " .. pos end
    return value
end

local ADAPTER_VERSION = 1
local PROTOCOL_VERSION = 2
local CORE = "acore"
local FLUSH_MS = 250
local MAX_BATCH = 32
local MAX_OUTBOX = 256
local HELLO_RETRY_MS = 5000
local HELLO_REFRESH_MS = 5 * 60 * 1000
local SOUL_CREATURE_RANGE = 50
-- Keeps a snapshot under the sidecar's 256 KB body limit.
local MAX_SNAPSHOT_BOTS = 800
local SESSION_MS = 5000
local WITNESS_RANGE = 40
local WITNESS_MAX = 20

-- One id per Lua state: a script reload is a new adapter process for fencing.
local function mint_boot_id()
    local f = io.open("/proc/sys/kernel/random/uuid", "r")
    if f then
        local id = f:read("*l")
        f:close()
        if id and #id == 36 and not id:find("[^0-9a-f%-]") then return id end
    end
    math.randomseed(os.time() + math.floor((os.clock() % 1) * 1e6))
    local function hex(n)
        local out = {}
        for i = 1, n do out[i] = string.format("%x", math.random(0, 15)) end
        return table.concat(out)
    end
    return string.format("%s-%s-4%s-%x%s-%s", hex(8), hex(4), hex(3), 8 + math.random(0, 3), hex(3), hex(12))
end

local A = {
    features = configured_features(),
    poll_ms = 500,
    snapshot_ms = 5000,
    configured = false,
    outbox = {},
    sending = false,
    polling = false,
    soul_creatures = {},   -- spawn id -> true (from adapter.config)
    creature_index = {},   -- spawn id -> { guid, map, instance }
    executors = {},
    boot_id = mint_boot_id(),
    generations = {},        -- guid -> login epoch in this boot
    native_generations = {}, -- guid -> bot login epoch (mod-playerbots exposes none)
    cohort = {},             -- guid -> true (adapter.config.cohort_guids)
    deferred = {},           -- work to run after the current action reported
}
AI_MMO.adapter = A
A.json_decode = json_decode

-- Epoch milliseconds. Tests replace it with a controllable clock.
function A.now_ms() return os.time() * 1000 end

-- ---------- references --------------------------------------------------------

local function safe(fn, default)
    local ok, value = pcall(fn)
    if ok and value ~= nil then return value end
    return default
end

local function finite(n)
    n = tonumber(n) or 0
    if n ~= n or n == math.huge or n == -math.huge then return 0 end
    return n
end

local function is_bot(p)
    return safe(function() return p:IsBot() end, false) == true
end
A.is_bot = is_bot
A.safe = safe
A.finite = finite

-- A body already online when the script loaded counts as its first login.
function A.generation_of(guid)
    local g = A.generations[guid]
    if not g then g = 1 A.generations[guid] = g end
    return g
end

function A.native_generation_of(p)
    if not p or not is_bot(p) then return 0 end
    local guid = p:GetGUIDLow()
    local g = A.native_generations[guid]
    if not g then g = 1 A.native_generations[guid] = g end
    return g
end

local function team_of(p)
    local team = tonumber(safe(function() return p:GetTeam() end, 0)) or 0
    return team == 1 and 1 or 0
end

function A.player_ref(p)
    if not p then return nil end
    return {
        guid = p:GetGUIDLow(),
        name = p:GetName(),
        level = safe(function() return p:GetLevel() end, 1),
        race = safe(function() return p:GetRace() end, 0),
        class = safe(function() return p:GetClass() end, 0),
        map = safe(function() return p:GetMapId() end, 0),
        zone = safe(function() return p:GetZoneId() end, 0),
        x = finite(safe(function() return p:GetX() end, 0)),
        y = finite(safe(function() return p:GetY() end, 0)),
        z = finite(safe(function() return p:GetZ() end, 0)),
        o = finite(safe(function() return p:GetO() end, 0)),
        is_bot = is_bot(p),
        generation = A.generation_of(p:GetGUIDLow()),
        team = team_of(p),
    }
end

local function bot_state(p)
    local ref = A.player_ref(p)
    ref.hp_pct = finite(safe(function() return p:GetHealthPct() end, 100))
    ref.mana_pct = finite(safe(function() return p:GetPowerPct(0) end, 100))
    ref.in_combat = safe(function() return p:IsInCombat() end, false) == true
    ref.in_group = safe(function() return p:GetGroup() ~= nil end, false) == true
    ref.in_lfg = safe(function() return p:IsUsingLfg() end, false) == true
    ref.in_instance = safe(function() return p:GetMap():IsDungeon() end, false) == true
    ref.moving = safe(function() return p:IsMoving() end, false) == true
    return ref
end

function A.creature_ref(c)
    if not c then return nil end
    local spawn = safe(function() return c:GetDBTableGUIDLow() end, 0)
    local ref = {
        guid = spawn,
        entry = safe(function() return c:GetEntry() end, 0),
        name = safe(function() return c:GetName() end, ""),
        level = safe(function() return c:GetLevel() end, 0),
        map = safe(function() return c:GetMapId() end, 0),
        x = finite(safe(function() return c:GetX() end, 0)),
        y = finite(safe(function() return c:GetY() end, 0)),
        z = finite(safe(function() return c:GetZ() end, 0)),
    }
    if spawn and spawn > 0 then
        A.creature_index[spawn] = {
            guid = c:GetGUID(),
            map = ref.map,
            instance = safe(function() return c:GetInstanceId() end, 0),
        }
    end
    return ref
end

local function soul_creature_ref(c)
    local ref = A.creature_ref(c)
    ref.subname = safe(function() return c:GetSubName() end, "") or ""
    local hx, hy, hz = nil, nil, nil
    pcall(function() hx, hy, hz = c:GetHomePosition() end)
    if hx then ref.home_x, ref.home_y, ref.home_z = finite(hx), finite(hy), finite(hz) end
    return ref
end

function A.is_soul_creature(c)
    local spawn = safe(function() return c:GetDBTableGUIDLow() end, 0)
    return spawn > 0 and A.soul_creatures[spawn] == true
end

function A.find_player(guid)
    if not guid then return nil end
    local p = safe(function() return GetPlayerByGUID(GetPlayerGUID(guid)) end, nil)
    if p and safe(function() return p:IsInWorld() end, false) then return p end
    return nil
end

function A.find_creature(spawn)
    local entry = A.creature_index[spawn]
    if not entry then return nil end
    local c = safe(function()
        return GetMapById(entry.map, entry.instance):GetWorldObject(entry.guid)
    end, nil)
    if c and safe(function() return c:IsInWorld() end, false) then return c end
    return nil
end

function A.find_unit(target)
    if type(target) ~= "table" then return nil end
    if target.type == "player" then return A.find_player(target.guid) end
    if target.type == "creature" then return A.find_creature(target.guid) end
    return nil
end

-- Who could see `p` right now: bots within 40 yd in the same map, instance and
-- phase, and soul creatures (DB spawn ids from adapter.config), 20 of each, as
-- lua/scripts/soul_observe.lua collects them. nil when the engine cannot tell.
function A.witnesses(p)
    local ok, result = pcall(function()
        local map, instance, phase = p:GetMapId(), p:GetInstanceId(), p:GetPhaseMask()
        local characters, creatures = {}, {}
        local function visible(unit)
            return unit:IsInWorld() and unit:GetMapId() == map and unit:GetInstanceId() == instance
                and bit32.band(unit:GetPhaseMask(), phase) ~= 0 and p:GetDistance(unit) <= WITNESS_RANGE
        end
        for _, unit in ipairs(p:GetPlayersInRange(WITNESS_RANGE) or {}) do
            if #characters >= WITNESS_MAX then break end
            if unit ~= p and is_bot(unit) and visible(unit) then characters[#characters + 1] = unit:GetGUIDLow() end
        end
        for _, unit in ipairs(p:GetCreaturesInRange(WITNESS_RANGE) or {}) do
            if #creatures >= WITNESS_MAX then break end
            local spawn = unit:GetDBTableGUIDLow()
            if spawn and A.soul_creatures[spawn] and visible(unit) then creatures[#creatures + 1] = spawn end
        end
        return { captured_at_ms = A.now_ms(), instance = instance, phase = phase,
            character_guids = characters, creature_guids = creatures }
    end)
    return ok and result or nil
end

-- Witnesses are collected for humans and cohort bodies only; the rest of the
-- bot population's kills would cost a grid search each for nobody's memory.
local function witnessed(p)
    if not p then return nil end
    if is_bot(p) and not A.cohort[p:GetGUIDLow()] then return nil end
    return A.witnesses(p)
end
A.witnessed = witnessed

-- ---------- outbox -------------------------------------------------------------

function A.emit(event)
    if #A.outbox >= MAX_OUTBOX then table.remove(A.outbox, 1) end
    A.outbox[#A.outbox + 1] = event
end

local apply_actions

-- The adapter keeps at most one event batch and one poll in flight, so it uses
-- its own transport instead of the realm's shared request budget, which may
-- reserve most slots for other work and would starve the adapter.
local REQUEST_TIMEOUT_MS = 8000

local function post(path, body, callback)
    local done = false
    local function finish(status, response, err)
        if done then return end
        done = true
        local ok, cbErr = pcall(callback, status, response, err)
        if not ok then print("[ai-mmo] adapter callback failed: " .. tostring(cbErr)) end
    end
    if AI_MMO.SIDECAR_TOKEN == "" then return finish(0, nil, "internal_token_unavailable") end
    local encoded, payload = pcall(AI_MMO.json_encode, body)
    if not encoded then return finish(0, nil, "invalid_json_body") end
    local ok, err = pcall(HttpRequest, "POST", AI_MMO.SIDECAR_URL .. path, payload, "application/json",
        { Authorization = "Bearer " .. AI_MMO.SIDECAR_TOKEN },
        function(status, response) finish(tonumber(status) or 0, response) end)
    if not ok then return finish(0, nil, tostring(err)) end
    CreateLuaEvent(function() finish(0, nil, "timeout") end, REQUEST_TIMEOUT_MS, 1)
end

local function flush()
    if A.sending or #A.outbox == 0 then return end
    local batch = {}
    while #batch < MAX_BATCH and #A.outbox > 0 do
        batch[#batch + 1] = table.remove(A.outbox, 1)
    end
    A.sending = true
    post("/adapter/v1/events", { core = CORE, features = A.feature_list(), events = batch },
        function(status, body, err)
            A.sending = false
            if status < 200 or status >= 300 then
                print(string.format("[ai-mmo] adapter events failed status=%d %s", status, tostring(err or "")))
                return
            end
            local decoded = json_decode(body)
            if decoded then apply_actions(decoded.actions) end
        end)
end

local function poll()
    if A.polling or not A.configured then return end
    A.polling = true
    post("/adapter/v1/poll", { core = CORE, max = 32 }, function(status, body)
        A.polling = false
        if status < 200 or status >= 300 then return end
        local decoded = json_decode(body)
        if decoded then apply_actions(decoded.actions) end
    end)
end

local function hello()
    A.emit({
        kind = "adapter.hello", adapter_version = ADAPTER_VERSION, features = A.feature_list(),
        boot_id = A.boot_id, protocol = PROTOCOL_VERSION,
    })
    flush()
end

function A.feature_list()
    local list = {}
    for name, owned in pairs(A.features) do
        if owned then list[#list + 1] = name end
    end
    table.sort(list)
    return list
end

function A.owns(feature)
    return A.features[feature] == true
end

-- ---------- executor -----------------------------------------------------------

local function report(action, ok, err, data)
    if not action.ack then return end
    if data ~= nil then data = AI_MMO.json_object(data) end
    A.emit({ kind = "action.result", action_id = action.id, ok = ok, error = err, data = data })
end

-- Run `fn` once the current action has reported its result (so a lease's
-- action.result precedes its first lease.update).
function A.defer(fn)
    A.deferred[#A.deferred + 1] = fn
end

local function run_deferred()
    while #A.deferred > 0 do
        local fn = table.remove(A.deferred, 1)
        local ok, err = pcall(fn)
        if not ok then print("[ai-mmo] adapter deferred work failed: " .. tostring(err)) end
    end
end

local function run(action)
    local exec = A.executors[action.kind]
    if not exec then
        report(action, false, "unsupported_action")
        return
    end
    local ok, result, err, data = pcall(exec, action)
    if not ok then
        print(string.format("[ai-mmo] adapter action %s failed: %s", tostring(action.kind), tostring(result)))
        report(action, false, "engine_error")
    elseif result == false then
        report(action, false, err or "target_unavailable", data)
    else
        report(action, true, nil, type(result) == "table" and result or nil)
    end
    run_deferred()
end

A.run_action = run

apply_actions = function(actions)
    if type(actions) ~= "table" then return end
    for _, action in ipairs(actions) do
        if type(action) == "table" and action.kind then
            local delay = tonumber(action.delay_ms) or 0
            if delay > 0 then
                CreateLuaEvent(function() run(action) end, math.floor(delay), 1)
            else
                run(action)
            end
        end
    end
end

local function text_of(action)
    local text = AI_MMO.client_text(action.text or "")
    if text == "" then return nil end
    return text
end

local STAND_STATE = { stand = 0, sit = 1, kneel = 8 }

A.executors["adapter.config"] = function(action)
    A.soul_creatures = {}
    for _, guid in ipairs(action.soul_creature_guids or {}) do A.soul_creatures[guid] = true end
    A.cohort = {}
    for _, guid in ipairs(action.cohort_guids or {}) do A.cohort[guid] = true end
    A.poll_ms = tonumber(action.poll_ms) or A.poll_ms
    A.snapshot_ms = tonumber(action.snapshot_ms) or A.snapshot_ms
    if not A.configured then
        A.configured = true
        CreateLuaEvent(poll, A.poll_ms, 0)
        CreateLuaEvent(function() A.snapshot() end, A.snapshot_ms, 0)
        CreateLuaEvent(function() A.cohort_sessions() end, SESSION_MS, 0)
    end
    print(string.format("[ai-mmo] soul adapter configured: %d soul creatures", #(action.soul_creature_guids or {})))
end

A.executors["unit.say"] = function(action)
    local unit, text = A.find_unit(action.unit), text_of(action)
    if not unit or not text then return false end
    if action.unit.type == "creature" then unit:SendUnitSay(text, 0) else unit:Say(text, 0) end
end

A.executors["unit.emote"] = function(action)
    local unit = A.find_unit(action.unit)
    if not unit then return false end
    unit:HandleEmoteCommand(tonumber(action.emote_id) or 0)
end

A.executors["unit.stand"] = function(action)
    local unit = A.find_unit(action.unit)
    if not unit then return false end
    unit:SetStandState(STAND_STATE[action.state] or 0)
end

A.executors["unit.move"] = function(action)
    local unit = A.find_unit(action.unit)
    if not unit then return false end
    local mode = action.mode
    if mode == "follow" then
        local target = A.find_unit(action.target)
        if not target then return false, "follow_target_unavailable" end
        unit:MoveFollow(target, tonumber(action.dist) or 3.0, tonumber(action.angle) or 0.0)
    elseif mode == "point" then
        unit:MoveTo(0, finite(action.x), finite(action.y), finite(action.z))
    elseif mode == "home" then
        unit:MoveHome()
    elseif mode == "idle" then
        unit:MoveIdle()
    elseif mode == "random" then
        unit:MoveRandom(tonumber(action.radius) or 4.0)
    else
        return false, "unknown_move_mode"
    end
end

A.executors["unit.wander"] = function(action)
    local unit = A.find_unit(action.unit)
    if not unit or action.unit.type ~= "creature" then return false end
    local radius = tonumber(action.radius) or 0
    if radius > 0 then
        unit:SetDefaultMovementType(1)
        unit:SetWanderRadius(radius)
    else
        unit:SetWanderRadius(0)
        unit:SetDefaultMovementType(0)
    end
end

A.executors["player.message"] = function(action)
    local player, text = A.find_player(action.player), text_of(action)
    if not player or not text then return false end
    player:SendBroadcastMessage(text)
end

-- Lines a bot re-says on the sidecar's behalf must not loop back as bot.chat_out.
local SYNTHETIC_SAY = {}

local function mark_synthetic(guid, text)
    local bucket = SYNTHETIC_SAY[guid] or {}
    bucket[text] = (bucket[text] or 0) + 1
    bucket.expires_at = os.time() + 3
    SYNTHETIC_SAY[guid] = bucket
end

local function consume_synthetic(guid, text)
    local bucket = SYNTHETIC_SAY[guid]
    if not bucket then return false end
    if (bucket.expires_at or 0) < os.time() then SYNTHETIC_SAY[guid] = nil return false end
    local count = bucket[text] or 0
    if count < 1 then return false end
    bucket[text] = count > 1 and count - 1 or nil
    return true
end

-- 3.3.5 ChatChannels.dbc ids.
local CHANNEL_ID = { general = 1, lfg = 26 }

A.executors["bot.say"] = function(action)
    local bot, text = A.find_player(action.bot), text_of(action)
    if not bot or not text then return false end
    mark_synthetic(action.bot, text)
    bot:Say(text, 0)
end

A.executors["bot.whisper"] = function(action)
    local bot, to, text = A.find_player(action.bot), A.find_player(action.to), text_of(action)
    if not bot or not to or not text then return false end
    if bot:SendWhisperToPlayer(text, to) == false then return false, "native_delivery_rejected" end
end

A.executors["bot.party"] = function(action)
    local bot, text = A.find_player(action.bot), text_of(action)
    local group = bot and safe(function() return bot:GetGroup() end, nil)
    if not group or not text then return false end
    for _, member in ipairs(safe(function() return group:GetMembers() end, {})) do
        pcall(function() bot:SendChatMessageToPlayer(2, 0, text, member) end)
    end
end

A.executors["bot.channel"] = function(action)
    local bot, text = A.find_player(action.bot), text_of(action)
    local channel = CHANNEL_ID[action.channel]
    if not bot or not text or not channel then return false end
    if bot:SendChatMessageToChannel(channel, text) ~= true then return false, "channel_unavailable" end
end

A.executors["bot.group"] = function(action)
    local bot, sender = A.find_player(action.bot), A.find_player(action.sender)
    if not bot or not sender or not AI_MMO.playerbot_group then return false end
    if AI_MMO.mark_playerbot_verified then AI_MMO.mark_playerbot_verified(bot) end
    local result = AI_MMO.playerbot_group.dispatch(sender, bot, {
        chat_command = action.chat_command,
        completion = action.completion,
        acknowledgement = action.acknowledgement,
        correlation_id = action.correlation_id,
        timeout_ms = action.timeout_ms,
        fanout_limit = action.fanout_limit,
        follow_after_group = action.follow_after_group,
    })
    local status = result and result.status or "unknown"
    if status == "rejected" or status == "failed" or status == "busy" then return false, status end
end

A.executors["bot.strategy"] = function(action)
    local bot = A.find_player(action.bot)
    if not bot then return false end
    for _, command in ipairs(action.acore_commands or {}) do
        bot:Whisper(command, 0, bot)
    end
end

-- Economy effects. Spawned objects are temporary; the handle we report is the
-- object's low guid, indexed so a later despawn can find it.
local MAIL_STATIONERY_DEFAULT = 41
local SPAWNED_OBJECTS = {}  -- low guid -> { guid, map, instance }

A.executors["player.money"] = function(action)
    local player = A.find_player(action.player)
    local delta = math.floor(tonumber(action.delta_copper) or 0)
    if not player then return false end
    local coin = player:GetCoinage() or 0
    if delta < 0 and coin < -delta then return false, "insufficient_funds", { coinage = coin } end
    player:ModifyMoney(delta)
end

A.executors["player.mail"] = function(action)
    local copper = math.floor(tonumber(action.copper) or 0)
    local subject = AI_MMO.client_text(action.subject or "")
    local body = tostring(action.body or ""):gsub("[\r\t]", " ")
    local sent = pcall(SendMail, subject, body, action.player, 0, MAIL_STATIONERY_DEFAULT, 0, copper)
    if sent then return end
    local player = A.find_player(action.player)
    if not player then return false, "mail_unavailable" end
    player:ModifyMoney(copper)
    player:SendBroadcastMessage("[Estate] Yield deposited (mail backend unavailable).")
end

A.executors["player.teleport"] = function(action)
    local player = A.find_player(action.player)
    if not player then return false end
    player:Teleport(action.map, finite(action.x), finite(action.y), finite(action.z), finite(action.o))
end

A.executors["world.spawn_object"] = function(action)
    local player = A.find_player(action.near_player)
    if not player then return false end
    local instance = safe(function() return player:GetInstanceId() end, 0)
    local object = PerformIngameSpawn(2, action.entry, action.map, instance,
        finite(action.x), finite(action.y), finite(action.z), finite(action.o), false, 0, 1)
    if not object then return false, "spawn_failed" end
    local low = object:GetGUIDLow()
    SPAWNED_OBJECTS[low] = { guid = object:GetGUID(), map = action.map, instance = instance }
    return { guid = low }
end

A.executors["world.despawn_object"] = function(action)
    local entry = SPAWNED_OBJECTS[action.guid]
    local object = entry and safe(function()
        return GetMapById(entry.map, entry.instance):GetWorldObject(entry.guid)
    end, nil)
    if not object then
        -- Spawned before a script reload: look near the owner.
        local player = A.find_player(action.near_player)
        for _, go in ipairs(player and safe(function() return player:GetGameObjectsInRange(60) end, {}) or {}) do
            if safe(function() return go:GetGUIDLow() end, 0) == action.guid then object = go break end
        end
    end
    SPAWNED_OBJECTS[action.guid] = nil
    if not object then return false end
    object:RemoveFromWorld(false)
end

-- ---------- world snapshot -----------------------------------------------------

function A.snapshot()
    local humans, bots, creatures, seen = {}, {}, {}, {}
    for _, p in ipairs(GetPlayersInWorld() or {}) do
        if safe(function() return p:IsInWorld() end, false) then
            if is_bot(p) then
                if #bots < MAX_SNAPSHOT_BOTS then bots[#bots + 1] = bot_state(p) end
            else
                humans[#humans + 1] = A.player_ref(p)
                for _, c in ipairs(safe(function() return p:GetCreaturesInRange(SOUL_CREATURE_RANGE) end, {})) do
                    if A.is_soul_creature(c) then
                        local spawn = c:GetDBTableGUIDLow()
                        if not seen[spawn] then
                            seen[spawn] = true
                            creatures[#creatures + 1] = soul_creature_ref(c)
                        end
                    end
                end
            end
        end
    end
    if #humans == 0 and #bots == 0 then return end
    A.emit({ kind = "world.snapshot", humans = humans, bots = bots, creatures = creatures })
end

-- ---------- sessions -----------------------------------------------------------

function A.session_event(p, online)
    return {
        kind = "actor.session", player = A.player_ref(p), online = online,
        generation = A.generation_of(p:GetGUIDLow()), native_generation = A.native_generation_of(p),
        observed_ms = A.now_ms(),
    }
end

function A.cohort_sessions()
    for guid in pairs(A.cohort) do
        local p = A.find_player(guid)
        if p then A.emit(A.session_event(p, true)) end
    end
end

-- ---------- engine events ------------------------------------------------------

local function human(p) return p and not is_bot(p) end

-- v2 chat context: the speaker's selected player and group leadership.
local function chat_context(event, p)
    local selected = safe(function()
        local t = p:GetSelection()
        local tp = t and t:ToPlayer()
        return tp and tp:GetGUIDLow() or nil
    end, nil)
    if selected and selected > 0 then event.selected_guid = selected end
    local group = safe(function() return p:GetGroup() end, nil)
    if group then
        event.speaker_is_leader = safe(function() return group:IsLeader(p:GetGUID()) end, false) == true
    end
    return event
end

-- Event ids are ALE's pinned PLAYER_EVENT_* values (LuaEngine/Hooks.h).
local EV = {
    KILL_PLAYER = 6, KILL_CREATURE = 7, KILLED_BY_CREATURE = 8, LEVEL_CHANGE = 13,
    LOGIN = 3, LOGOUT = 4, CHAT = 18, WHISPER = 19, GROUP_CHAT = 20,
    FIRST_LOGIN = 30, ENTER_COMBAT = 33, COMPLETE_QUEST = 54, CAN_GROUP_INVITE = 55,
    QUEST_ACCEPT = 63, COMMAND = 42,
}

RegisterPlayerEvent(EV.LOGIN, function(_, p)
    local guid = p:GetGUIDLow()
    A.generations[guid] = (A.generations[guid] or 0) + 1
    if is_bot(p) then A.native_generations[guid] = (A.native_generations[guid] or 0) + 1 end
    A.emit({ kind = "player.login", player = A.player_ref(p) })
    A.emit(A.session_event(p, true))
end)

RegisterPlayerEvent(EV.LOGOUT, function(_, p)
    A.emit({ kind = "player.logout", player = A.player_ref(p) })
    A.emit(A.session_event(p, false))
end)

RegisterPlayerEvent(EV.LEVEL_CHANGE, function(_, p, oldLevel)
    A.emit({ kind = "player.level", player = A.player_ref(p), old_level = tonumber(oldLevel) or 0, witnesses = witnessed(p) })
end)

RegisterPlayerEvent(EV.KILL_CREATURE, function(_, killer, victim)
    if not killer or not victim then return end
    A.emit({
        kind = "player.kill_creature",
        player = A.player_ref(killer),
        creature = A.creature_ref(victim),
        rank = safe(function() return victim:GetRank() end, 0),
        witnesses = witnessed(killer),
    })
end)

RegisterPlayerEvent(EV.KILLED_BY_CREATURE, function(_, killer, killed)
    if not killed then return end
    A.emit({
        kind = "player.killed_by_creature",
        player = A.player_ref(killed),
        creature = killer and A.creature_ref(killer) or nil,
        witnesses = witnessed(killed),
    })
end)

RegisterPlayerEvent(EV.KILL_PLAYER, function(_, killer, killed)
    if not killer or not killed then return end
    A.emit({
        kind = "player.killed_by_player", player = A.player_ref(killed), killer = A.player_ref(killer),
        witnesses = witnessed(killed),
    })
end)

RegisterPlayerEvent(EV.FIRST_LOGIN, function(_, p)
    if human(p) then A.emit({ kind = "player.first_login", player = A.player_ref(p) }) end
end)

RegisterPlayerEvent(EV.ENTER_COMBAT, function(_, p, enemy)
    if not human(p) then return end
    local creature = enemy and safe(function() return enemy:ToCreature() end, nil)
    A.emit({ kind = "player.enter_combat", player = A.player_ref(p), enemy = creature and A.creature_ref(creature) or nil })
end)

local function quest_id(quest)
    if type(quest) == "number" then return quest end
    return safe(function() return quest:GetId() end, 0)
end

local function quest_event(kind, p, quest)
    return {
        kind = kind, player = A.player_ref(p), quest_id = quest_id(quest),
        level = safe(function() return p:GetLevel() end, 0),
        xp = math.max(0, math.floor(tonumber(safe(function() return p:GetXP() end, 0)) or 0)),
        witnesses = witnessed(p),
    }
end

RegisterPlayerEvent(EV.COMPLETE_QUEST, function(_, p, quest)
    if human(p) then A.emit(quest_event("player.quest_complete", p, quest)) end
end)

RegisterPlayerEvent(EV.QUEST_ACCEPT, function(_, p, quest)
    if human(p) then A.emit(quest_event("player.quest_accept", p, quest)) end
end)

RegisterPlayerEvent(EV.CAN_GROUP_INVITE, function(_, p, memberName)
    if human(p) then
        A.emit({ kind = "player.group_invite", player = A.player_ref(p), member_name = tostring(memberName or "") })
    end
end)

-- A mapped bot's own /say near a human may be rewritten in its soul's voice.
-- The engine must decide synchronously whether to hold the line back, so this
-- cheap gate (a human within 35 yd, 8 s per bot, half the time) stays here;
-- the sidecar re-emits either the rewrite or the original line.
local SAY_REWRITE_RANGE = 35
local SAY_REWRITE_COOLDOWN_SEC = 8
local SAY_REWRITE_CHANCE = 0.5
local LAST_REWRITE = {}

local function hold_bot_say(bot, msg)
    local guid = bot:GetGUIDLow()
    if (LAST_REWRITE[guid] or 0) > os.time() or math.random() > SAY_REWRITE_CHANCE then return false end
    local nearHuman = false
    for _, p in ipairs(safe(function() return bot:GetPlayersInRange(SAY_REWRITE_RANGE) end, {})) do
        if not is_bot(p) then nearHuman = true break end
    end
    if not nearHuman then return false end
    LAST_REWRITE[guid] = os.time() + SAY_REWRITE_COOLDOWN_SEC
    A.emit({ kind = "bot.chat_out", bot = A.player_ref(bot), channel = "say", text = msg:sub(1, 500) })
    return true
end

RegisterPlayerEvent(EV.CHAT, function(_, p, msg)
    if not p or type(msg) ~= "string" or msg == "" then return end
    if is_bot(p) then
        if not A.owns("bot_chat") then return end
        if consume_synthetic(p:GetGUIDLow(), msg) then return end
        if hold_bot_say(p, msg) then return false end
        return
    end
    if not (A.owns("npc_chat") or A.owns("trade") or A.owns("bot_chat")) then return end
    A.emit(chat_context({ kind = "player.chat", player = A.player_ref(p), channel = "say", text = msg:sub(1, 500) }, p))
end)

RegisterPlayerEvent(EV.WHISPER, function(_, sender, msg, _type, _lang, receiver)
    if not A.owns("bot_chat") then return end
    if not sender or not receiver or sender == receiver or not human(sender) then return end
    if type(msg) ~= "string" or msg == "" then return end
    local lib = AI_MMO.playerbot_group
    if lib and lib.is_synthetic(sender, receiver, msg) then return end
    local event = {
        kind = "player.chat", player = A.player_ref(sender), channel = "whisper",
        text = msg:sub(1, 500), target = A.player_ref(receiver),
    }
    if lib and is_bot(receiver) then
        local snap = lib.snapshot(sender, receiver)
        event.group_context = {
            grouped = snap.grouped == true, bot_in_other_group = snap.bot_in_other_group == true,
            sender_is_leader = snap.sender_is_leader == true, allow_all_proven = snap.allow_all_proven == true,
            in_lfg = snap.in_lfg == true, in_dungeon = snap.in_dungeon == true,
            member_count = tonumber(snap.member_count) or 0,
        }
    end
    A.emit(chat_context(event, sender))
end)

RegisterPlayerEvent(EV.GROUP_CHAT, function(_, p, msg, _type, _lang, group)
    if not (A.owns("observe") or A.owns("bot_chat")) then return end
    if not human(p) or type(msg) ~= "string" or msg == "" then return end
    local members = {}
    for _, member in ipairs(group and safe(function() return group:GetMembers() end, {}) or {}) do
        local guid = safe(function() return member:GetGUIDLow() end, nil)
        if guid then members[#members + 1] = guid end
    end
    A.emit(chat_context({ kind = "player.chat", player = A.player_ref(p), channel = "party", text = msg:sub(1, 500), members = members }, p))
end)

-- ".shop ..." / ".econ ..." go to the sidecar's economy controller; the
-- command is swallowed so the core does not report it as unknown.
RegisterPlayerEvent(EV.COMMAND, function(_, p, command)
    if not p or type(command) ~= "string" or not A.owns("economy") then return end
    local lower = command:lower():gsub("^%.", "")
    if not (lower == "shop" or lower == "econ" or lower:find("^shop%s") or lower:find("^econ%s")) then return end
    A.emit({ kind = "player.command", player = A.player_ref(p), text = command:sub(1, 500) })
    return false
end)

CreateLuaEvent(flush, FLUSH_MS, 0)
CreateLuaEvent(function() if not A.configured then hello() end end, HELLO_RETRY_MS, 0)
CreateLuaEvent(hello, HELLO_REFRESH_MS, 0)
CreateLuaEvent(hello, 2000, 1)

print("[ai-mmo] soul adapter loaded (protocol 2, boot " .. A.boot_id .. "); features: " .. table.concat(A.feature_list(), ","))
