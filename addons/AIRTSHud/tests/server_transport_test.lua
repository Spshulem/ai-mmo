local scriptPath = debug.getinfo(1, "S").source:sub(2)
local testDir = scriptPath:match("(.*/)")
local repositoryRoot = testDir .. "../../../"

AI_MMO = {
    RTS_V2_ENABLED = true,
    RTS_RUNTIME_TOKEN = "test-token",
    RTS_SERVER_ID = "test-runtime",
    is_playerbot_session = function() return false end,
    sidecar_post_async = function() return true end,
}
RTS_V2_BRIDGE = nil
RTS_V2_RUNTIME = nil
RegisterServerEvent = function() end
RegisterPlayerEvent = function() end
CreateLuaEvent = function() end
GetPlayersInWorld = function() return {} end

local sent = {}
local player = {}
function player:GetGUIDLow() return 42 end
function player:IsInWorld() return true end
function player:SendAddonMessage(prefix, message, channel, target)
    sent[#sent + 1] = { prefix = prefix, message = message, channel = channel, target = target }
end

local fixture = assert(io.open(testDir .. "initial-solo-snapshot.txt", "rb"))
local snapshot = fixture:read("*a")
fixture:close()
snapshot = snapshot:gsub("[\r\n]+$", "")
assert(#snapshot == 1356, "real initial snapshot fixture must remain 1356 bytes")

dofile(repositoryRoot .. "lua/scripts/rts_bridge.lua")
local Bridge = assert(RTS_V2_BRIDGE)
local matchId = "11111111-1111-4111-8111-111111111111"
local ok = Bridge.Send(player, matchId, 1, "SNAPSHOT", snapshot)
assert(ok == true, "server bridge must send the complete initial snapshot")
assert(#sent > 1 and #sent <= 128, "snapshot must use between 2 and 128 bounded chunks")

local parts = {}
local expectedTotal = nil
local expectedChecksum = nil
local largestEnvelope = 0
for _, delivery in ipairs(sent) do
    assert(delivery.prefix == "AIMMO_RTS", "unexpected addon prefix")
    assert(#delivery.message <= 240, "encoded addon envelope exceeded 240 bytes")
    largestEnvelope = math.max(largestEnvelope, #delivery.message)
    local fields, start = {}, 1
    for _ = 1, 5 do
        local at = delivery.message:find("|", start, true)
        assert(at, "malformed server envelope")
        fields[#fields + 1] = delivery.message:sub(start, at - 1)
        start = at + 1
    end
    fields[#fields + 1] = delivery.message:sub(start)
    assert(tonumber(fields[1]) == 1, "unexpected protocol version")
    assert(Bridge.Unescape(fields[2]) == matchId, "unexpected match identity")
    assert(tonumber(fields[3]) == 1, "unexpected epoch")
    assert(Bridge.Unescape(fields[5]) == "SNAPSHOT_PART", "expected a snapshot chunk")
    local values = Bridge.DecodePairs(Bridge.Unescape(fields[6]))
    local index, total = tonumber(values.index), tonumber(values.total)
    assert(index and total and index >= 1 and index <= total and total <= 128, "invalid chunk metadata")
    expectedTotal = expectedTotal or total
    expectedChecksum = expectedChecksum or values.checksum
    assert(total == expectedTotal, "chunk totals must agree")
    assert(values.checksum == expectedChecksum, "chunk checksums must agree")
    assert(parts[index] == nil, "duplicate chunk index")
    parts[index] = values.data or ""
end

assert(expectedTotal == #sent, "all planned chunks must be delivered")
local reconstructed = table.concat(parts)
assert(reconstructed == snapshot, "chunk reconstruction must be byte-identical")

sent = {}
local oversized = Bridge.Send(player, matchId, 1, "SNAPSHOT", string.rep("%", 20000))
assert(oversized == false, "payloads requiring more than 128 chunks must fail closed")
assert(#sent == 0, "an unbounded payload must not be partially delivered")
print("AIRTSHud server transport tests: PASS (" .. #parts .. " chunks, max " .. largestEnvelope .. " bytes)")
