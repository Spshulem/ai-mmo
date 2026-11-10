-- Run: lua lua/tests/soul_adapter_v2_test.lua   (from the repo root)
-- Protocol v2 on the 3.3.5 adapter: identity, sessions, witnesses, observe,
-- and fenced leases (fences, tombstones, exactly one terminal, expiry).
package.path = "lua/tests/?.lua;" .. package.path
local Stub = require("ale_stub")
dofile("lua/scripts/00_bootstrap.lua")
dofile("lua/scripts/01_soul_adapter.lua")
dofile("lua/scripts/01_soul_adapter_v2.lua")

local function check(cond, msg) if not cond then error("FAIL: " .. msg, 2) end end
local A = AI_MMO.adapter
local NOW0 = 1700000000000
A.now_ms = function() return NOW0 + Stub.clock end

local function events(kind)
    local out = {}
    for _, ev in ipairs(A.outbox) do if ev.kind == kind then out[#out + 1] = ev end end
    return out
end
local function clear() A.outbox = {} end
local seq = 0
-- Deterministic uuids so the emitted events also satisfy the sidecar schema.
local uuids, nuuid = {}, 0
function U(name)
    if not uuids[name] then nuuid = nuuid + 1 uuids[name] = string.format("10000000-0000-4000-8000-%012d", nuuid) end
    return uuids[name]
end
local function act(action)
    seq = seq + 1
    action.id = action.id or string.format("20000000-0000-4000-8000-%012d", seq)
    action.ack = true
    A.run_action(action)
    for i = #A.outbox, 1, -1 do
        local ev = A.outbox[i]
        if ev.kind == "action.result" and ev.action_id == action.id then return ev end
    end
    error("no result for " .. action.id)
end
local function updates(id)
    local out = {}
    for _, ev in ipairs(A.outbox) do if ev.kind == "lease.update" and ev.lease_id == id then out[#out + 1] = ev end end
    return out
end
local function terminals(id)
    local n = 0
    for _, ev in ipairs(updates(id)) do if ev.terminal then n = n + 1 end end
    return n
end

-- 1. hello carries boot_id + protocol 2; config fills the cohort.
check(#A.boot_id == 36 and A.boot_id:find("^%x%x%x%x%x%x%x%x%-%x%x%x%x%-4%x%x%x%-[89ab]%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$"), "boot id is a v4 uuid")
Stub.advance(2250)
local hello = A.json_decode(Stub.http[1].body).events[1]
check(hello.kind == "adapter.hello" and hello.protocol == 2 and hello.boot_id == A.boot_id, "hello identity")
Stub.respond("/adapter/v1/events", 200, '{"actions":[{"kind":"adapter.config","id":"c1","expires_at":1,"soul_creature_guids":[5400001],"poll_ms":500,"snapshot_ms":5000,"cohort_guids":[900]}]}')
check(A.cohort[900] and not A.cohort[7], "cohort configured")

-- 2. logins count generations; sessions report them; refs carry generation + team.
local human = Stub.player({ guid = 7, name = "Blah", level = 20, x = 100, y = 100, z = 50, team = 1, xp = 300 })
local bot = Stub.player({ guid = 900, name = "Kaelen", bot = true, level = 12, x = 105, y = 100, z = 50 })
local farBot = Stub.player({ guid = 901, name = "Far", bot = true, x = 300, y = 100, z = 50 })
local phasedBot = Stub.player({ guid = 902, name = "Phased", bot = true, x = 101, y = 100, z = 50, phase = 2 })
local soul = Stub.creature({ spawn = 5400001, name = "Elsa", x = 110, y = 100, z = 50 })
local wolf = Stub.creature({ spawn = 123, name = "Wolf", x = 101, y = 100, z = 50 })
human.inRange = { bot, farBot, phasedBot, human }
human.nearby = { soul, wolf }
clear()
Stub.fire(3, human)
Stub.fire(3, bot)
Stub.fire(4, bot)
Stub.fire(3, bot)
local login = events("player.login")[1]
check(login.player.generation == 1 and login.player.team == 1, "login ref has generation and team")
local sessions = events("actor.session")
check(#sessions == 4, "a session per login/logout")
check(sessions[1].online and sessions[1].native_generation == 0, "human has no native generation")
check(sessions[3].online == false and sessions[3].generation == 1, "logout session")
check(sessions[4].generation == 2 and sessions[4].native_generation == 2, "relogin bumps generations")

-- 3. cohort bodies report a session every 5 s.
clear()
Stub.advance(5000)
local periodic = events("actor.session")
check(#periodic >= 1 and periodic[1].player.guid == 900 and periodic[1].generation == 2, "cohort session heartbeat")

-- 4. kill/level/quest events carry witnesses (bots <= 40 yd, same phase; soul creatures).
clear()
Stub.fire(7, human, wolf)
Stub.fire(13, human, 19)
Stub.fire(54, human, 42)
local kill = events("player.kill_creature")[1]
check(kill.witnesses and #kill.witnesses.character_guids == 1 and kill.witnesses.character_guids[1] == 900, "bot witnesses: near, same phase only")
check(#kill.witnesses.creature_guids == 1 and kill.witnesses.creature_guids[1] == 5400001, "soul creature witnesses only")
check(kill.witnesses.phase == 1 and kill.witnesses.captured_at_ms == A.now_ms(), "witness scope")
check(events("player.level")[1].witnesses, "level witnesses")
local quest = events("player.quest_complete")[1]
check(quest.level == 20 and quest.xp == 300 and quest.witnesses, "quest level/xp/witnesses")
-- A non-cohort bot's kill is not witnessed; a cohort bot's is.
farBot.inRange = {}
clear()
Stub.fire(7, farBot, wolf)
Stub.fire(7, bot, wolf)
local k = events("player.kill_creature")
check(k[1].witnesses == nil and k[2].witnesses ~= nil, "witnesses for humans and cohort only")
local encoded = AI_MMO.json_encode(k[2])
check(encoded:find('"character_guids":%[%]'), "empty witness lists encode as arrays")

-- 5. observe: body reader, unknown reader, stale generation, offline.
clear()
local r = act({ kind = "soul.observe", guid = 900, generation = 2, kinds = { "body" } })
check(r.ok and r.data.body.level == 12 and r.data.body.observed_at_ms == A.now_ms(), "body observed")
check(r.data.body.snapshot == "body|map=0|instance=0|phase=1|alive=1|level=12", "canonical body snapshot")
check(r.data.body.alive == true and r.data.body.team == 0 and r.data.body.in_group == false, "body fields")
check(act({ kind = "soul.observe", guid = 900, generation = 2, kinds = { "body", "nope" } }).error == "unknown_reader", "unknown reader")
check(act({ kind = "soul.observe", guid = 900, generation = 1, kinds = { "body" } }).error == "stale_generation", "stale generation")
check(act({ kind = "soul.observe", guid = 4242, generation = 1, kinds = { "body" } }).error == "actor_unavailable", "not in world")

-- 6. lease fences.
local function fence(over)
    local f = { boot_id = A.boot_id, guid = 900, generation = 2, native_generation = 2, expires_at_ms = A.now_ms() + 10000 }
    for key, v in pairs(over or {}) do f[key] = v end
    return f
end
local function start(id, over, params)
    return act({ kind = "soul.lease.start", lease_id = id, adapter = "wait", fence = fence(over), params = params or { ms = 1000 } })
end
check(start(U("L-boot"), { boot_id = "00000000-0000-4000-8000-000000000000" }).error == "stale_boot", "stale boot")
check(start(U("L-gen"), { generation = 1 }).error == "stale_generation", "stale generation fence")
check(start(U("L-native"), { native_generation = 1 }).error == "stale_generation", "stale native generation")
check(start(U("L-away"), { guid = 4242 }).error == "actor_unavailable", "absent body")
check(start(U("L-snap"), { snapshot = "body|map=1|instance=0|phase=1|alive=1|level=12" }).error == "snapshot_mismatch", "snapshot mismatch")
check(start(U("L-exp"), { expires_at_ms = A.now_ms() }).error == "expired", "expired fence")
check(act({ kind = "soul.lease.start", lease_id = U("L-x"), adapter = "nope", fence = fence() }).error == "unknown_adapter", "unknown adapter")
-- Every attempted id is tombstoned for the boot.
check(start(U("L-gen")).error == "duplicate_lease", "rejected ids stay tombstoned")

-- 7. admitted lease: steps, wrong phase, completion, exactly one terminal.
clear()
local startedAt = A.now_ms()
local ok = start(U("L-1"), { snapshot = r.data.body.snapshot }, { ms = 1000 })
check(ok.ok and ok.data.admitted == true and ok.data.phase == "waiting", "admitted")
check(start(U("L-1")).error == "duplicate_lease", "duplicate lease")
local step = act({ kind = "soul.lease.step", lease_id = U("L-1"), step = "extend", params = { ms = 500 }, expires_at_ms = A.now_ms() + 1000 })
check(step.ok and step.data.done_at_ms == startedAt + 1500 and step.data.phase == "waiting", "extend step")
check(act({ kind = "soul.lease.step", lease_id = U("L-1"), step = "dispatch", expires_at_ms = A.now_ms() + 1000 }).error == "unknown_step", "unknown step")
check(act({ kind = "soul.lease.step", lease_id = U("L-1"), step = "extend", expires_at_ms = A.now_ms() - 1 }).error == "expired", "expired step")
Stub.advance(1000)
check(terminals(U("L-1")) == 0, "still waiting after 1 s")
Stub.advance(750)
check(terminals(U("L-1")) == 1, "completed once")
local done = updates(U("L-1"))[#updates(U("L-1"))]
check(done.phase == "completed" and done.generation == 2 and done.receipt.waited_ms >= 1500, "completion receipt")
check(AI_MMO.json_encode(done):find('"terminal":true'), "terminal encodes")
Stub.advance(2000)
check(terminals(U("L-1")) == 1, "no second terminal")
check(act({ kind = "soul.lease.step", lease_id = U("L-1"), step = "extend", expires_at_ms = A.now_ms() + 1000 }).error == "lease_terminal", "steps after terminal")
check(act({ kind = "soul.lease.cancel", lease_id = U("L-1"), reason = "late" }).ok, "cancel after terminal is idempotent")
check(terminals(U("L-1")) == 1, "late cancel emits nothing")

-- 8. cancel: native cancel once, one terminal; cancel-before-start tombstones.
clear()
local cancelled = 0
A.register_lease_adapter("probe", {
    reader = "body",
    admit = function(_, params)
        if params.deny then return { admitted = false, native_reason = "busy" } end
        return { admitted = true, native_reason = "ok", phase = "running" }
    end,
    steps = { go = { phases = { "ready" }, run = function() return { ok = true } end } },
    poll = function(lease) if lease.state.boom then error("boom") end end,
    cancel = function() cancelled = cancelled + 1 end,
})
local function probe(id, params, over)
    return act({ kind = "soul.lease.start", lease_id = id, adapter = "probe", fence = fence(over), params = params or {} })
end
check(probe(U("P-1")).ok, "probe admitted")
check(act({ kind = "soul.lease.step", lease_id = U("P-1"), step = "go", expires_at_ms = A.now_ms() + 1000 }).error == "wrong_phase", "wrong phase")
check(act({ kind = "soul.lease.cancel", lease_id = U("P-1"), reason = "changed mind" }).ok, "cancel ok")
check(act({ kind = "soul.lease.cancel", lease_id = U("P-1"), reason = "again" }).ok, "cancel twice ok")
check(cancelled == 1 and terminals(U("P-1")) == 1 and updates(U("P-1"))[1].phase == "cancelled", "one native cancel, one terminal")
check(act({ kind = "soul.lease.cancel", lease_id = U("P-early"), reason = "x" }).ok, "cancel unknown")
check(probe(U("P-early")).error == "duplicate_lease", "cancel before start tombstones")

-- 9. native denial: native_denied + one denied terminal after the result.
clear()
local denied = probe(U("P-deny"), { deny = true })
check(denied.error == "native_denied" and denied.data.native_reason == "busy", "native denied")
local order = {}
for _, ev in ipairs(A.outbox) do order[#order + 1] = ev.kind end
check(table.concat(order, ",") == "action.result,lease.update", "result precedes the denied terminal")
check(updates(U("P-deny"))[1].phase == "denied" and terminals(U("P-deny")) == 1, "denied terminal")

-- 10. expiry: a lease past expires_at_ms + grace expires once, with native cancel.
clear()
cancelled = 0
check(probe(U("P-exp"), {}, { expires_at_ms = A.now_ms() + 1000 }).ok, "short lease admitted")
Stub.advance(5500)
check(terminals(U("P-exp")) == 0, "grace not yet over")
Stub.advance(750)
check(terminals(U("P-exp")) == 1 and updates(U("P-exp"))[1].phase == "expired" and cancelled == 1, "expired once")
Stub.advance(2000)
check(terminals(U("P-exp")) == 1, "expiry once")

-- 11. revocation on logout / relog; poll errors fail the lease.
clear()
cancelled = 0
check(probe(U("P-rev")).ok, "lease for relog")
Stub.fire(4, bot)
Stub.fire(3, bot)
Stub.advance(250)
check(terminals(U("P-rev")) == 1 and updates(U("P-rev"))[1].phase == "revoked" and updates(U("P-rev"))[1].reason == "stale_generation", "relog revokes")
check(cancelled == 1, "revocation cancels natively")
check(probe(U("P-boom"), {}, { generation = 3, native_generation = 3 }).ok, "lease for poll error")
A.v2.leases[U("P-boom")].state.boom = true
Stub.advance(250)
check(terminals(U("P-boom")) == 1 and updates(U("P-boom"))[1].phase == "failed", "poll error fails the lease")
check(A.v2.active == 0, "no active leases left")

print("soul adapter v2 lua harness: ok")
