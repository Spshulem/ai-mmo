--[[
  Apply persisted soul behavior programs to live Playerbots.

  mod-playerbots already exposes the control surface we need: a bot can
  whisper `nc ...` / `co ...` to itself, which travels through its normal
  command parser and persists the resulting strategy set. The LLM compiles a
  bounded program only on first use or a meaningful trigger; game ticks stay
  deterministic and free.
--]]

local RETRY_MS = 60 * 1000
local DAILY_MS = 24 * 60 * 60 * 1000
local VERIFY_BASE_DELAY_MS = 1000
local VERIFY_MAX_DELAY_MS = 8000
local VERIFY_ATTEMPTS = 5
local IDLE_SAMPLE_MS = 60 * 1000
local STALLED_SECONDS = 5 * 60
local RECOVERY_BASE_COOLDOWN_SECONDS = 30 * 60
local RECOVERY_MAX_COOLDOWN_SECONDS = 4 * 60 * 60
local APPLIED_VERSION = {}
local DEATHS_SINCE_COMPILE = {}
local PENDING_APPLICATION = {}
local INTENTIONAL_REST = {}
local IDLE_STATE = {}

local LOOKUPS, LOOKUP_COUNT = {}, 0
local function LookupSoul(characterGuid)
    local cached = AI_MMO.cached_playerbot_soul(characterGuid)
    if cached then return cached end
    if not LOOKUPS[characterGuid] and LOOKUP_COUNT < 4 then
        LOOKUPS[characterGuid], LOOKUP_COUNT = true, LOOKUP_COUNT + 1
        AI_MMO.find_playerbot_soul_async(characterGuid, function()
            LOOKUPS[characterGuid], LOOKUP_COUNT = nil, math.max(0, LOOKUP_COUNT - 1)
        end)
    end
    return nil
end

local function IssueStrategyCommand(bot, command)
    if not command or command == "" then return true end
    local ok, err = pcall(function()
        bot:Whisper(command, 0, bot)
    end)
    if not ok then
        print(string.format("[ai-mmo] failed Playerbot command for %s: %s",
            bot:GetName() or "?", tostring(err)))
    end
    if ok then
        print(string.format("[ai-mmo] issued Playerbot strategy command for %s: %s",
            bot:GetName() or "?", command))
    end
    return ok
end

local function SplitStrategyCommands(command)
    local commands = {}
    if not command or command == "" then return commands end
    local scope, changes = command:match("^(%a+)%s+(.+)$")
    if not scope or not changes then return commands end
    for change in changes:gmatch("[^,]+") do
        local trimmed = change:match("^%s*(.-)%s*$")
        if trimmed and trimmed ~= "" then
            commands[#commands + 1] = scope .. " " .. trimmed
        end
    end
    return commands
end

local function StateHasStrategy(state, strategy)
    if not state then return false end
    for item in state:gmatch("[^,]+") do
        local normalized = item:match("^%s*%+?(.-)%s*$")
        if normalized == strategy then return true end
    end
    return false
end

local function CommandIsAcknowledged(command, nonCombatState, combatState)
    local scope, sign, strategy = command:match("^(%a+)%s+([%+%-])(.+)$")
    if not scope or not sign or not strategy then return false end
    local state = scope == "nc" and nonCombatState or combatState
    local present = StateHasStrategy(state, strategy)
    return (sign == "+" and present) or (sign == "-" and not present)
end

local function VerificationDelay(attempt)
    return math.min(VERIFY_BASE_DELAY_MS * (2 ^ math.max(0, attempt - 1)), VERIFY_MAX_DELAY_MS)
end

local VerifyPending

local function RecoveryStillCurrent(bot,task)
    if not task then return true end
    local progress=AI_MMO.soul_progress
    if progress and progress.recovery_current(bot,task) then return true end
    if progress and progress.tasks[bot:GetGUIDLow()]==task then progress.failed(bot) end
    print(string.format('[ai-mmo] soul_task state=replan_discarded_stale bot=%d',bot:GetGUIDLow()))
    return false
end

local function IssuePendingCommand(bot, pending)
    if not RecoveryStillCurrent(bot,pending.recoveryTask) then return false end
    local command = pending.commands[pending.index]
    if not command then return false end
    if not IssueStrategyCommand(bot, command) then return false end
    pending.attempts = pending.attempts + 1
    bot:RegisterEvent(VerifyPending, VerificationDelay(pending.attempts), 1)
    return true
end

VerifyPending = function(_event, _delay, _repeats, bot)
    if not bot or not bot:IsInWorld() then return end
    local guid = bot:GetGUIDLow()
    local pending = PENDING_APPLICATION[guid]
    if not pending then return end

    local queued, completed = AI_MMO.with_playerbot_request(bot, "/playerbot/strategy-state", {
        character_guid = guid,
    }, function(fresh, response)
    if PENDING_APPLICATION[guid] ~= pending then return end
    local bot = fresh
    if not RecoveryStillCurrent(bot,pending.recoveryTask) then
        PENDING_APPLICATION[guid]=nil
        return
    end
    local nonCombatState = response and AI_MMO.json_get_string(response, "non_combat_state")
    local combatState = response and AI_MMO.json_get_string(response, "combat_state")
    local command = pending.commands[pending.index]
    local acknowledged = nonCombatState ~= nil and combatState ~= nil and
        CommandIsAcknowledged(command, nonCombatState, combatState)

    if acknowledged then
        pending.index = pending.index + 1
        pending.attempts = 0
        if pending.index <= #pending.commands then
            if not IssuePendingCommand(bot, pending) then
                PENDING_APPLICATION[guid] = nil
                if AI_MMO.soul_progress then AI_MMO.soul_progress.failed(bot) end
            end
            return
        end

        APPLIED_VERSION[guid] = pending.version
        PENDING_APPLICATION[guid] = nil
        if AI_MMO.soul_progress then AI_MMO.soul_progress.acknowledge(bot,pending.objective,os.time()) end
        print(string.format("[ai-mmo] verified soul program for %s (%d); nc=%s | co=%s",
            bot:GetName() or "?", guid, nonCombatState or "", combatState or ""))
        return
    end

    if pending.attempts >= VERIFY_ATTEMPTS then
        PENDING_APPLICATION[guid] = nil
        if AI_MMO.soul_progress then AI_MMO.soul_progress.failed(bot) end
        print(string.format("[ai-mmo] soul program NOT verified for %s (%d) after %d attempts; missing=%s",
            bot:GetName() or "?", guid, pending.attempts, command or "unknown"))
        return
    end

    print(string.format("[ai-mmo] retrying unacknowledged strategy change for %s (attempt %d/%d): %s",
        bot:GetName() or "?", pending.attempts + 1, VERIFY_ATTEMPTS, command or "unknown"))
    if not IssuePendingCommand(bot, pending) then
        PENDING_APPLICATION[guid] = nil
        if AI_MMO.soul_progress then AI_MMO.soul_progress.failed(bot) end
    end
    end)
    -- Failed/busy transport retries on the existing bounded verification timer.
    -- A successful asynchronous callback may also schedule the next command.
    if not queued and not completed then
        pending.attempts = pending.attempts + 1
        if pending.attempts < VERIFY_ATTEMPTS then
            bot:RegisterEvent(VerifyPending, VerificationDelay(pending.attempts), 1)
        else
            PENDING_APPLICATION[guid] = nil
            if AI_MMO.soul_progress then AI_MMO.soul_progress.failed(bot) end
        end
    end
end

local function ApplyResponse(bot, resp, recoveryTask)
    if not resp then return false end
    local nonCombat = AI_MMO.json_get_string(resp, "non_combat_command")
    local combat = AI_MMO.json_get_string(resp, "combat_command")
    if nonCombat == nil and combat == nil then return false end

    local guid = bot:GetGUIDLow()
    local commands = SplitStrategyCommands(nonCombat)
    for _, command in ipairs(SplitStrategyCommands(combat)) do commands[#commands + 1] = command end
    if #commands == 0 then return false end
    INTENTIONAL_REST[guid] = AI_MMO.json_get_string(resp, "objective_kind") == "rest_recover"
    local version = AI_MMO.json_get_string(resp, "compiled_at") or tostring(os.time())
    local pending = {
        commands = commands,
        index = 1,
        attempts = 0,
        version = version,
        objective = AI_MMO.json_get_string(resp, "objective_kind"),
        recoveryTask = recoveryTask,
    }
    PENDING_APPLICATION[guid] = pending
    if not IssuePendingCommand(bot, pending) then
        PENDING_APPLICATION[guid] = nil
        return false
    end
    return true
end

local function CompileAndApply(bot, trigger, recentEvent)
    if not bot or not bot:IsInWorld() then return false end
    local guid = bot:GetGUIDLow()
    if not LookupSoul(guid) then return false end

    local body = {
        character_guid = guid,
        level = bot:GetLevel(),
        recent_events = recentEvent and {recentEvent} or {},
    }
    if trigger then body.trigger = trigger end
    if PENDING_APPLICATION[guid] then return false end
    local recoveryTask=trigger=='progress_stalled' and AI_MMO.soul_progress and
        AI_MMO.soul_progress.tasks[guid] or nil
    if trigger=='progress_stalled' and not recoveryTask then return false end
    return AI_MMO.with_playerbot_request(bot, "/soul/program", body, function(fresh, response)
        if not RecoveryStillCurrent(fresh,recoveryTask) then return end
        if not ApplyResponse(fresh, response, recoveryTask) and AI_MMO.soul_progress then AI_MMO.soul_progress.failed(fresh) end
    end)
end

local function ApplyStoredOrCompile(bot)
    if not bot or not bot:IsInWorld() then return false end
    local guid = bot:GetGUIDLow()
    if APPLIED_VERSION[guid] or PENDING_APPLICATION[guid] then return true end
    if not LookupSoul(guid) then return false end

    return AI_MMO.with_playerbot_request(bot, "/soul/program/current", {
        character_guid = guid,
        recent_events = {},
    }, function(fresh, response)
        if not response then return end
        if AI_MMO.json_get_string(response, "status") == "missing" then
            CompileAndApply(fresh, nil)
        else
            ApplyResponse(fresh, response)
        end
    end)
end

local function IsBotBusy(bot)
    local busy = false
    pcall(function() busy = bot:IsInCombat() end)
    if busy then return true end
    pcall(function() busy = not bot:IsAlive() end)
    if busy then return true end
    pcall(function() busy = bot:IsMoving() end)
    return busy
end

local function MonitorSoulBotIdle(_event, _delay, _repeats, bot)
    if not bot or not bot:IsInWorld() then return end
    local guid = bot:GetGUIDLow()
    if not LookupSoul(guid) then return end
    local now = os.time()
    if AI_MMO.soul_progress then
        local reason=AI_MMO.soul_progress.sample(bot,now)
        if reason then
            if PENDING_APPLICATION[guid] or not CompileAndApply(bot,'progress_stalled',reason) then
                AI_MMO.soul_progress.failed(bot)
            end
            return
        end
        -- Measured leveling goals use XP/reward progress, never movement.
        local task=AI_MMO.soul_progress.tasks[guid]
        if task and task.tracked then return end
    end
    local current = {
        x = bot:GetX(), y = bot:GetY(), map = bot:GetMapId(), movedAt = now,
        recoveryCount = 0, nextRecoveryAt = nil,
    }
    local prior = IDLE_STATE[guid]
    if not prior then
        IDLE_STATE[guid] = current
        return
    end

    local dx, dy = current.x - prior.x, current.y - prior.y
    local moved = current.map ~= prior.map or (dx * dx + dy * dy) >= 1
    if moved or IsBotBusy(bot) then
        current.movedAt = now
        current.recoveryCount = 0
        current.nextRecoveryAt = nil
        IDLE_STATE[guid] = current
        return
    end
    current.movedAt = prior.movedAt
    current.recoveryCount = prior.recoveryCount or 0
    current.nextRecoveryAt = prior.nextRecoveryAt
    IDLE_STATE[guid] = current

    if INTENTIONAL_REST[guid] then
        if now - current.movedAt >= STALLED_SECONDS then
            print(string.format("[ai-mmo] idle diagnostic: %s (%d) remains still by intentional rest_recover policy",
                bot:GetName() or "?", guid))
            current.movedAt = now
        end
        return
    end
    if now - current.movedAt < STALLED_SECONDS or PENDING_APPLICATION[guid] or
       (current.nextRecoveryAt and now < current.nextRecoveryAt) then return end

    print(string.format("[ai-mmo] idle recovery: %s (%d) stalled %ds; reapplying verified autonomous baseline",
        bot:GetName() or "?", guid, now - current.movedAt))
    APPLIED_VERSION[guid] = nil
    current.movedAt = now
    current.recoveryCount = math.min(current.recoveryCount + 1, 8)
    local cooldown = math.min(
        RECOVERY_BASE_COOLDOWN_SECONDS * (2 ^ (current.recoveryCount - 1)),
        RECOVERY_MAX_COOLDOWN_SECONDS)
    current.nextRecoveryAt = now + cooldown
    ApplyStoredOrCompile(bot)
end

AI_MMO.apply_playerbot_program = ApplyStoredOrCompile

-- Stagger startup work so dozens of bot logins do not block the world thread
-- on the sidecar at once. The repeating retry handles sidecar-late startup.
if os.getenv('AI_MMO_PLAYERBOT_PROGRAM_REAPPLY_ON_LOGIN')~='0'then RegisterPlayerEvent(3, function(_event, player)
    if not player or not AI_MMO.is_playerbot_session(player) then return end
    local stagger = 5000 + ((player:GetGUIDLow() % 30) * 2000)
    player:RegisterEvent(function(_e, _delay, _repeats, bot)
        ApplyStoredOrCompile(bot)
    end, stagger, 1)
    player:RegisterEvent(function(_e, _delay, _repeats, bot)
        ApplyStoredOrCompile(bot)
    end, RETRY_MS, 0)
    player:RegisterEvent(function(_e, _delay, _repeats, bot)
        if LookupSoul(bot:GetGUIDLow()) then CompileAndApply(bot, "daily") end
    end, DAILY_MS + stagger, 0)
    player:RegisterEvent(MonitorSoulBotIdle, IDLE_SAMPLE_MS + stagger, 0)
end)end

RegisterPlayerEvent(4, function(_, player)
    if not player then return end
    local guid = player:GetGUIDLow()
    APPLIED_VERSION[guid], PENDING_APPLICATION[guid], INTENTIONAL_REST[guid] = nil, nil, nil
    IDLE_STATE[guid], DEATHS_SINCE_COMPILE[guid] = nil, nil
end)

-- Recompile after each five-level boundary.
RegisterPlayerEvent(13, function(_event, player, _oldLevel)
    if not player or not AI_MMO.is_playerbot_session(player) or
       player:GetLevel() % 5 ~= 0 then return end
    if not LookupSoul(player:GetGUIDLow()) then return end
    APPLIED_VERSION[player:GetGUIDLow()] = nil
    player:RegisterEvent(function(_e, _delay, _repeats, bot)
        CompileAndApply(bot, "leveled_5")
    end, 1000, 1)
end)

local function HandleSoulBotDeath(_event, _killer, player)
    if not player or not AI_MMO.is_playerbot_session(player) or
       not LookupSoul(player:GetGUIDLow()) then return end
    local guid = player:GetGUIDLow()
    DEATHS_SINCE_COMPILE[guid] = (DEATHS_SINCE_COMPILE[guid] or 0) + 1
    if DEATHS_SINCE_COMPILE[guid] < 3 then return end
    DEATHS_SINCE_COMPILE[guid] = 0
    APPLIED_VERSION[guid] = nil
    player:RegisterEvent(function(_e, _delay, _repeats, bot)
        CompileAndApply(bot, "died_3x")
    end, 2000, 1)
end

-- Event 6 covers PvP deaths; event 8 covers deaths to creatures.
RegisterPlayerEvent(6, HandleSoulBotDeath)
RegisterPlayerEvent(8, HandleSoulBotDeath)

print("[ai-mmo] playerbot_program.lua loaded; nc/co changes are individually issued, verified, and idle-recovered; login_reapply="..
    tostring(os.getenv('AI_MMO_PLAYERBOT_PROGRAM_REAPPLY_ON_LOGIN')~='0'))
