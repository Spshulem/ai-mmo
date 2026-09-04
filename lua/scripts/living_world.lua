-- Bounded asynchronous program transport. Delayed callbacks retain IDs and
-- generation tokens only; never retain Player userdata across an HTTP wait.
local GENERATION, INFLIGHT = {}, {}
local ACTIVE, MAX_ACTIVE = 0, 4
local ALLOWED = { ["/soul/program"] = true, ["/soul/program/current"] = true,
    ["/playerbot/strategy-state"] = true }

local function Invalidate(player)
    if not player then return end
    local guid = player:GetGUIDLow()
    GENERATION[guid] = (GENERATION[guid] or 0) + 1
end
RegisterPlayerEvent(3, function(_, player) Invalidate(player) end)
RegisterPlayerEvent(4, function(_, player) Invalidate(player) end)

function AI_MMO.with_playerbot_request(bot, path, body, callback)
    if not bot or not bot:IsInWorld() or not ALLOWED[path] then return false end
    local guid, name = bot:GetGUIDLow(), bot:GetName()
    if INFLIGHT[guid] or ACTIVE >= MAX_ACTIVE then return false end
    local generation, token, done = GENERATION[guid] or 0, {}, false
    INFLIGHT[guid], ACTIVE = token, ACTIVE + 1
    local function finish(status, response)
        if done then return end
        done = true
        ACTIVE = math.max(0, ACTIVE - 1)
        if INFLIGHT[guid] ~= token then return end
        INFLIGHT[guid] = nil
        if (GENERATION[guid] or 0) ~= generation then return end
        local fresh = GetPlayerByName(name)
        if not fresh or not fresh:IsInWorld() or fresh:GetGUIDLow() ~= guid then return end
        callback(fresh, (status >= 200 and status < 300) and response or nil)
    end
    local ok, queued = pcall(AI_MMO.sidecar_post_async, path, body, nil, finish)
    if not ok or not queued then finish(0, nil) end
    return ok and queued == true, done
end

print("[ai-mmo] living_world.lua loaded; bounded asynchronous program transport")
