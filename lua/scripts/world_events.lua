--[[
  Detect notable in-game events and post them to /world/event so they
  flow into soul chat as period-appropriate gossip.

  Currently fires on:
   - Elite/rare/world boss kills (creature.GetRank() > 0)
   - Player level milestones (10, 20, 30, 40, 50, 60, 70, 80)

  Soul chat (npc/talk) reads the last 24h of world_events into the
  prompt, so souls naturally pick up "I heard you slew Hogger" without
  any other plumbing.
--]]

-- The unified soul adapter (01_soul_adapter.lua) owns this feature when enabled.
if AI_MMO.adapter_owns("world_events") then return end

local function PostEvent(kind, description, player)
    local body = {
        kind = kind,
        description = description,
        actor_player_guid = player and player:GetGUIDLow() or nil,
        actor_player_name = player and player:GetName() or nil,
    }
    AI_MMO.sidecar_post_async("/world/event", body, nil, function() end)
end

-- ON_PLAYER_KILL_CREATURE = 7
RegisterPlayerEvent(7, function(_event, killer, victim)
    if not killer or not victim then return end
    local rank = victim.GetRank and victim:GetRank() or 0
    -- WoW creature ranks: 0=normal, 1=elite, 2=rare-elite, 3=world-boss, 4=rare
    if rank == 0 then return end
    local name = victim:GetName() or "an elite foe"
    local lvl = victim:GetLevel() or 0
    PostEvent(
        "elite_kill",
        string.format("slew %s%s", name, lvl > 0 and " (level " .. lvl .. ")" or ""),
        killer
    )
end)

-- ON_PLAYER_LEVEL_CHANGED = 13
local MILESTONES = { [10]=true, [20]=true, [30]=true, [40]=true, [50]=true,
                     [60]=true, [70]=true, [80]=true }
RegisterPlayerEvent(13, function(_event, player, _oldLevel)
    if not player then return end
    local lvl = player:GetLevel()
    if MILESTONES[lvl] then
        PostEvent("milestone", "reached level " .. lvl, player)
    end
end)

print("[ai-mmo] world_events.lua loaded; events: elite_kill, milestone")
