--[[
  Unified soul adapter for AzerothCore 3.3.5 (docs/UNIFIED_SOUL_ADAPTER.md).

  Reports engine events to the sidecar and carries out the actions it returns.
  No soul decisions live here: only references, a soul-creature registry the
  sidecar fills in, an outbox, a poll loop, a world snapshot, and the action
  executor. The C++ AiSoulBridge implements the same contract for WoW Forever.
--]]

if not AI_MMO.ADAPTER_V1 then
    print("[ai-mmo] soul adapter v1 disabled (AI_MMO_ADAPTER_V1=0)")
    return
end

local ADAPTER_VERSION = 1
local CORE = "acore"
local FLUSH_MS = 250
local MAX_BATCH = 32
local MAX_OUTBOX = 256
local HELLO_RETRY_MS = 5000
local HELLO_REFRESH_MS = 5 * 60 * 1000
local SOUL_CREATURE_RANGE = 50
-- Keeps a snapshot under the sidecar's 256 KB body limit.
local MAX_SNAPSHOT_BOTS = 800

local A = {
    poll_ms = 500,
    snapshot_ms = 5000,
    configured = false,
    outbox = {},
    sending = false,
    polling = false,
    soul_creatures = {},   -- spawn id -> true (from adapter.config)
    creature_index = {},   -- spawn id -> { guid, map, instance }
    executors = {},
}
AI_MMO.adapter = A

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

-- ---------- outbox -------------------------------------------------------------

function A.emit(event)
    if #A.outbox >= MAX_OUTBOX then table.remove(A.outbox, 1) end
    A.outbox[#A.outbox + 1] = event
end

local apply_actions

local function flush()
    if A.sending or #A.outbox == 0 then return end
    local batch = {}
    while #batch < MAX_BATCH and #A.outbox > 0 do
        batch[#batch + 1] = table.remove(A.outbox, 1)
    end
    A.sending = true
    AI_MMO.sidecar_post_async("/adapter/v1/events", { core = CORE, events = batch }, nil,
        function(status, body)
            A.sending = false
            if status < 200 or status >= 300 then
                print(string.format("[ai-mmo] adapter events failed status=%d", tonumber(status) or 0))
                return
            end
            local decoded = AI_MMO.json_decode(body)
            if decoded then apply_actions(decoded.actions) end
        end)
end

local function poll()
    if A.polling or not A.configured then return end
    A.polling = true
    AI_MMO.sidecar_post_async("/adapter/v1/poll", { core = CORE, max = 32 }, nil, function(status, body)
        A.polling = false
        if status < 200 or status >= 300 then return end
        local decoded = AI_MMO.json_decode(body)
        if decoded then apply_actions(decoded.actions) end
    end)
end

local function hello()
    A.emit({ kind = "adapter.hello", adapter_version = ADAPTER_VERSION, features = A.feature_list() })
    flush()
end

function A.feature_list()
    local list = {}
    for name, owned in pairs(AI_MMO.ADAPTER_FEATURES) do
        if owned then list[#list + 1] = name end
    end
    table.sort(list)
    return list
end

-- ---------- executor -----------------------------------------------------------

local function report(action, ok, err, data)
    if not action.ack then return end
    A.emit({ kind = "action.result", action_id = action.id, ok = ok, error = err, data = data })
end

local function run(action)
    local exec = A.executors[action.kind]
    if not exec then
        report(action, false, "unsupported_action")
        return
    end
    local ok, result, err = pcall(exec, action)
    if not ok then
        print(string.format("[ai-mmo] adapter action %s failed: %s", tostring(action.kind), tostring(result)))
        report(action, false, "engine_error")
    elseif result == false then
        report(action, false, err or "target_unavailable")
    else
        report(action, true, nil, type(result) == "table" and result or nil)
    end
end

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
    A.poll_ms = tonumber(action.poll_ms) or A.poll_ms
    A.snapshot_ms = tonumber(action.snapshot_ms) or A.snapshot_ms
    if not A.configured then
        A.configured = true
        CreateLuaEvent(poll, A.poll_ms, 0)
        CreateLuaEvent(function() A.snapshot() end, A.snapshot_ms, 0)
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

-- ---------- engine events ------------------------------------------------------

local function human(p) return p and not is_bot(p) end

-- Event ids are ALE's pinned PLAYER_EVENT_* values (LuaEngine/Hooks.h).
local EV = {
    KILL_PLAYER = 6, KILL_CREATURE = 7, KILLED_BY_CREATURE = 8, LEVEL_CHANGE = 13,
    LOGIN = 3, LOGOUT = 4, CHAT = 18, WHISPER = 19, GROUP_CHAT = 20,
    FIRST_LOGIN = 30, ENTER_COMBAT = 33, COMPLETE_QUEST = 54, CAN_GROUP_INVITE = 55,
    QUEST_ACCEPT = 63,
}

RegisterPlayerEvent(EV.LOGIN, function(_, p)
    A.emit({ kind = "player.login", player = A.player_ref(p) })
end)

RegisterPlayerEvent(EV.LOGOUT, function(_, p)
    A.emit({ kind = "player.logout", player = A.player_ref(p) })
end)

RegisterPlayerEvent(EV.LEVEL_CHANGE, function(_, p, oldLevel)
    A.emit({ kind = "player.level", player = A.player_ref(p), old_level = tonumber(oldLevel) or 0 })
end)

RegisterPlayerEvent(EV.KILL_CREATURE, function(_, killer, victim)
    if not killer or not victim then return end
    A.emit({
        kind = "player.kill_creature",
        player = A.player_ref(killer),
        creature = A.creature_ref(victim),
        rank = safe(function() return victim:GetRank() end, 0),
    })
end)

RegisterPlayerEvent(EV.KILLED_BY_CREATURE, function(_, killer, killed)
    if not killed or not human(killed) then return end
    A.emit({
        kind = "player.killed_by_creature",
        player = A.player_ref(killed),
        creature = killer and A.creature_ref(killer) or nil,
    })
end)

RegisterPlayerEvent(EV.KILL_PLAYER, function(_, killer, killed)
    if not killer or not killed or not human(killed) then return end
    A.emit({ kind = "player.killed_by_player", player = A.player_ref(killed), killer = A.player_ref(killer) })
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

RegisterPlayerEvent(EV.COMPLETE_QUEST, function(_, p, quest)
    if human(p) then A.emit({ kind = "player.quest_complete", player = A.player_ref(p), quest_id = quest_id(quest) }) end
end)

RegisterPlayerEvent(EV.QUEST_ACCEPT, function(_, p, quest)
    if human(p) then A.emit({ kind = "player.quest_accept", player = A.player_ref(p), quest_id = quest_id(quest) }) end
end)

RegisterPlayerEvent(EV.CAN_GROUP_INVITE, function(_, p, memberName)
    if human(p) then
        A.emit({ kind = "player.group_invite", player = A.player_ref(p), member_name = tostring(memberName or "") })
    end
end)

RegisterPlayerEvent(EV.CHAT, function(_, p, msg)
    if human(p) and type(msg) == "string" and msg ~= "" then
        A.emit({ kind = "player.chat", player = A.player_ref(p), channel = "say", text = msg:sub(1, 500) })
    end
end)

RegisterPlayerEvent(EV.GROUP_CHAT, function(_, p, msg)
    if human(p) and type(msg) == "string" and msg ~= "" then
        A.emit({ kind = "player.chat", player = A.player_ref(p), channel = "party", text = msg:sub(1, 500) })
    end
end)

CreateLuaEvent(flush, FLUSH_MS, 0)
CreateLuaEvent(function() if not A.configured then hello() end end, HELLO_RETRY_MS, 0)
CreateLuaEvent(hello, HELLO_REFRESH_MS, 0)
CreateLuaEvent(hello, 2000, 1)

print("[ai-mmo] soul adapter v1 loaded; features: " .. table.concat(A.feature_list(), ","))
