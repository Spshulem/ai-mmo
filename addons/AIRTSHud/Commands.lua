AIRTSHud = AIRTSHud or {}
if type(AIRTSHud.Commands) ~= "table" then AIRTSHud.Commands = {} end

local Addon = AIRTSHud
local Commands = Addon.Commands

local function splitWords(text)
    local words = {}
    for word in string.gmatch(tostring(text or ""), "%S+") do table.insert(words, word) end
    return words
end

local function commandId()
    local stamp = time and time() or 0
    -- The server's idempotency ledger accepts RFC-4122-shaped UUIDs. Lua 5.1
    -- numbers are doubles, so build the 128 bits from bounded chunks instead
    -- of relying on a single 64-bit integer conversion.
    local sequence = (Addon.Protocol.clientSequence + 1) % 0x10000
    local a = (stamp + math.random(0, 0x7fffffff)) % 0x100000000
    local b = (sequence + math.random(0, 0xffff)) % 0x10000
    local c = math.random(0, 0x0fff)
    local d = math.random(0, 0x0fff)
    local e = math.random(0, 0xffff)
    local f = math.random(0, 0x7fffffff)
    return string.format("%08x-%04x-4%03x-%x%03x-%04x%08x",
        a, b, c, 8 + math.random(0, 3), d, e, f)
end

local function selectedIds()
    local selected = Addon.state.selected
    if not selected or not selected.id then return "" end
    return tostring(selected.id)
end

function Commands:SendIntent(intentType, values)
    values = values or {}
    values.type = intentType
    values.command_id = values.command_id or commandId()
    values.expected_version = Addon.state.stateVersion or 0
    local ok, err = Addon.Protocol:Send("COMMAND", Addon.Protocol.EncodePairs(values))
    if not ok then
        Addon:AddAlert("Unable to send RTS command: " .. tostring(err), "error")
    else
        Addon:AddAlert("Sent " .. intentType, "info")
    end
    return ok, err
end

function Commands:PromptAttack()
    Addon:Print("Use /airts attack <entity-id>, or select an enemy and press your Attack binding.")
end

function Commands:PromptMove()
    Addon:Print("Use /airts move <x> <y>; arena coordinates are clamped by the server.")
end

function Commands:Select(entityId)
    if not entityId or entityId == "" then
        Addon:AddAlert("Select requires an entity ID.", "warning")
        return
    end
    Addon.state.selected = { id = entityId, kind = "Entity" }
    Addon:Emit("STATE_CHANGED", Addon.state)
end

function Commands:Handle(text)
    local words = splitWords(text)
    local command = string.lower(words[1] or "help")
    if command == "show" then
        Addon.db.enabled = true
        Addon.UI:SetPreviewVisible(true)
    elseif command == "hide" then
        Addon.db.enabled = false
        Addon.UI:SetPreviewVisible(false)
    elseif command == "toggle" then
        self:Handle(Addon.UI:IsVisible() and "hide" or "show")
    elseif command == "reset" then
        Addon.db.point, Addon.db.relativePoint, Addon.db.x, Addon.db.y = "TOP", "TOP", 0, -42
        Addon.UI:RestorePosition()
        Addon.UI:ApplyScale()
    elseif command == "scale" then
        local scale = tonumber(words[2])
        if not scale then Addon:Print("Usage: /airts scale 0.75-1.35") return end
        Addon.db.scale = Addon.Layout.Clamp(scale, 0.75, 1.35)
        Addon.UI:ApplyScale()
    elseif command == "resync" then
        Addon.Protocol:RequestResync()
    elseif command == "select" then
        self:Select(words[2])
    elseif command == "group" then
        local group = tonumber(words[2])
        if not group or group < 1 or group > 5 then Addon:Print("Usage: /airts group 1-5") return end
        if selectedIds() == "" then Addon:Print("Select a unit first.") return end
        self:SendIntent("set_group", { group = group, entity_ids = selectedIds() })
    elseif command == "train" then
        if not words[2] or selectedIds() == "" then Addon:Print("Usage: select a building, then /airts train <unit>") return end
        self:SendIntent("train", { building_id = selectedIds(), unit_type = words[2] })
    elseif command == "build" then
        if not words[2] or not tonumber(words[3]) or not tonumber(words[4]) or selectedIds() == "" then
            Addon:Print("Usage: select a worker, then /airts build <kind> <x> <y>") return
        end
        self:SendIntent("build", {
            worker_id = selectedIds(), building_type = words[2], x = words[3], y = words[4],
        })
    elseif command == "upgrade" then
        if not words[2] or selectedIds() == "" then Addon:Print("Usage: select a building, then /airts upgrade <kind>") return end
        self:SendIntent("upgrade", { building_id = selectedIds(), upgrade_type = words[2] })
    elseif command == "attack" then
        if not words[2] or selectedIds() == "" then Addon:Print("Usage: select your unit, then /airts attack <enemy-entity-id>") return end
        self:SendIntent("attack", { target_id = words[2], entity_ids = selectedIds() })
    elseif command == "move" then
        if not tonumber(words[2]) or not tonumber(words[3]) or selectedIds() == "" then Addon:Print("Usage: select your unit, then /airts move <x> <y>") return end
        self:SendIntent("move", { entity_ids = selectedIds(), x = words[2], y = words[3] })
    elseif command == "stop" then
        if selectedIds() == "" then Addon:Print("Select a unit first.") return end
        self:SendIntent("stop", { entity_ids = selectedIds() })
    elseif command == "cancel" then
        if not words[2] then Addon:Print("Usage: /airts cancel <queue-id>") return end
        self:SendIntent("cancel", { queue_id = words[2] })
    elseif command == "surrender" then
        self:SendIntent("surrender", {})
    else
        Addon:Print("Commands: show, hide, toggle, reset, scale, resync, select, group, train, build, upgrade, attack, move, stop, cancel, surrender")
        Addon:Print("Server chat fallback: .rts solo 1 normal, .rts status, .rts units, .rts buildings, .rts surrender")
    end
end

SLASH_AIRTSHUD1 = "/airts"
SlashCmdList.AIRTSHUD = function(text) Commands:Handle(text) end

function AIRTSHUD_TOGGLE()
    if not Addon.db then return end
    Commands:Handle("toggle")
end

function AIRTSHUD_ATTACK()
    Commands:PromptAttack()
end

function AIRTSHUD_STOP() Commands:Handle("stop") end
function AIRTSHUD_GROUP1() Commands:Handle("group 1") end
function AIRTSHUD_GROUP2() Commands:Handle("group 2") end
function AIRTSHUD_GROUP3() Commands:Handle("group 3") end
function AIRTSHUD_GROUP4() Commands:Handle("group 4") end
function AIRTSHUD_GROUP5() Commands:Handle("group 5") end
