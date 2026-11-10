--[[
  Push player login/logout events to the sidecar so it knows when the world
  is empty and can suppress idle work like the reflection cron.

  Cost discipline: when zero players are online, the sidecar pauses
  outbound LLM cron jobs entirely.
--]]

-- The unified soul adapter (01_soul_adapter.lua) owns this feature when enabled.
if AI_MMO.adapter_owns("presence") then return end

-- Eluna PLAYER_EVENT_ON_LOGIN = 3
RegisterPlayerEvent(3, function(_event, player)
    if not player or AI_MMO.is_playerbot_session(player) then return end
    AI_MMO.sidecar_post_async("/world/players/login", {}, nil, function() end)
end)

-- Eluna PLAYER_EVENT_ON_LOGOUT = 4
RegisterPlayerEvent(4, function(_event, player)
    if not player or AI_MMO.is_playerbot_session(player) then return end
    AI_MMO.sidecar_post_async("/world/players/logout", {}, nil, function() end)
end)

print("[ai-mmo] world_presence.lua loaded; human player count → sidecar")
