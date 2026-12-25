-- Run: lua lua/tests/soul_adapter_features_test.lua   (from the repo root)
-- A realm that keeps its own say/whisper/party/economy scripts narrows the
-- adapter with AI_MMO_ADAPTER_FEATURES; the adapter must then leave those hooks alone.
package.path = "lua/tests/?.lua;" .. package.path
local Stub = require("ale_stub")
Stub.env.AI_MMO_ADAPTER_FEATURES = "presence,world_events,npc_chat,chatter"
dofile("lua/scripts/00_bootstrap.lua")
dofile("lua/scripts/01_soul_adapter.lua")

local function check(cond, msg) if not cond then error("FAIL: " .. msg, 2) end end
local A = AI_MMO.adapter
check(table.concat(A.feature_list(), ",") == "chatter,npc_chat,presence,world_events", "narrowed features")

local human = Stub.player({ guid = 7, name = "Blah" })
local bot = Stub.player({ guid = 900, name = "Kaelen", bot = true })
bot.inRange = { human }
math.random = function() return 0 end

check(Stub.fire(18, bot, "native line", 1, 0) == nil, "bot say untouched without bot_chat")
Stub.fire(19, human, "hi", 7, 0, bot)
Stub.fire(20, human, "which way?", 1, 0, nil)
check(Stub.fire(42, human, ".shop") == nil, ".shop untouched without economy")
Stub.fire(18, human, "hello", 1, 0)

local kinds = {}
for _, ev in ipairs(A.outbox) do kinds[#kinds + 1] = ev.kind .. ":" .. tostring(ev.channel) end
check(table.concat(kinds, ",") == "player.chat:say", "only the say for npc_chat is reported: " .. table.concat(kinds, ","))
print("soul adapter feature harness: ok")
