local script_path = arg and arg[1] or "lua/scripts/playerbot_program.lua"

local function fail(message)
    error("Playerbot program test failed: " .. tostring(message), 2)
end

local function assert_true(value, message)
    if not value then fail(message) end
end

local function assert_equal(actual, expected, message)
    if actual ~= expected then
        fail(string.format("%s (expected=%s actual=%s)", message, tostring(expected), tostring(actual)))
    end
end

function RegisterPlayerEvent() end

local states = {}
local program = {
    status = "ready",
    non_combat_command = "nc +new rpg,+quest,-pvp",
    combat_command = "co +flee",
    objective_kind = "level_up",
    compiled_at = "fixture-v1",
}

AI_MMO = {
    find_playerbot_soul = function(guid) return guid end,
    json_get_string = function(value, key) return value and value[key] or nil end,
    sidecar_post = function(path, body)
        if path == "/soul/program/current" then return program end
        if path == "/playerbot/strategy-state" then
            local state = states[body.character_guid] or { nc = "", co = "" }
            return { non_combat_state = state.nc, combat_state = state.co }
        end
        fail("unexpected sidecar route " .. tostring(path))
    end,
}

local function make_bot(guid)
    local value = { guid = guid, commands = {}, events = {} }
    function value:GetGUIDLow() return self.guid end
    function value:GetName() return "Bot" .. tostring(self.guid) end
    function value:GetLevel() return 20 end
    function value:IsInWorld() return true end
    function value:Whisper(command, _lang, target)
        assert_true(target == self, "strategy command must be self-directed")
        self.commands[#self.commands + 1] = command
    end
    function value:RegisterEvent(callback, delay, repeats)
        self.events[#self.events + 1] = { callback = callback, delay = delay, repeats = repeats }
    end
    return value
end

local function run_next(bot, expected_delay)
    local event = table.remove(bot.events, 1)
    assert_true(event, "expected a scheduled verification")
    assert_equal(event.delay, expected_delay, "unexpected verification delay")
    assert_equal(event.repeats, 1, "verification must be a one-shot event")
    event.callback(0, event.delay, event.repeats, bot)
end

local chunk = loadfile(script_path)
assert_true(chunk, "could not load playerbot_program.lua")
chunk()

-- Commands must be delivered serially: the next strategy change is not sent
-- until PlayerbotRepository exposes the acknowledgement for the current one.
do
    local bot = make_bot(101)
    states[bot.guid] = { nc = "+chat", co = "+chat" }
    assert_true(AI_MMO.apply_playerbot_program(bot), "program should start applying")
    assert_equal(#bot.commands, 1, "startup must not burst all commands into Playerbot chat")
    assert_equal(bot.commands[1], "nc +new rpg", "engine baseline must be first")

    run_next(bot, 1000)
    assert_equal(bot.commands[2], "nc +new rpg", "only the missing command should retry")

    states[bot.guid].nc = "+chat,+new rpg"
    run_next(bot, 2000)
    assert_equal(bot.commands[3], "nc +quest", "acknowledgement should advance one command")

    states[bot.guid].nc = "+chat,+new rpg,+quest"
    run_next(bot, 1000)
    assert_equal(bot.commands[4], "nc -pvp", "disable should remain serialized")

    run_next(bot, 1000)
    assert_equal(bot.commands[5], "co +flee", "combat policy should follow non-combat changes")

    states[bot.guid].co = "+chat,+flee"
    run_next(bot, 1000)
    assert_equal(#bot.events, 0, "fully acknowledged program should stop polling")
    assert_true(AI_MMO.apply_playerbot_program(bot), "verified program should stay applied")
    assert_equal(#bot.commands, 5, "verified program must not be reissued")
end

-- A permanently busy/unresponsive bot gets a finite exponential-backoff
-- sequence, then releases pending state so the existing 60-second recovery
-- loop can try again later.
do
    local bot = make_bot(202)
    states[bot.guid] = { nc = "+chat", co = "+chat" }
    assert_true(AI_MMO.apply_playerbot_program(bot), "bounded retry fixture should start")
    for _, delay in ipairs({ 1000, 2000, 4000, 8000, 8000 }) do
        run_next(bot, delay)
    end
    assert_equal(#bot.commands, 5, "persistent failure must stop after five deliveries")
    assert_equal(#bot.events, 0, "persistent failure must leave no verification watcher")

    assert_true(AI_MMO.apply_playerbot_program(bot), "released pending state should be retryable")
    assert_equal(#bot.commands, 6, "later recovery should start one fresh delivery")
    assert_equal(bot.events[1].delay, 1000, "fresh recovery should reset backoff")
end

print("Playerbot program tests: PASS")
