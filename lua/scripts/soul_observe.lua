--[[
  Soul observation — when the player does something nearby (kills a mob,
  enters combat, levels, dies, or reaches quest milestones), nearby
  stationary souls and mapped Playerbots notice and remember it.
  The next time the player talks to one of them, the soul can reference
  what they saw.

  Throttled to once per player per 10 seconds so a long combat session
  doesn't spam memory rows. We could aggregate ("killed 5 wolves") later;
  for MVP, the freshest event in the cooldown window wins.
--]]

local AI_MMO_GUID_MIN = 5400000
local AI_MMO_ENTRY_MIN = 80000
local AI_MMO_ENTRY_MAX = 99999

local OBSERVE_COOLDOWN = 10 -- seconds per player
local lastObserve = {}      -- player_guid:event_kind -> next-allowed timestamp
-- Fixed-cardinality, boot-local counters. Never log request bodies, raw native
-- errors, names, addresses or credentials; observation failures are not retried.
local delivery={started_ms=os.time()*1000,attempted=0,succeeded=0,local_backpressure=0,
    timeout=0,http_request_unavailable=0,internal_token_unavailable=0,http_error=0,transport_error=0,
    no_witnesses=0,witness_unavailable=0}
AI_MMO.observation_delivery=delivery
local nextFailureLog=0
local allowedFailure={local_backpressure=true,timeout=true,http_request_unavailable=true,internal_token_unavailable=true}
local function recordDelivery(status,headers)
    status=tonumber(status) or 0
    if status>=200 and status<300 then delivery.succeeded=delivery.succeeded+1;return end
    local errorKind=type(headers)=='table' and headers.error or nil
    local reason=allowedFailure[errorKind] and errorKind or (status>0 and 'http_error' or 'transport_error')
    delivery[reason]=delivery[reason]+1
    local now=os.time()
    if now<nextFailureLog then return end
    nextFailureLog=now+30
    print(string.format('[ai-mmo] observation_delivery started_ms=%d attempted=%d succeeded=%d backpressure=%d timeout=%d http_unavailable=%d token_unavailable=%d http_error=%d transport_error=%d no_witnesses=%d witness_unavailable=%d',
        delivery.started_ms,delivery.attempted,delivery.succeeded,delivery.local_backpressure,delivery.timeout,
        delivery.http_request_unavailable,delivery.internal_token_unavailable,delivery.http_error,delivery.transport_error,
        delivery.no_witnesses,delivery.witness_unavailable))
end

local function WitnessSnapshot(player)
    local ok, result = pcall(function()
        local instance, phase = player:GetInstanceId(), player:GetPhaseMask()
        local characters, creatures = {}, {}
        local function visible(unit)
            return unit:IsInWorld() and unit:GetMapId() == player:GetMapId()
                and unit:GetInstanceId() == instance
                and bit32.band(unit:GetPhaseMask(), phase) ~= 0
                and player:GetDistance(unit) <= 40
        end
        for _, unit in ipairs(player:GetPlayersInRange(40) or {}) do
            if #characters >= 20 then break end
            if visible(unit) and AI_MMO.is_playerbot_session(unit) then
                characters[#characters + 1] = unit:GetGUIDLow()
            end
        end
        for _, unit in ipairs(player:GetCreaturesInRange(40) or {}) do
            if #creatures >= 20 then break end
            if visible(unit) and unit:GetDBTableGUIDLow() >= AI_MMO_GUID_MIN then
                creatures[#creatures + 1] = unit:GetDBTableGUIDLow()
            end
        end
        return { captured_at_ms = os.time() * 1000, instance = instance, phase = phase,
            character_guids = characters, creature_guids = creatures }
    end)
    -- Missing native visibility methods disable observation rather than
    -- falling back to map-only inference.
    return ok and result or nil
end

-- Animation IDs for visible reaction:
--   11 ONESHOT_LAUGH (witness cheers a kill)
--   13 ONESHOT_FLEE (witness reacts to player danger)
--   18 ONESHOT_SHY (witness sees something embarrassing)
--   24 ONESHOT_NO (head shake, witness disapproves)
--   25 ONESHOT_POINT
--   53 ONESHOT_USESTANDING

local function IsSoulCreature(creature)
    local guid = creature:GetDBTableGUIDLow()
    if not guid or guid < AI_MMO_GUID_MIN then return false end
    local entry = creature:GetEntry()
    return entry >= AI_MMO_ENTRY_MIN and entry <= AI_MMO_ENTRY_MAX
end

-- Make any nearby souls visibly react to what just happened (animation only).
-- Cheap, no LLM. Pairs nicely with the memory write that ObserveNearby does.
local function ReactNearby(player, animId)
    if not animId then return end
    local creatures = player:GetCreaturesInRange(40)
    if not creatures then return end
    for _, c in ipairs(creatures) do
        if IsSoulCreature(c) then
            pcall(function() c:HandleEmoteCommand(animId) end)
        end
    end
end

local function ObserveNearby(player, eventKind, observation, reactionAnim)
    if not player or not player:IsInWorld() then return end
    local pid = player:GetGUIDLow()
    local now = os.time()
    -- The pinned ALE binding can route global tostring through Player.__tostring;
    -- formatting the numeric GUID directly avoids that binding collision.
    local throttleKey = string.format("%u:%s", tonumber(pid) or 0, eventKind)
    if lastObserve[throttleKey] and lastObserve[throttleKey] > now then return end
    lastObserve[throttleKey] = now + OBSERVE_COOLDOWN

    -- Visible reaction first (cheap), memory write via sidecar after.
    if reactionAnim then ReactNearby(player, reactionAnim) end

    -- The server cannot notify anyone without native event-time witnesses.
    -- Avoid consuming shared HTTP capacity for its guaranteed no-op response.
    local witnesses=WitnessSnapshot(player)
    if not witnesses then delivery.witness_unavailable=delivery.witness_unavailable+1;return end
    if #witnesses.character_guids==0 and #witnesses.creature_guids==0 then
        delivery.no_witnesses=delivery.no_witnesses+1;return
    end
    local body = {
        player_guid = pid,
        player_name = player:GetName(),
        actor_kind = AI_MMO.chat_runtime.actor_kind(player),
        map = player:GetMapId(),
        x = player:GetX(),
        y = player:GetY(),
        event_kind = eventKind,
        observation = observation,
        witnesses = witnesses,
    }
    delivery.attempted=delivery.attempted+1
    local completed=false
    AI_MMO.sidecar_post_async("/soul/observe", body, nil, function(status,_,headers)
        if completed then return end;completed=true
        recordDelivery(status,headers)
    end)
end

local function CreatureDescription(c)
    if not c then return "an unseen foe" end
    local name = c:GetName() or "a foe"
    local lvl = c:GetLevel() or 0
    if lvl > 0 then return string.format("%s (level %d)", name, lvl) end
    return name
end

-- ON_PLAYER_KILL_CREATURE = 7
RegisterPlayerEvent(7, function(_event, killer, victim)
    if not killer or not victim then return end
    ObserveNearby(killer, "combat", "killed " .. CreatureDescription(victim) .. " in combat nearby", 11) -- LAUGH
end)

-- ON_PLAYER_ENTER_COMBAT = 33
RegisterPlayerEvent(33, function(_event, player, enemy)
    if not player then return end
    ObserveNearby(player, "combat", "entered combat with " .. CreatureDescription(enemy), 25)
end)

-- ON_PLAYER_LEVEL_CHANGED = 13
RegisterPlayerEvent(13, function(_event, player, _oldLevel)
    if not player then return end
    local newLevel = player:GetLevel()
    ObserveNearby(player, "level", "rose to level " .. newLevel, 25) -- POINT (impressed)
end)

-- ON_PLAYER_KILLED_BY_CREATURE = 8
RegisterPlayerEvent(8, function(_event, killer, killed)
    if not killed then return end
    local by = killer and CreatureDescription(killer) or "something"
    ObserveNearby(killed, "death", "fell in battle to " .. by, 13) -- FLEE (concern)
end)

-- ON_PLAYER_KILL_PLAYER = 6 (record the nearby victim's PvP death).
RegisterPlayerEvent(6, function(_event, killer, killed)
    if not killed then return end
    local by = killer and (killer:GetName() or "another player") or "another player"
    ObserveNearby(killed, "death", "fell in battle to " .. by, 13)
end)

-- ON_PLAYER_FIRST_LOGIN = 30 (player created character + entered world for first time)
RegisterPlayerEvent(30, function(_event, player)
    if not player then return end
    ObserveNearby(player, "first_login", "is new to these lands; their first day in the world", 25) -- POINT
end)

local function QuestLabel(quest)
    if type(quest) == "number" then return "quest #" .. quest end
    local questId = nil
    pcall(function() questId = quest:GetId() end)
    return questId and ("quest #" .. questId) or "a task"
end

-- ALE's pinned ON_PLAYER_COMPLETE_QUEST is 54 (12 is GIVE_XP).
RegisterPlayerEvent(54, function(_event, player, quest)
    if not player or not quest then return end
    ObserveNearby(player, "quest", "finished " .. QuestLabel(quest), 11) -- LAUGH (cheer)
end)

-- ON_PLAYER_QUEST_ACCEPT = 63
RegisterPlayerEvent(63, function(_event, player, quest)
    if not player or not quest then return end
    ObserveNearby(player, "quest", "accepted " .. QuestLabel(quest), 25)
end)

-- Invites and party chat are private, even when other souls stand nearby.
-- Future group observations must use an authoritative participant audience.
print("[ai-mmo] soul_observe.lua loaded; events: combat, level, death, first-login, quest")
