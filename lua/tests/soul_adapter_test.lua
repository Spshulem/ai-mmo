-- Run: lua lua/tests/soul_adapter_test.lua   (from the repo root)
package.path = "lua/tests/?.lua;" .. package.path
local Stub = require("ale_stub")
dofile("lua/scripts/00_bootstrap.lua")
dofile("lua/scripts/01_soul_adapter.lua")

local function check(cond, msg) if not cond then error("FAIL: " .. msg, 2) end end
local function find_call(name)
    for _, c in ipairs(Stub.calls) do if c.name == name then return c end end
end

-- 1. hello goes out after 2 s, authenticated, with the owned features.
Stub.advance(2000)
Stub.advance(250)
check(Stub.pending("/adapter/v1/events") == 1, "hello sent")
local helloReq = Stub.http[1]
check(helloReq.headers.Authorization == "Bearer test-token", "bearer auth")
local helloBody = AI_MMO.adapter.json_decode(helloReq.body)
check(helloBody.core == "acore" and helloBody.events[1].kind == "adapter.hello", "hello body")
check(#helloBody.features == 15, "events carry the owned feature list")
check(table.concat(helloBody.events[1].features, ",") == "bot_chat,chatter,decide,economy,group,jobs,npc_chat,observe,population,presence,program,public_chat,social,trade,world_events", "features")

-- 2. config arrives in the events response; poll + snapshot timers start.
local human = Stub.player({ guid = 7, name = "Blah", level = 20, x = 100, y = 100, z = 50 })
local soul = Stub.creature({ spawn = 5400001, name = "Elsa", x = 110, y = 100, z = 50 })
local plain = Stub.creature({ spawn = 123, name = "Wolf", x = 105, y = 100, z = 50 })
human.nearby = { soul, plain }
Stub.respond("/adapter/v1/events", 200, '{"accepted":1,"rejected":0,"actions":[{"kind":"adapter.config","id":"a1","expires_at":1,"soul_creature_guids":[5400001],"poll_ms":500,"snapshot_ms":5000}]}')
check(AI_MMO.adapter.configured, "configured")
check(AI_MMO.adapter.soul_creatures[5400001] and not AI_MMO.adapter.soul_creatures[123], "soul registry")

-- 3. snapshot reports only soul creatures near humans.
Stub.advance(5000)
local snap
for _ = 1, 30 do
    for i, req in ipairs(Stub.http) do
        if req.url:sub(-7) == "/events" then
            local body = AI_MMO.adapter.json_decode(req.body)
            for _, ev in ipairs(body.events) do if ev.kind == "world.snapshot" then snap = ev end end
            table.remove(Stub.http, i)
            req.cb(200, '{"accepted":1,"rejected":0,"actions":[]}', {})
            break
        end
    end
    if snap then break end
    Stub.advance(250)
end
check(snap, "snapshot sent")
check(#snap.humans == 1 and snap.humans[1].name == "Blah", "snapshot humans")
check(#snap.creatures == 1 and snap.creatures[1].guid == 5400001 and snap.creatures[1].home_x == 110, "snapshot soul creatures only")

-- 4. polled actions execute; acked actions report results; delays are honoured.
while Stub.pending("/adapter/v1/poll") == 0 do Stub.advance(100) end
Stub.respond("/adapter/v1/poll", 200, [[{"actions":[
  {"kind":"unit.emote","id":"b1","expires_at":1,"unit":{"type":"creature","guid":5400001},"emote_id":11},
  {"kind":"unit.say","id":"b2","expires_at":1,"unit":{"type":"creature","guid":5400001},"text":"Hello ’there’","ack":true},
  {"kind":"unit.move","id":"b3","expires_at":1,"unit":{"type":"creature","guid":5400001},"mode":"follow","target":{"type":"player","guid":7},"dist":2.5},
  {"kind":"player.message","id":"b4","expires_at":1,"player":7,"text":"later","delay_ms":1000},
  {"kind":"unit.say","id":"b5","expires_at":1,"unit":{"type":"creature","guid":999},"text":"ghost","ack":true},
  {"kind":"bogus.kind","id":"b6","expires_at":1,"ack":true}
]}]])
check(find_call("emote").args[2] == 11, "emote executed")
local said = find_call("creature_say"); check(said and said.args[2] == "Hello 'there'", "curly quotes normalized: " .. tostring(said and said.args[2]))
local BS = string.char(92)
check(AI_MMO.adapter.json_decode('"a' .. BS .. 'u2019b' .. BS .. 'u0041"') == "a?bA", "unicode escapes")
check(find_call("follow").args[2] == "Blah" and find_call("follow").args[3] == 2.5, "follow target")
check(not find_call("broadcast"), "delayed action not yet run")
Stub.advance(1000)
check(find_call("broadcast").args[2] == "later", "delayed action ran")

local results = {}
local function collect(events) for _, ev in ipairs(events) do if ev.kind == "action.result" then results[ev.action_id] = ev end end end
collect(AI_MMO.adapter.outbox)
for _, req in ipairs(Stub.http) do if req.url:sub(-7) == "/events" then collect(AI_MMO.adapter.json_decode(req.body).events) end end
check(results.b2 and results.b2.ok == true, "ack ok")
check(results.b5 and results.b5.ok == false and results.b5.error == "target_unavailable", "ack missing target")
check(results.b6 and results.b6.error == "unsupported_action", "ack unsupported")
check(not results.b1, "unacked action reports nothing")

-- 5. engine hooks become events; observe for bots is left to the sidecar filter.
Stub.fire(13, human, 19)
local found
for _, ev in ipairs(AI_MMO.adapter.outbox) do if ev.kind == "player.level" then found = ev end end
check(found and found.old_level == 19 and found.player.guid == 7, "level event")

-- 6. a human /say becomes a player.chat event; bots are ignored.
local bot = Stub.player({ guid = 900, name = "Kaelen", bot = true })
Stub.fire(18, human, "hello there", 1, 0)
Stub.fire(18, bot, "bot line", 1, 0)
local says = {}
for _, ev in ipairs(AI_MMO.adapter.outbox) do if ev.kind == "player.chat" then says[#says + 1] = ev end end
check(#says == 1 and says[1].channel == "say" and says[1].text == "hello there", "say event from humans only")

-- 7. bot executors.
local function last(name) local f; for _, c in ipairs(Stub.calls) do if c.name == name then f = c end end return f end
bot.inRange = { human }
AI_MMO.adapter.executors["bot.whisper"]({ kind = "bot.whisper", bot = 900, to = 7, text = "psst" })
check(last("whisper").args[2] == "Blah" and last("whisper").args[3] == "psst", "bot whisper")
AI_MMO.adapter.executors["bot.channel"]({ kind = "bot.channel", bot = 900, channel = "lfg", text = "LFG" })
check(last("channel").args[2] == 26, "lfg channel id")
AI_MMO.adapter.executors["bot.strategy"]({ kind = "bot.strategy", bot = 900, acore_commands = { "nc +rpg", "co +flee" } })
check(last("self_whisper").args[3] == "co +flee" and last("self_whisper").args[2] == "Kaelen", "strategy self-whisper")

-- 8. a bot /say near a human is held back (hook returns false) and our re-say is not.
local realRandom = math.random
math.random = function() return 0 end
local held = Stub.fire(18, bot, "native line", 1, 0)
check(held == false, "bot say held back")
local chatOut
for _, ev in ipairs(AI_MMO.adapter.outbox) do if ev.kind == "bot.chat_out" then chatOut = ev end end
check(chatOut and chatOut.text == "native line", "bot.chat_out emitted")
AI_MMO.adapter.executors["bot.say"]({ kind = "bot.say", bot = 900, text = "soul line" })
check(Stub.fire(18, bot, "soul line", 1, 0) == nil, "synthetic re-say passes through")
math.random = realRandom

-- 9. whisper to a bot carries group context when the group library is loaded.
AI_MMO.playerbot_group = {
    is_synthetic = function() return false end,
    snapshot = function() return { grouped = false, member_count = 0 } end,
}
Stub.fire(19, human, "inv please", 7, 0, bot)
local whisper
for _, ev in ipairs(AI_MMO.adapter.outbox) do if ev.kind == "player.chat" and ev.channel == "whisper" then whisper = ev end end
check(whisper and whisper.target.guid == 900 and whisper.group_context.grouped == false, "whisper event with group context")

-- 10. economy: debits refuse when short, .shop is swallowed and forwarded.
human.GetCoinage = function() return 500 end
human.ModifyMoney = function(_, d) Stub.calls[#Stub.calls + 1] = { name = "money", args = { d } } end
AI_MMO.adapter.outbox = {}
AI_MMO.adapter.executors["player.money"]({ kind = "player.money", player = 7, delta_copper = -1000 })
local okShort, errShort, dataShort = AI_MMO.adapter.executors["player.money"]({ kind = "player.money", player = 7, delta_copper = -1000 })
check(okShort == false and errShort == "insufficient_funds" and dataShort.coinage == 500, "insufficient funds")
AI_MMO.adapter.executors["player.money"]({ kind = "player.money", player = 7, delta_copper = -200 })
check(last("money").args[1] == -200, "debit applied")
check(Stub.fire(42, human, ".shop list properties") == false, "shop command swallowed")
check(Stub.fire(42, human, ".gm on") == nil, "other commands untouched")
local cmd
for _, ev in ipairs(AI_MMO.adapter.outbox) do if ev.kind == "player.command" then cmd = ev end end
check(cmd and cmd.text == ".shop list properties", "player.command emitted")

print("soul adapter lua harness: ok")
