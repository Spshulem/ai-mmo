--[[
  Interrupt-driven goal/intent system.

  Each soul (creature) and adventurer-bot runs deterministically (mod-
  playerbots strategies for bots, scheduled movement + emote loops for
  stationary souls) UNTIL one of these interrupts fires:

    - attacked         (damage taken)
    - whispered        (player-initiated /w)
    - group_invite     (incoming party invite)
    - bag_full         (inventory full — periodic poll)
    - quest_done       (quest objective complete)
    - quest_chain      (quest turn-in available)
    - died             (death)
    - low_hp           (HP < 35%)
    - low_mana         (mana < 20%)
    - arrived          (reached intent destination — handled by deciders)
    - loot_drop        (notable loot)
    - level_up         (gained a level)
    - player_command   (player /w with explicit command)
    - schedule_due     (server-day boundary)

  When fired, sidecar /soul/checkin returns the soul's next intent. We
  store it; the deterministic engine resumes under the new intent.
--]]

-- This prototype persists intents but does not yet translate them back into
-- Playerbot commands, and its old event surface overlaps the production chat
-- bridge. Keep it explicitly disabled until that full round trip is wired.
if not AI_MMO.ENABLE_LEGACY_INTERRUPTS then
    print("[ai-mmo] soul_interrupts.lua disabled; Playerbots + soul program bridge own behavior")
    return
end

local AI_MMO_GUID_MIN = 5400000
local AI_MMO_ENTRY_MIN = 80000
local AI_MMO_ENTRY_MAX = 99999
local LOW_HP_THRESHOLD = 35
local LOW_MANA_THRESHOLD = 20
local INTERRUPT_COOLDOWN = 30  -- per-creature, prevent flood

local lastInterrupt = {} -- creature/character guid -> next-allowed timestamp

local function IsSoulCreature(creature)
    if not creature then return false end
    local guid = creature.GetDBTableGUIDLow and creature:GetDBTableGUIDLow()
    if not guid or guid < AI_MMO_GUID_MIN then return false end
    local entry = creature:GetEntry()
    return entry >= AI_MMO_ENTRY_MIN and entry <= AI_MMO_ENTRY_MAX
end

local function FireCheckin(unit, kind, ctx)
    if not unit then return end
    -- Resolve guid for cooldown tracking
    local key = (unit.GetGUIDLow and unit:GetGUIDLow()) or 0
    local now = os.time()
    if lastInterrupt[key] and lastInterrupt[key] > now then return end
    lastInterrupt[key] = now + INTERRUPT_COOLDOWN

    local body = {
        interrupt = kind,
        interrupt_context = ctx or "",
    }
    -- Identify by creature_guid for souls, character_guid for bots.
    if unit.GetDBTableGUIDLow then
        body.creature_guid = unit:GetDBTableGUIDLow()
    end
    if unit.GetGUIDLow then
        body.character_guid = unit:GetGUIDLow()
    end
    if unit.GetLevel then body.level = unit:GetLevel() end
    if unit.GetHealthPct then body.hp_pct = unit:GetHealthPct() end
    if unit.GetPowerPct then
        local mp = unit:GetPowerPct(0)  -- POWER_MANA = 0
        if mp and mp > 0 then body.mana_pct = mp end
    end

    AI_MMO.sidecar_post("/soul/checkin", body)
end

-- Periodic poll for low-HP / bag-full / arrived / etc. (cheaper than
-- hooking every damage event).
local function PeriodicPoll()
    local players = GetPlayersInWorld and GetPlayersInWorld()
    if not players then return end
    for _, p in ipairs(players) do
        if p and p:IsInWorld() then
            local hp = p:GetHealthPct() or 100
            if hp < LOW_HP_THRESHOLD then
                FireCheckin(p, "low_hp", "HP at " .. math.floor(hp) .. "%")
            end
            local mp = p.GetPowerPct and p:GetPowerPct(0) or 100
            if mp < LOW_MANA_THRESHOLD and mp > 0 then
                FireCheckin(p, "low_mana", "mana at " .. math.floor(mp) .. "%")
            end
            -- Bag-full check would need to iterate inventory; skipped for MVP
            -- to keep the tick light. Add later if useful.
        end
    end
end
CreateLuaEvent(PeriodicPoll, 30000, 0)

-- Player-side interrupt hooks (Eluna events)
RegisterPlayerEvent(8, function(_event, killer, killed)  -- killed by creature
    if not killed then return end
    FireCheckin(killed, "died", "killed by " .. ((killer and killer:GetName()) or "something"))
end)

RegisterPlayerEvent(13, function(_event, player, _oldLevel)  -- level up
    if not player then return end
    FireCheckin(player, "level_up", "now level " .. (player:GetLevel() or "?"))
end)

RegisterPlayerEvent(12, function(_event, player, quest)  -- quest complete
    if not player then return end
    local label = type(quest) == "number" and ("quest #" .. quest) or "a quest"
    FireCheckin(player, "quest_done", label)
end)

-- Whisper TO a bot/soul fires the checkin on the receiver.
RegisterPlayerEvent(33, function(_event, sender, msg, _type, _lang, receiver)
    if not receiver then return end
    FireCheckin(receiver, "whispered",
        ((sender and sender:GetName()) or "someone") .. ' said: "' .. (msg or "") .. '"')
end)

-- Group invite hook is fork-specific (event id varies, args vary). Skip
-- for now — interrupt classifier still has plenty of triggers.

print("[ai-mmo] soul_interrupts.lua loaded; interrupts → /soul/checkin")
