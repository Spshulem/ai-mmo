local script_path = arg and arg[1] or "lua/scripts/playerbot_group.lua"

local function fail(message) error("Playerbot group test failed: " .. tostring(message), 2) end
local function assert_true(value, message) if not value then fail(message) end end
local function assert_equal(actual, expected, message)
    if actual ~= expected then
        fail(string.format("%s (expected=%s actual=%s)", message, tostring(expected), tostring(actual)))
    end
end

local next_guid = 100
local commands = {}
local world_players = {}

function GetPlayerByGUID(guid)
    for _, player in ipairs(world_players) do
        if player.guid == guid and player.valid ~= false then return player end
    end
    return nil
end

function GetPlayersInWorld() return world_players end

local function make_player(options)
    options = options or {}
    next_guid = next_guid + 1
    local value = {
        guid = next_guid,
        group = options.group,
        class = options.class or 4,
        tree = options.tree or 0,
        level = options.level or 20,
        team = options.team or 0,
        distance = options.distance or 20,
        bot = options.bot == true,
        gm = options.gm or 0,
        using_lfg = options.using_lfg == true,
        in_dungeon = options.in_dungeon == true,
        events = {},
        valid = true,
    }
    function value:GetGUIDLow() return self.guid end
    function value:GetGUID() return self.guid end
    function value:GetName() return "P" .. self.guid end
    function value:GetGroup() return self.group end
    function value:GetClass() return self.class end
    function value:GetMostPointsTalentTree() return self.tree end
    function value:GetLevel() return self.level end
    function value:GetTeam() return self.team end
    function value:GetDistance(other) return other.distance or self.distance end
    function value:IsInWorld() return true end
    function value:IsBot() return self.bot end
    function value:IsInCombat() return false end
    function value:InBattleground() return false end
    function value:InBattlegroundQueue() return false end
    function value:IsUsingLfg() return self.using_lfg end
    function value:InRandomLfgDungeon() return self.in_dungeon end
    function value:GetGMRank() return self.gm end
    function value:GetMap() return { IsDungeon = function() return self.in_dungeon end } end
    function value:GetPlayersInRange() return self.nearby or {} end
    function value:RegisterEvent(callback, delay, repeats)
        self.events[#self.events + 1] = { callback = callback, delay = delay, repeats = repeats }
    end
    function value:Whisper(command, _lang, target)
        commands[#commands + 1] = { sender = self, target = target, command = command }
    end
    return value
end

local function track(...)
    world_players = { ... }
end

local function make_group(members, leader, lfg)
    local value = { members = members, leader = leader, lfg = lfg == true }
    function value:GetMembers() return self.members end
    function value:IsLeader(guid) return guid == self.leader:GetGUID() end
    function value:IsLFGGroup() return self.lfg end
    return value
end

AI_MMO = {
    playerbot_group = {},
    is_playerbot_session = function(player) return player.bot == true end,
    cached_playerbot_soul = function(player) return player.bot and player.guid or nil end,
    find_playerbot_soul_async = function(player, callback)
        callback(player.bot and player.guid or nil)
        return true
    end,
}

local chunk = loadfile(script_path)
assert_true(chunk, "could not load playerbot_group.lua")
chunk()
local adapter = AI_MMO.playerbot_group

-- Snapshot must read native group/LFG/dungeon APIs and must not infer exact
-- Playerbots ownership from leadership alone.
do
    local sender = make_player({ gm = 2, in_dungeon = true })
    local bot = make_player({ bot = true, using_lfg = true })
    local third = make_player({})
    local party = make_group({ sender, bot, third }, sender, true)
    sender.group, bot.group, third.group = party, party, party
    track(sender, bot, third)
    local snapshot = adapter.snapshot(sender, bot)
    assert_true(snapshot.grouped, "same native group should be observed")
    assert_true(snapshot.sender_is_leader, "native group leader should be observed")
    assert_true(snapshot.allow_all_proven, "GM security should prove ALLOW_ALL")
    assert_true(snapshot.in_lfg, "native LFG state should be observed")
    assert_true(snapshot.in_dungeon, "native dungeon state should be observed")
    assert_equal(snapshot.member_count, 3, "native member count should be observed")
end

do
    local follow = { kind = "follow" }
    local inviteFirst = adapter.plan(follow, {
        grouped = false, bot_in_other_group = false, sender_is_leader = false,
        allow_all_proven = false, in_lfg = false, in_dungeon = false, member_count = 0,
    })
    assert_equal(inviteFirst.chat_command, "lfg 5", "ungrouped follow must invite first")
    assert_equal(inviteFirst.completion, "follow_after_group", "follow must wait for observed group")

    local rejected = adapter.plan(follow, {
        grouped = true, bot_in_other_group = false, sender_is_leader = true,
        allow_all_proven = false, in_lfg = false, in_dungeon = false, member_count = 2,
    })
    assert_true(rejected.chat_command == nil, "unproven leader must not issue follow")

    local allowed = adapter.plan(follow, {
        grouped = true, bot_in_other_group = false, sender_is_leader = true,
        allow_all_proven = true, in_lfg = false, in_dungeon = false, member_count = 2,
    })
    assert_equal(allowed.chat_command, "follow", "proven leader may issue follow")
end

-- Party fill resolves mappings asynchronously, selects a role-balanced set,
-- and emits no more than four pinned lfg commands.
do
    commands = {}
    local sender = make_player({ class = 4 })
    local primary = make_player({ bot = true, class = 4, distance = 6 })
    local tank = make_player({ bot = true, class = 1, tree = 2, distance = 7 })
    local healer = make_player({ bot = true, class = 5, tree = 0, distance = 8 })
    local dps2 = make_player({ bot = true, class = 8, distance = 9 })
    local dps3 = make_player({ bot = true, class = 9, distance = 10 })
    local extra = make_player({ bot = true, class = 3, distance = 11 })
    sender.nearby = { primary, tank, healer, dps2, dps3, extra }
    track(sender, primary, tank, healer, dps2, dps3, extra)
    local decision = adapter.plan({ kind = "queue" }, adapter.snapshot(sender, primary))
    assert_equal(decision.fanout_limit, 4, "party fill must be bounded to four bots")
    assert_equal(adapter.dispatch(sender, primary, decision).status, "collecting", "fanout should collect asynchronously")

    for _, candidate in ipairs(sender.nearby) do
        for _, event in ipairs(candidate.events) do
            if event.repeats == 1 then event.callback(0, event.delay, 1, candidate) end
        end
    end
    assert_equal(#commands, 4, "party fill must emit exactly four candidate commands in fixture")
    for _, command in ipairs(commands) do assert_equal(command.command, "lfg 5", "fanout command must stay pinned") end
    local seen = {}
    for _, command in ipairs(commands) do seen[command.target.guid] = true end
    assert_true(seen[tank.guid] and seen[healer.guid], "role selection must include available tank and healer")
end

-- A follow request starts with lfg and may emit follow only after the native
-- group/leader state promotes the adapter's join provenance to ownership.
do
    commands = {}
    local sender = make_player({ class = 4, distance = 0 })
    local bot = make_player({ bot = true, class = 1, distance = 20 })
    local decision = adapter.plan({ kind = "follow" }, adapter.snapshot(sender, bot))
    track(sender, bot)
    assert_equal(adapter.dispatch(sender, bot, decision).status, "dispatched", "join-first action should dispatch")
    assert_equal(commands[1].command, "lfg 5", "first command must be the unsecured join action")
    local party = make_group({ sender, bot }, sender, false)
    sender.group, bot.group = party, party
    local poll = bot.events[#bot.events]
    poll.callback(0, 250, 19, bot)
    assert_equal(commands[2].command, "follow", "follow may issue only after ownership/group proof")
end

-- Delayed polling must never retain the event-scoped sender userdata. Resolve
-- the current Player by low GUID before observing state or issuing follow.
do
    commands = {}
    local staleSender = make_player({ class = 4, distance = 0 })
    local bot = make_player({ bot = true, class = 1, distance = 20 })
    track(staleSender, bot)
    local decision = adapter.plan({ kind = "follow" }, adapter.snapshot(staleSender, bot))
    assert_equal(adapter.dispatch(staleSender, bot, decision).status, "dispatched", "join-first action should dispatch")

    local freshSender = make_player({ class = 4, distance = 0 })
    freshSender.guid = staleSender.guid
    staleSender.valid = false
    function staleSender:GetGUIDLow() error("invalidated userdata") end
    function staleSender:IsInWorld() error("invalidated userdata") end
    local party = make_group({ freshSender, bot }, freshSender, false)
    freshSender.group, bot.group = party, party
    track(freshSender, bot)

    local poll = bot.events[#bot.events]
    poll.callback(0, 250, 19, bot)
    assert_equal(commands[2].command, "follow", "poll should issue follow after re-resolving the sender")
    assert_true(commands[2].sender == freshSender, "follow must use fresh sender userdata")
end

print("Playerbot group tests: PASS")
