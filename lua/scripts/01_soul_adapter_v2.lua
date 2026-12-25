--[[
  Unified soul adapter protocol v2 for AzerothCore 3.3.5
  (docs/ADAPTER_PROTOCOL_V2.md): read-only native readers (soul.observe) and
  fenced, exactly-once native leases (soul.lease.start/step/cancel ->
  lease.update). The C++ AiSoulBridge implements the same contract on Forever.

  Families add their native pieces through two registries:

    AI_MMO.adapter.register_reader(kind, function(player, params, call) ... end)
      Returns a table (sent as data[kind]) or nil, error. Readers never mutate
      state. `observed_at_ms` is filled in when missing; `snapshot` (a string the
      engine can recompute to fence a lease) is optional. `call` carries
      { guid, generation, now_ms }.

    AI_MMO.adapter.register_lease_adapter(name, {
      reader   = "body",   -- optional: reader whose snapshot fences fence.snapshot
      grace_ms = 5000,     -- optional: how long past expires_at_ms poll may finish
      admit  = function(lease, params) return { admitted = true|false,
                 native_reason = "...", phase = "running", immediate = bool,
                 terminal = "completed"|nil, reason = "...", receipt = {} } end,
      steps  = { name = { phases = { "running" }, run = function(lease, params)
                 return { ok = true|false, error = "...", data = {}, phase = "...",
                          terminal = "completed"|nil, reason = "...", receipt = {} } end } },
      poll   = function(lease, now_ms) return nil (no change) or
                 { phase = "...", terminal = bool, reason = "...", receipt = {} } end,
      cancel = function(lease, reason) end,   -- idempotent native cancel/revoke
    })

  `lease` is { id, adapter, guid, generation, native_generation, phase,
  started_ms, expires_at_ms, state = {} (adapter scratch), body() }.
  The engine checks the fences, tombstones every lease id for the boot, polls
  every 250 ms, revokes a lease whose body left or changed generation, expires it
  after expires_at_ms + grace, and emits exactly one terminal lease.update. It
  never retries native work.
--]]

local A = AI_MMO.adapter
if not A then
    print("[ai-mmo] soul adapter v2 needs 01_soul_adapter.lua; not loaded")
    return
end

local safe, finite = A.safe, A.finite
local object = AI_MMO.json_object

local TICK_MS = 250
local DEFAULT_GRACE_MS = 5000
local MAX_ACTIVE_LEASES = 512
-- A tombstone outlives its fence by a day; a replay of the same start carries
-- the same fence and is refused as expired after that.
local TOMBSTONE_KEEP_MS = 24 * 60 * 60 * 1000
local TERMINAL = { completed = true, failed = true, cancelled = true, expired = true, revoked = true, denied = true }

local V = {
    readers = {},
    lease_adapters = {},
    leases = {},      -- lease id -> active lease
    active = 0,
    tombstones = {},  -- lease id -> keep-until ms
    tombstone_count = 0,
    ticking = false,
}
A.v2 = V

function A.register_reader(kind, fn)
    assert(type(kind) == "string" and kind ~= "" and type(fn) == "function", "register_reader(kind, fn)")
    V.readers[kind] = fn
end

function A.register_lease_adapter(name, spec)
    assert(type(name) == "string" and name ~= "" and type(spec) == "table", "register_lease_adapter(name, spec)")
    assert(type(spec.admit) == "function", "lease adapter needs admit")
    V.lease_adapters[name] = spec
end

-- ---------- readers ------------------------------------------------------------

-- Runs one reader. Returns data table or nil, error.
local function read(kind, player, params, call)
    local fn = V.readers[kind]
    if not fn then return nil, "unknown_reader" end
    local ok, data, err = pcall(fn, player, params or {}, call)
    if not ok then
        print(string.format("[ai-mmo] adapter reader %s failed: %s", kind, tostring(data)))
        return nil, "reader_error"
    end
    if type(data) ~= "table" then return nil, err or "reader_unavailable" end
    if data.observed_at_ms == nil then data.observed_at_ms = call.now_ms end
    return object(data)
end
V.read = read

-- Body checks shared by observe and leases. Returns player or nil, error.
local function body_for(guid, generation, native_generation)
    local p = A.find_player(guid)
    if not p then return nil, "actor_unavailable" end
    if generation ~= nil and A.generation_of(guid) ~= generation then return nil, "stale_generation" end
    if native_generation ~= nil and A.native_generation_of(p) ~= native_generation then
        return nil, "stale_generation"
    end
    return p
end

A.executors["soul.observe"] = function(action)
    local guid, generation = tonumber(action.guid), tonumber(action.generation)
    if not guid or type(action.kinds) ~= "table" or #action.kinds == 0 then return false, "invalid_observe" end
    for _, kind in ipairs(action.kinds) do
        if not V.readers[kind] then return false, "unknown_reader" end
    end
    local p, err = body_for(guid, generation)
    if not p then return false, err end
    local call = { guid = guid, generation = A.generation_of(guid), now_ms = A.now_ms() }
    local out = {}
    for _, kind in ipairs(action.kinds) do
        local data, readErr = read(kind, p, action.params, call)
        if not data then return false, readErr end
        out[kind] = data
    end
    return out
end

-- ---------- leases -------------------------------------------------------------

local function tombstone(id, keepUntil)
    if not V.tombstones[id] then V.tombstone_count = V.tombstone_count + 1 end
    V.tombstones[id] = math.max(V.tombstones[id] or 0, keepUntil)
end

local function prune_tombstones(now)
    if V.tombstone_count < 4096 then return end
    for id, keep in pairs(V.tombstones) do
        if keep < now and not V.leases[id] then
            V.tombstones[id] = nil
            V.tombstone_count = V.tombstone_count - 1
        end
    end
end

local function lease_update(lease, phase, terminal, reason, receipt)
    A.emit({
        kind = "lease.update", lease_id = lease.id, adapter = lease.adapter, guid = lease.guid,
        generation = lease.generation, phase = phase, terminal = terminal, reason = reason,
        observed_at_ms = A.now_ms(), receipt = object(type(receipt) == "table" and receipt or {}),
    })
end

-- The single terminal of a lease. Calls the adapter's native cancel first when
-- the engine (not the adapter) ends it.
local function finish(lease, phase, reason, receipt, nativeCancel)
    if lease.terminal then return end
    lease.terminal = true
    if nativeCancel and lease.spec.cancel then
        local ok, err = pcall(lease.spec.cancel, lease, reason or phase)
        if not ok then print(string.format("[ai-mmo] lease %s cancel failed: %s", lease.adapter, tostring(err))) end
    end
    if V.leases[lease.id] then
        V.leases[lease.id] = nil
        V.active = V.active - 1
    end
    lease.phase = phase
    lease_update(lease, phase, true, reason, receipt)
end
V.finish = finish

-- Applies an adapter's { phase, terminal, reason, receipt } outcome.
local function apply_outcome(lease, outcome)
    if type(outcome) ~= "table" then return end
    local phase = outcome.terminal == true and outcome.phase or outcome.terminal
    if type(phase) == "string" and TERMINAL[phase] then
        finish(lease, phase, outcome.reason, outcome.receipt, false)
    elseif outcome.terminal == true then
        finish(lease, "failed", "invalid_terminal_phase", outcome.receipt, true)
    elseif type(outcome.phase) == "string" and outcome.phase ~= lease.phase then
        lease.phase = outcome.phase
        lease_update(lease, outcome.phase, false, outcome.reason, outcome.receipt)
    end
end

local function tick()
    V.ticking = false
    local now = A.now_ms()
    for _, lease in pairs(V.leases) do
        if not lease.terminal then
            local p, err = body_for(lease.guid, lease.generation, lease.fence_native)
            if not p then
                finish(lease, "revoked", err, nil, true)
            elseif now >= lease.expires_at_ms + lease.grace_ms then
                finish(lease, "expired", "expired", nil, true)
            elseif lease.spec.poll then
                local ok, outcome = pcall(lease.spec.poll, lease, now)
                if not ok then
                    print(string.format("[ai-mmo] lease %s poll failed: %s", lease.adapter, tostring(outcome)))
                    finish(lease, "failed", "engine_error", nil, true)
                else
                    apply_outcome(lease, outcome)
                end
            end
        end
    end
    prune_tombstones(now)
    if V.active > 0 then V.ticking = true CreateLuaEvent(tick, TICK_MS, 1) end
end
V.tick = tick

local function ensure_ticking()
    if not V.ticking and V.active > 0 then V.ticking = true CreateLuaEvent(tick, TICK_MS, 1) end
end

A.executors["soul.lease.start"] = function(action)
    local id, name, fence = action.lease_id, action.adapter, action.fence
    if type(id) ~= "string" or id == "" or type(name) ~= "string" or type(fence) ~= "table" then
        return false, "invalid_lease"
    end
    local now = A.now_ms()
    local expires = tonumber(fence.expires_at_ms) or 0
    if V.tombstones[id] then return false, "duplicate_lease" end
    tombstone(id, math.max(now, expires) + TOMBSTONE_KEEP_MS)
    local spec = V.lease_adapters[name]
    if not spec then return false, "unknown_adapter" end
    if fence.boot_id ~= A.boot_id then return false, "stale_boot" end
    local guid = tonumber(fence.guid)
    local generation = tonumber(fence.generation)
    local native = tonumber(fence.native_generation)
    local p, err = body_for(guid, generation, native)
    if not p then return false, err end
    local params = type(action.params) == "table" and action.params or {}
    if fence.snapshot ~= nil then
        if not spec.reader then return false, "snapshot_mismatch" end
        local data = read(spec.reader, p, params, { guid = guid, generation = generation, now_ms = now })
        if not data or data.snapshot ~= fence.snapshot then return false, "snapshot_mismatch" end
    end
    if now >= expires then return false, "expired" end
    if V.active >= MAX_ACTIVE_LEASES then return false, "lease_capacity" end

    local lease = {
        id = id, adapter = name, spec = spec, guid = guid, generation = generation,
        native_generation = A.native_generation_of(p), fence_native = native,
        phase = "admitted", started_ms = now, expires_at_ms = expires,
        grace_ms = tonumber(spec.grace_ms) or DEFAULT_GRACE_MS, state = {},
    }
    lease.body = function() return body_for(lease.guid, lease.generation, lease.fence_native) end

    local ok, admission = pcall(spec.admit, lease, params)
    if not ok then
        print(string.format("[ai-mmo] lease %s admit failed: %s", name, tostring(admission)))
        A.defer(function() finish(lease, "failed", "engine_error", nil, true) end)
        return false, "engine_error"
    end
    admission = type(admission) == "table" and admission or { admitted = false, native_reason = "no_admission" }
    local reason = tostring(admission.native_reason or (admission.admitted and "admitted" or "denied"))
    if admission.admitted ~= true then
        A.defer(function() finish(lease, "denied", reason, admission.receipt, false) end)
        return false, "native_denied", { admitted = false, native_reason = reason }
    end
    if type(admission.phase) == "string" and admission.phase ~= "" then lease.phase = admission.phase end
    V.leases[id] = lease
    V.active = V.active + 1
    if admission.terminal then
        A.defer(function()
            apply_outcome(lease, { terminal = admission.terminal, reason = admission.reason, receipt = admission.receipt })
        end)
    end
    ensure_ticking()
    return { admitted = true, native_reason = reason, immediate = admission.immediate == true, phase = lease.phase }
end

A.executors["soul.lease.step"] = function(action)
    local lease = V.leases[action.lease_id]
    if not lease then
        return false, V.tombstones[action.lease_id] and "lease_terminal" or "unknown_lease"
    end
    if A.now_ms() >= (tonumber(action.expires_at_ms) or 0) then return false, "expired" end
    local p, err = lease.body()
    if not p then
        finish(lease, "revoked", err, nil, true)
        return false, err
    end
    local step = lease.spec.steps and lease.spec.steps[action.step]
    if not step or type(step.run) ~= "function" then return false, "unknown_step" end
    if step.phases then
        local allowed = false
        for _, phase in ipairs(step.phases) do if phase == lease.phase then allowed = true break end end
        if not allowed then return false, "wrong_phase", { phase = lease.phase } end
    end
    local ok, outcome = pcall(step.run, lease, type(action.params) == "table" and action.params or {})
    if not ok then
        print(string.format("[ai-mmo] lease %s step %s failed: %s", lease.adapter, tostring(action.step), tostring(outcome)))
        A.defer(function() finish(lease, "failed", "engine_error", nil, true) end)
        return false, "engine_error"
    end
    outcome = type(outcome) == "table" and outcome or { ok = true }
    A.defer(function() apply_outcome(lease, outcome) end)
    if outcome.ok == false then return false, outcome.error or "step_failed", outcome.data end
    local data = type(outcome.data) == "table" and outcome.data or {}
    data.phase = outcome.phase or lease.phase
    return data
end

A.executors["soul.lease.cancel"] = function(action)
    local id = action.lease_id
    if type(id) ~= "string" or id == "" then return false, "invalid_lease" end
    local lease = V.leases[id]
    if not lease then
        -- Cancelling a lease that never started keeps it from starting later.
        local known = V.tombstones[id] ~= nil
        tombstone(id, A.now_ms() + TOMBSTONE_KEEP_MS)
        return { cancelled = false, state = known and "terminal" or "unknown" }
    end
    finish(lease, "cancelled", tostring(action.reason or "cancelled"):sub(1, 200), nil, true)
    return { cancelled = true }
end

-- ---------- generic reader: body ----------------------------------------------

-- Canonical body snapshot, the same format on both realms.
function A.body_snapshot(map, instance, phase, alive, level)
    return string.format("body|map=%d|instance=%d|phase=%d|alive=%d|level=%d",
        map, instance, phase, alive and 1 or 0, level)
end

A.register_reader("body", function(p, _params, call)
    local map = safe(function() return p:GetMapId() end, 0)
    local instance = safe(function() return p:GetInstanceId() end, 0)
    local phase = safe(function() return p:GetPhaseMask() end, 1)
    local alive = safe(function() return p:IsAlive() end, false) == true
    local level = safe(function() return p:GetLevel() end, 1)
    return {
        observed_at_ms = call.now_ms,
        snapshot = A.body_snapshot(map, instance, phase, alive, level),
        map = map, instance = instance, phase = phase,
        x = finite(safe(function() return p:GetX() end, 0)),
        y = finite(safe(function() return p:GetY() end, 0)),
        z = finite(safe(function() return p:GetZ() end, 0)),
        o = finite(safe(function() return p:GetO() end, 0)),
        alive = alive,
        in_combat = safe(function() return p:IsInCombat() end, false) == true,
        moving = safe(function() return p:IsMoving() end, false) == true,
        in_group = safe(function() return p:GetGroup() ~= nil end, false) == true,
        level = level,
        xp = safe(function() return p:GetXP() end, 0),
        money = safe(function() return p:GetCoinage() end, 0),
        team = safe(function() return p:GetTeam() end, 0) == 1 and 1 or 0,
    }
end)

-- ---------- generic test adapter: wait ----------------------------------------
-- Admits at once and completes after params.ms (default 1000, max 10 min);
-- step "extend" {ms} adds time while waiting. No native effect.

local WAIT_MAX_MS = 10 * 60 * 1000

A.register_lease_adapter("wait", {
    reader = "body",
    admit = function(lease, params)
        local ms = math.max(0, math.min(WAIT_MAX_MS, math.floor(tonumber(params.ms) or 1000)))
        lease.state.done_at = lease.started_ms + ms
        return { admitted = true, native_reason = "waiting", phase = "waiting" }
    end,
    steps = {
        extend = {
            phases = { "waiting" },
            run = function(lease, params)
                local ms = math.max(0, math.min(WAIT_MAX_MS, math.floor(tonumber(params.ms) or 0)))
                lease.state.done_at = lease.state.done_at + ms
                return { ok = true, data = { done_at_ms = lease.state.done_at } }
            end,
        },
    },
    poll = function(lease, now)
        if now >= lease.state.done_at then
            return { phase = "completed", terminal = true, receipt = { waited_ms = now - lease.started_ms } }
        end
    end,
    cancel = function() end,
})

print("[ai-mmo] soul adapter v2 loaded; readers: body; lease adapters: wait")
