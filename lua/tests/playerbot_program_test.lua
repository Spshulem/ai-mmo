-- Executes the real program bridge and transport against deterministic stubs.
local handlers, requests, players = {}, {}, {}
AI_MMO = {
    cached_playerbot_soul = function() return 7 end,
    is_playerbot_session = function() return true end,
    json_get_string = function(value, key) return value[key] end,
}
function RegisterPlayerEvent(id, fn)
    handlers[id] = handlers[id] or {}
    table.insert(handlers[id], fn)
end
function GetPlayerByName(name) return players[name] end
function AI_MMO.sidecar_post_async(path, body, _, callback)
    requests[#requests + 1] = { path = path, body = body, callback = callback }
    return true
end
local function actor(id)
    local p = { commands = {}, timers = {} }
    function p:IsInWorld() return true end
    function p:GetGUIDLow() return id end
    function p:GetName() return "Fixture" .. id end
    function p:GetLevel() return self.level or 20 end
    function p:GetXP() return self.xp or 5 end
    function p:IsAlive() return not self.dead end
    function p:IsInCombat() return self.combat or false end
    function p:GetGroup() return self.group end
    function p:InBattlegroundQueue() return self.queue or false end
    function p:GetMap() return {IsDungeon=function() return p.instance or false end} end
    function p:Whisper(command, _, target)
        assert(target == self, "strategy command must target its own bot")
        self.commands[#self.commands + 1] = command
    end
    function p:RegisterEvent(fn, delay, count) self.timers[#self.timers + 1] = { fn, delay, count } end
    players[p:GetName()] = p
    return p
end
dofile("lua/scripts/living_world.lua")
AI_MMO.chat_runtime={MAX_PLAYERS=3200,attending=function(p)return p.attention end}
dofile("lua/scripts/07_soul_progress.lua")
dofile("lua/scripts/playerbot_program.lua")
local bot = actor(1)
assert(AI_MMO.apply_playerbot_program(bot))
assert(requests[1].path == "/soul/program/current")
requests[1].callback(200, { non_combat_command = "nc +travel,+quest", combat_command = "co +flee", compiled_at = "fixture-v1", objective_kind = "level_up" })
assert(not AI_MMO.soul_progress.tasks[1], "dispatch alone must not confirm a goal")
assert(#bot.commands == 1 and bot.commands[1] == "nc +travel")
for i, state in ipairs({
    { non_combat_state = "travel", combat_state = "" },
    { non_combat_state = "travel,quest", combat_state = "" },
    { non_combat_state = "travel,quest", combat_state = "flee" },
}) do
    bot.timers[i][1](0, 0, 1, bot)
    assert(requests[i + 1].path == "/playerbot/strategy-state")
    requests[i + 1].callback(200, state)
end
assert(#bot.commands == 3 and bot.commands[2] == "nc +quest" and bot.commands[3] == "co +flee")
assert(AI_MMO.soul_progress.tasks[1].target==21, "verified native strategies must ground the goal")
local count = #requests
assert(AI_MMO.apply_playerbot_program(bot))
assert(#requests == count, "already acknowledged program was reapplied")
local second = actor(2)
assert(AI_MMO.apply_playerbot_program(second))
local request = requests[#requests]
for _, fn in ipairs(handlers[4]) do fn(4, second) end
local replacement = actor(2)
for _, fn in ipairs(handlers[3]) do fn(3, replacement) end
request.callback(200, { non_combat_command = "nc +travel" })
assert(#second.commands == 0 and #replacement.commands == 0, "stale program applied after relogin")
-- Preserve bounded exponential-retry coverage from the synchronous harness.
local unresponsive = actor(3)
AI_MMO.soul_progress.acknowledge(unresponsive,'level_up',0)
assert(AI_MMO.soul_progress.sample(unresponsive,901))
assert(AI_MMO.apply_playerbot_program(unresponsive))
requests[#requests].callback(200, { non_combat_command = "nc -new rpg,-pvp" })
for i, delay in ipairs({ 1000, 2000, 4000, 8000, 8000 }) do
    local timer = unresponsive.timers[i]
    assert(timer[2] == delay and timer[3] == 1, "retry backoff is not bounded")
    timer[1](0, delay, 1, unresponsive)
    requests[#requests].callback(200, { non_combat_state = "chat,new rpg,pvp", combat_state = "chat" })
end
assert(#unresponsive.commands == 5 and #unresponsive.timers == 5, "failed command left an unbounded retry")
assert(AI_MMO.soul_progress.tasks[3].state=='replan_failed', "unacknowledged plan must remain a failure")
assert(AI_MMO.apply_playerbot_program(unresponsive))
requests[#requests].callback(200, { non_combat_command = "nc -pvp", combat_command = "co +flee" })
assert(unresponsive.commands[6] == "nc -pvp", "disable command lost serialization")
unresponsive.timers[6][1](0, 1000, 1, unresponsive)
requests[#requests].callback(200, { non_combat_state = "chat", combat_state = "chat" })
assert(unresponsive.commands[7] == "co +flee", "acknowledged disable did not advance")
assert(unresponsive.timers[7][2] == 1000, "new command did not reset backoff")
-- The bot can change while a model response or native acknowledgement is in
-- flight. Exercise the real idle timer, HTTP callback and serial command path.
local realTime=os.time
os.time=function()return 40000 end
local R=AI_MMO.soul_progress
local function startRecovery(id)
    local p=actor(id)
    for _,fn in ipairs(handlers[3]) do fn(3,p) end
    R.window=40000;R.replans=0;R.nextReplan=0
    R.acknowledge(p,'level_up',0)
    p.timers[#p.timers][1](0,0,0,p)
    assert(requests[#requests].path=='/soul/program')
    assert(R.tasks[id].state=='replan_pending')
    return p,requests[#requests]
end
local response={non_combat_command='nc +travel,+quest',compiled_at='recovery',objective_kind='level_up'}
for i,change in ipairs({'combat','dead','group','queue','instance','attention','xp','level','quest','superseded','sampled_progress'}) do
    local p,req=startRecovery(20+i)
    if change=='xp' then p.xp=6
    elseif change=='level' then p.level=21
    elseif change=='quest' then R.rewards[20+i]=1
    elseif change=='superseded' then R.acknowledge(p,'rest_recover',40000)
    elseif change=='sampled_progress' then p.xp=6;R.sample(p,40001)
    else p[change]=true end
    req.callback(200,response)
    assert(#p.commands==0,'late replan displaced '..change)
    if change=='superseded' then assert(R.tasks[20+i].state=='untracked') end
end
local p,req=startRecovery(40)
req.callback(200,response)
assert(#p.commands==1,'unchanged pending recovery should dispatch')
p.timers[#p.timers][1](0,1000,1,p)
p.group=true
requests[#requests].callback(200,{non_combat_state='travel',combat_state=''})
assert(#p.commands==1 and R.tasks[40].state=='replan_failed','group joined between edits must stop the remainder')
local p,req=startRecovery(41)
req.callback(200,response)
for _,state in ipairs({'travel','travel,quest'}) do
    p.timers[#p.timers][1](0,1000,1,p)
    requests[#requests].callback(200,{non_combat_state=state,combat_state=''})
end
assert(#p.commands==2 and R.tasks[41].state=='active','current recovery must still reach native acknowledgement')
os.time=realTime
print("PASS: async application, serial acknowledgements, bounded retry/backoff, disable, self-target, relogin fencing")
print('PASS: recovery freshness for native progress, protection, superseding goals and each strategy edit')
