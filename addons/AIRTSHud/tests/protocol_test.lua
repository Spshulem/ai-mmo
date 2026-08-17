local scriptPath = debug.getinfo(1, "S").source:sub(2)
local testDir = scriptPath:match("(.*/)")
local root = testDir .. "../"

CreateFrame = nil
DEFAULT_CHAT_FRAME = nil
local sent = {}
SendAddonMessage = function(prefix, message, channel, target)
    table.insert(sent, { prefix = prefix, message = message, channel = channel, target = target })
end
UnitName = function() return "Tester" end
GetTime = function() return 100 end
time = function() return 100 end

dofile(root .. "Core.lua")
dofile(root .. "Layout.lua")
dofile(root .. "Protocol.lua")
local fixtures = dofile(testDir .. "fixtures.lua")
local Addon = AIRTSHud
local Protocol = Addon.Protocol

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error((label or "value") .. ": expected " .. tostring(expected) .. ", got " .. tostring(actual))
    end
end

local function reset()
    Addon:ResetMatch()
    Addon.state.connection = "disconnected"
    Protocol.pending = {}
    Protocol.chunks = {}
    Protocol.clientSequence = 0
    sent = {}
end

reset()
local welcome = fixtures.welcome
local welcomeMessage = Protocol.EncodeEnvelope(
    welcome.matchId,
    welcome.epoch,
    welcome.sequence,
    welcome.messageType,
    Protocol.EncodePairs(welcome.values)
)
local ok, err = Protocol:Receive(welcomeMessage)
assertEqual(ok, true, "welcome accepted")
assertEqual(err, nil, "welcome error")
assertEqual(Addon.state.matchId, "match-1", "match")
assertEqual(Addon.state.epoch, 3, "epoch")
assertEqual(Addon.state.connection, "connected", "connection")
assertEqual(#sent, 1, "welcome ack")

ok, err = Protocol:Receive(welcomeMessage)
assertEqual(ok, true, "duplicate accepted")
assertEqual(err, "duplicate", "duplicate result")
assertEqual(Addon.state.sequence, 1, "duplicate sequence")

local delta3 = Protocol.EncodeEnvelope("match-1", 3, 3, "DELTA", Protocol.EncodePairs(fixtures.deltas[2].values))
ok, err = Protocol:Receive(delta3)
assertEqual(ok, true, "reordered accepted")
assertEqual(err, "buffered", "reordered buffered")
assertEqual(Addon.state.sequence, 1, "buffer waits")

local delta2 = Protocol.EncodeEnvelope("match-1", 3, 2, "DELTA", Protocol.EncodePairs(fixtures.deltas[1].values))
ok, err = Protocol:Receive(delta2)
assertEqual(ok, true, "gap filled")
assertEqual(Addon.state.sequence, 3, "buffer replayed")
assertEqual(Addon.state.gold, 150, "latest delta")
assertEqual(Addon.state.wood, 50, "prior delta retained")

local stale = Protocol.EncodeEnvelope("match-1", 2, 4, "DELTA", Protocol.EncodePairs({ gold = 999 }))
ok, err = Protocol:Receive(stale)
assertEqual(ok, false, "stale epoch rejected")
assertEqual(err, "stale_epoch", "stale reason")
assertEqual(Addon.state.gold, 150, "stale did not mutate")

local other = Protocol.EncodeEnvelope("other-match", 3, 4, "DELTA", Protocol.EncodePairs({ gold = 999 }))
ok, err = Protocol:Receive(other)
assertEqual(ok, false, "wrong match rejected")
assertEqual(err, "wrong_match", "wrong match reason")

local incompatible = welcomeMessage:gsub("^1|", "2|")
ok, err = Protocol:Receive(incompatible)
assertEqual(ok, false, "mismatch rejected")
assertEqual(err, "protocol_mismatch", "mismatch reason")
assertEqual(Addon.state.connection, "incompatible", "mismatch state")

reset()
ok, err = Protocol:Receive(welcomeMessage)
assertEqual(ok, true, "terminal test welcome accepted")
local matchEnd = Protocol.EncodeEnvelope(
    "match-1",
    3,
    2,
    "MATCH_END",
    Protocol.EncodePairs({ result = "victory", reason = "Enemy town hall destroyed" })
)
ok, err = Protocol:Receive(matchEnd)
assertEqual(ok, true, "match end accepted")
assertEqual(Addon.state.matchId, "", "terminal match identity cleared after acknowledgement")
assertEqual(#sent, 2, "terminal message acknowledged before reset")

local nextWelcome = Protocol.EncodeEnvelope(
    "match-2",
    1,
    1,
    "WELCOME",
    Protocol.EncodePairs({ arena = "arena-2", team = "team_a" })
)
ok, err = Protocol:Receive(nextWelcome)
assertEqual(ok, true, "new match accepted after terminal reset")
assertEqual(Addon.state.matchId, "match-2", "new match identity")

reset()
local snapshotPayload = Protocol.EncodePairs({
    state_version = 7,
    gold = 777,
    wood = 333,
    stone = 111,
    food_used = 9,
    food_cap = 20,
    objective = string.rep("Hold the center. ", 20),
})
local parts = Protocol.Chunk("snapshot-7", snapshotPayload)
for index, part in ipairs(parts) do
    local message = Protocol.EncodeEnvelope("chunk-match", 1, index, "SNAPSHOT_PART", part)
    ok, err = Protocol:Receive(message)
    assertEqual(ok, true, "chunk " .. index)
end
assertEqual(Addon.state.gold, 777, "chunked gold")
assertEqual(Addon.state.foodCap, 20, "chunked food")
assertEqual(next(Protocol.chunks), nil, "chunk assembly removed")

local encodedPairs = Protocol.EncodePairs({ text = "wood=50; stone|25%", id = "a b" })
local decodedPairs = Protocol.DecodePairs(encodedPairs)
assertEqual(decodedPairs.text, "wood=50; stone|25%", "pair escaping")
assertEqual(decodedPairs.id, "a b", "space escaping")

print("AIRTSHud protocol tests: PASS")
