-- Execute from the repository root with Lua 5.2; no server/network needed.
local handlers, sent = {}, {}
AI_MMO = {
    is_playerbot_session = function(p) return p.bot == true end,
    chat_runtime = {actor_kind = function(p) return p.bot and 'playerbot' or 'human' end},
    sidecar_post_async = function(_, body) sent[#sent + 1] = body; return true end,
}
function RegisterPlayerEvent(id, fn) handlers[id] = fn end
local function actor(id, instance, phase, distance)
    local p = { bot = true }
    function p:GetGUIDLow() return id end
    function p:GetName() return "Fixture" .. id end
    function p:IsInWorld() return true end
    function p:GetMapId() return 0 end
    function p:GetInstanceId() return instance end
    function p:GetPhaseMask() return phase end
    function p:GetX() return 0 end
    function p:GetY() return 0 end
    function p:GetLevel() return 20 end
    function p:GetDistance(other) return other.distance end
    function p:GetCreaturesInRange() return {} end
    p.distance = distance or 0
    return p
end
dofile("lua/scripts/soul_observe.lua")
assert(not handlers[55] and not handlers[20], "private group activity is observable")
local human = actor(1, 7, 1)
human.bot = false
function human:GetPlayersInRange()
    return { actor(2, 7, 1, 10), actor(3, 8, 1, 10), actor(4, 7, 2, 10), actor(5, 7, 1, 50) }
end
handlers[13](13, human, 19)
assert(#sent == 1 and #sent[1].witnesses.character_guids == 1)
assert(sent[1].witnesses.character_guids[1] == 2, "cross-instance, phase, or distant witness leaked")
assert(sent[1].witnesses.instance == 7 and sent[1].witnesses.phase == 1)
assert(sent[1].actor_kind == 'human', 'observer must preserve native actor classification')
local unavailable = actor(6, 7, 1)
unavailable.GetPlayersInRange = function() error("native API unavailable") end
handlers[13](13, unavailable, 19)
assert(sent[2].witnesses == nil, "missing native method guessed an audience")
assert(sent[2].actor_kind == 'playerbot', 'bot observation must not be classified as human')
print("PASS: native witness boundary, phase/instance/distance isolation, private group exclusion, missing API")
