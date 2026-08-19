AIRTSHud = AIRTSHud or {}
if type(AIRTSHud.UI) ~= "table" then AIRTSHud.UI = {} end

local Addon = AIRTSHud
local UI = Addon.UI
local Layout = Addon.Layout

UI.previewVisible = false

local COLORS = {
    disconnected = { 0.55, 0.55, 0.55 },
    connecting = { 1.0, 0.72, 0.2 },
    connected = { 0.25, 0.9, 0.45 },
    recovering = { 0.3, 0.7, 1.0 },
    incompatible = { 1.0, 0.2, 0.2 },
}

local function backdrop(frame, alpha)
    frame:SetBackdrop({
        bgFile = "Interface\\Tooltips\\UI-Tooltip-Background",
        edgeFile = "Interface\\Tooltips\\UI-Tooltip-Border",
        tile = true,
        tileSize = 16,
        edgeSize = 12,
        insets = { left = 3, right = 3, top = 3, bottom = 3 },
    })
    frame:SetBackdropColor(0.025, 0.035, 0.055, alpha or 0.92)
    frame:SetBackdropBorderColor(0.22, 0.55, 0.75, 0.9)
end

local function font(parent, template, size)
    local label = parent:CreateFontString(nil, "OVERLAY", template or "GameFontNormal")
    if size and label.SetFont then
        local path, _, flags = label:GetFont()
        if path then label:SetFont(path, size, flags) end
    end
    return label
end

local function button(parent, text, width, handler)
    local control = CreateFrame("Button", nil, parent, "UIPanelButtonTemplate")
    control:SetWidth(width or 86)
    control:SetHeight(24)
    control:SetText(text)
    control:SetScript("OnClick", handler)
    return control
end

function UI:CreateResourcePanel(parent)
    local panel = CreateFrame("Frame", nil, parent)
    panel:SetPoint("TOPLEFT", parent, "TOPLEFT", 12, -30)
    panel:SetPoint("TOPRIGHT", parent, "TOPRIGHT", -12, -30)
    panel:SetHeight(22)

    panel.gold = font(panel, "GameFontHighlightSmall")
    panel.gold:SetPoint("LEFT", panel, "LEFT", 0, 0)
    panel.wood = font(panel, "GameFontHighlightSmall")
    panel.wood:SetPoint("LEFT", panel.gold, "RIGHT", 18, 0)
    panel.stone = font(panel, "GameFontHighlightSmall")
    panel.stone:SetPoint("LEFT", panel.wood, "RIGHT", 18, 0)
    panel.food = font(panel, "GameFontHighlightSmall")
    panel.food:SetPoint("RIGHT", panel, "RIGHT", 0, 0)
    return panel
end

function UI:CreateCommandPalette(parent)
    local panel = CreateFrame("Frame", nil, parent)
    panel:SetPoint("TOPLEFT", parent, "TOPLEFT", 12, -82)
    panel:SetPoint("TOPRIGHT", parent, "TOPRIGHT", -12, -82)
    panel:SetHeight(56)

    local definitions = {
        { "Worker", "train", "worker" },
        { "Grunt", "train", "grunt" },
        { "Archer", "train", "archer" },
        { "Catapult", "train", "catapult" },
        { "Barracks", "build", "barracks" },
        { "Lumber", "build", "lumber_mill" },
        { "Tower", "build", "tower" },
        { "Shrine", "build", "shrine" },
    }
    panel.buttons = {}
    for index, definition in ipairs(definitions) do
        local control = button(panel, definition[1], 82, function()
            local selected = Addon.state.selected
            if not selected or not selected.id then
                Addon:AddAlert("Select a worker or production building first.", "warning")
                return
            end
            if definition[2] == "train" then
                Addon.Commands:SendIntent("train", {
                    building_id = selected.id,
                    unit_type = definition[3],
                })
            else
                Addon.Commands:SendIntent("build", {
                    worker_id = selected.id,
                    building_type = definition[3],
                    x = (tonumber(selected.x) or 0) + 8,
                    y = tonumber(selected.y) or 0,
                })
            end
        end)
        local column = (index - 1) % 4
        local row = math.floor((index - 1) / 4)
        control:SetPoint("TOPLEFT", panel, "TOPLEFT", column * 86, -(row * 28))
        table.insert(panel.buttons, control)
    end
    return panel
end

function UI:CreateSelectionPanel(parent)
    local panel = CreateFrame("Frame", nil, parent)
    panel:SetPoint("TOPLEFT", parent, "BOTTOMLEFT", 0, -8)
    panel:SetWidth(210)
    panel:SetHeight(132)
    backdrop(panel, 0.9)

    panel.title = font(panel, "GameFontNormal")
    panel.title:SetPoint("TOPLEFT", panel, "TOPLEFT", 10, -10)
    panel.title:SetText("Selection")
    panel.detail = font(panel, "GameFontHighlightSmall")
    panel.detail:SetPoint("TOPLEFT", panel.title, "BOTTOMLEFT", 0, -7)
    panel.detail:SetPoint("RIGHT", panel, "RIGHT", -10, 0)
    panel.detail:SetJustifyH("LEFT")
    panel.detail:SetText("Nothing selected")

    panel.stop = button(panel, "Stop", 56, function() Addon.Commands:SendIntent("stop", {}) end)
    panel.stop:SetPoint("BOTTOMLEFT", panel, "BOTTOMLEFT", 10, 10)
    panel.attack = button(panel, "Attack", 62, function() Addon.Commands:PromptAttack() end)
    panel.attack:SetPoint("LEFT", panel.stop, "RIGHT", 5, 0)
    panel.move = button(panel, "Move", 56, function() Addon.Commands:PromptMove() end)
    panel.move:SetPoint("LEFT", panel.attack, "RIGHT", 5, 0)
    panel.next = button(panel, "Next", 56, function()
        local entities = {}
        for _, unit in ipairs(Addon.state.units or {}) do table.insert(entities, unit) end
        for _, building in ipairs(Addon.state.buildings or {}) do table.insert(entities, building) end
        if #entities == 0 then Addon:AddAlert("No controllable entities in the snapshot.", "warning") return end
        local current = Addon.state.selected and Addon.state.selected.id or nil
        local nextIndex = 1
        for index, entity in ipairs(entities) do
            if entity.id == current then nextIndex = (index % #entities) + 1 break end
        end
        Addon.state.selected = entities[nextIndex]
        Addon:Emit("STATE_CHANGED", Addon.state)
    end)
    panel.next:SetPoint("TOPRIGHT", panel, "TOPRIGHT", -8, -6)
    return panel
end

function UI:CreateQueuePanel(parent)
    local panel = CreateFrame("Frame", nil, parent)
    panel:SetPoint("TOPRIGHT", parent, "BOTTOMRIGHT", 0, -8)
    panel:SetWidth(230)
    panel:SetHeight(132)
    backdrop(panel, 0.9)
    panel.title = font(panel, "GameFontNormal")
    panel.title:SetPoint("TOPLEFT", panel, "TOPLEFT", 10, -10)
    panel.title:SetText("Production Queue")
    panel.lines = {}
    for index = 1, 4 do
        local label = font(panel, "GameFontHighlightSmall")
        label:SetPoint("TOPLEFT", panel, "TOPLEFT", 12, -28 - ((index - 1) * 20))
        label:SetPoint("RIGHT", panel, "RIGHT", -10, 0)
        label:SetJustifyH("LEFT")
        label:SetText("—")
        panel.lines[index] = label
    end
    return panel
end

function UI:CreateAlerts(parent)
    local panel = CreateFrame("Frame", nil, UIParent)
    panel:SetWidth(520)
    panel:SetHeight(100)
    panel:SetPoint("TOP", parent, "BOTTOM", 0, -150)
    panel.lines = {}
    for index = 1, Addon.MAX_ALERTS do
        local label = font(panel, "GameFontNormal")
        label:SetPoint("TOP", panel, "TOP", 0, -((index - 1) * 19))
        label:SetWidth(500)
        label:SetJustifyH("CENTER")
        panel.lines[index] = label
    end
    return panel
end

function UI:CreateEndPanel()
    local panel = CreateFrame("Frame", "AIRTSHudEndPanel", UIParent)
    panel:SetWidth(360)
    panel:SetHeight(180)
    panel:SetPoint("CENTER", UIParent, "CENTER", 0, 80)
    panel:SetFrameStrata("DIALOG")
    backdrop(panel, 0.97)
    panel:Hide()
    panel.title = font(panel, "GameFontNormalLarge")
    panel.title:SetPoint("TOP", panel, "TOP", 0, -32)
    panel.reason = font(panel, "GameFontHighlight")
    panel.reason:SetPoint("TOP", panel.title, "BOTTOM", 0, -18)
    panel.reason:SetWidth(320)
    panel.close = button(panel, "Close", 100, function() panel:Hide() end)
    panel.close:SetPoint("BOTTOM", panel, "BOTTOM", 0, 22)
    return panel
end

function UI:Create()
    if self.frame then return end
    local frame = CreateFrame("Frame", "AIRTSHudFrame", UIParent)
    frame:SetWidth(460)
    frame:SetHeight(154)
    frame:SetMovable(true)
    frame:EnableMouse(true)
    frame:RegisterForDrag("LeftButton")
    frame:SetClampedToScreen(true)
    frame:SetFrameStrata("MEDIUM")
    backdrop(frame)

    frame.title = font(frame, "GameFontNormal")
    frame.title:SetPoint("TOPLEFT", frame, "TOPLEFT", 12, -10)
    frame.title:SetText("AI MMO RTS")
    frame.connection = font(frame, "GameFontHighlightSmall")
    frame.connection:SetPoint("TOPRIGHT", frame, "TOPRIGHT", -12, -11)
    frame.timer = font(frame, "GameFontNormalLarge")
    frame.timer:SetPoint("TOP", frame, "TOP", 0, -8)
    frame.objective = font(frame, "GameFontHighlightSmall")
    frame.objective:SetPoint("TOPLEFT", frame, "TOPLEFT", 12, -56)
    frame.objective:SetPoint("TOPRIGHT", frame, "TOPRIGHT", -12, -56)
    frame.objective:SetJustifyH("CENTER")

    frame.resources = self:CreateResourcePanel(frame)
    frame.commands = self:CreateCommandPalette(frame)
    frame.selection = self:CreateSelectionPanel(frame)
    frame.queue = self:CreateQueuePanel(frame)
    frame.alerts = self:CreateAlerts(frame)
    frame.endPanel = self:CreateEndPanel()

    frame:SetScript("OnDragStart", function(control)
        if IsShiftKeyDown and IsShiftKeyDown() then control:StartMoving() end
    end)
    frame:SetScript("OnDragStop", function(control)
        control:StopMovingOrSizing()
        self:SavePosition()
        self:ClampToSafeArea()
    end)

    self.frame = frame
    self:RestorePosition()
    self:ApplyScale()
    self:Refresh(Addon.state)
end

function UI:SetPreviewVisible(visible)
    self.previewVisible = visible == true
    if self.frame then self:Refresh(Addon.state) end
end

function UI:IsVisible()
    return self.frame ~= nil and self.frame.IsShown ~= nil and self.frame:IsShown()
end

function UI:ApplyScale()
    if not self.frame or not Addon.db then return end
    local width = UIParent:GetWidth() or 1280
    local height = UIParent:GetHeight() or 720
    self.frame:SetScale(Layout.ComputeScale(width, height, Addon.db.scale))
    self:ClampToSafeArea()
end

function UI:ClampToSafeArea()
    if not self.frame then return end
    self.frame:SetClampedToScreen(true)
    local left, bottom, width, height = self.frame:GetRect()
    if not left or not bottom then return end
    local centerX = left + width / 2
    local centerY = bottom + height / 2
    local x, y = Layout.ClampCenter(centerX, centerY, width, height, UIParent:GetWidth(), UIParent:GetHeight())
    if math.abs(x - centerX) > 0.5 or math.abs(y - centerY) > 0.5 then
        self.frame:ClearAllPoints()
        self.frame:SetPoint("CENTER", UIParent, "BOTTOMLEFT", x, y)
        self:SavePosition()
    end
end

function UI:SavePosition()
    if not self.frame or not Addon.db then return end
    local point, _, relativePoint, x, y = self.frame:GetPoint(1)
    Addon.db.point = point or "TOP"
    Addon.db.relativePoint = relativePoint or "TOP"
    Addon.db.x = x or 0
    Addon.db.y = y or -42
end

function UI:RestorePosition()
    if not self.frame or not Addon.db then return end
    self.frame:ClearAllPoints()
    self.frame:SetPoint(Addon.db.point, UIParent, Addon.db.relativePoint, Addon.db.x, Addon.db.y)
end

local function formatTime(seconds)
    seconds = math.max(0, tonumber(seconds) or 0)
    return string.format("%02d:%02d", math.floor(seconds / 60), seconds % 60)
end

function UI:Refresh(state)
    if not self.frame then return end
    local frame = self.frame
    frame.resources.gold:SetText("|cffffd45cGold|r " .. tostring(state.gold or 0))
    frame.resources.wood:SetText("|cff78c878Wood|r " .. tostring(state.wood or 0))
    frame.resources.stone:SetText("|cffb0b7c3Stone|r " .. tostring(state.stone or 0))
    frame.resources.food:SetText("Food " .. tostring(state.foodUsed or 0) .. "/" .. tostring(state.foodCap or 0))
    frame.timer:SetText(formatTime(state.timer))
    frame.objective:SetText(state.objective or "")

    local status = state.connection or "disconnected"
    local color = COLORS[status] or COLORS.disconnected
    frame.connection:SetText(status)
    frame.connection:SetTextColor(color[1], color[2], color[3])

    local selected = state.selected
    if selected then
        frame.selection.detail:SetText(string.format("%s #%s\nHP %s/%s\nGroup %s",
            selected.kind or "Entity", selected.id or "?", selected.health or "?",
            selected.maxHealth or "?", selected.group or "—"))
    else
        frame.selection.detail:SetText("Nothing selected\nClick a unit or use /airts select <id>")
    end

    for index, label in ipairs(frame.queue.lines) do
        local entry = state.queues and state.queues[index]
        label:SetText(entry and (entry.label or tostring(entry)) or "—")
    end
    local visible = Layout.ShouldShowHud(
        Addon.db == nil or Addon.db.enabled ~= false,
        state.matchId,
        self.previewVisible
    )
    if visible then
        frame:Show()
        frame.alerts:Show()
    else
        frame:Hide()
        frame.alerts:Hide()
    end
end

function UI:RefreshAlerts()
    if not self.frame then return end
    for index, label in ipairs(self.frame.alerts.lines) do
        local alert = Addon.state.alerts[index]
        label:SetText(alert and alert.text or "")
        if alert and alert.severity == "error" then label:SetTextColor(1, 0.25, 0.25)
        elseif alert and alert.severity == "warning" then label:SetTextColor(1, 0.75, 0.2)
        elseif alert and alert.severity == "success" then label:SetTextColor(0.25, 1, 0.45)
        else label:SetTextColor(0.85, 0.9, 1) end
    end
end

function UI:ShowMatchEnd(values)
    if not self.frame then return end
    local panel = self.frame.endPanel
    local result = values.result or "completed"
    panel.title:SetText(string.upper(result))
    panel.reason:SetText(values.reason or "Match complete")
    panel:Show()
end

Addon:On("READY", function() UI:Create() end)
Addon:On("STATE_CHANGED", function(state) UI:Refresh(state) end)
Addon:On("CONNECTION_CHANGED", function() UI:Refresh(Addon.state) end)
Addon:On("ALERT", function() UI:RefreshAlerts() end)
Addon:On("MATCH_END", function(values) UI:ShowMatchEnd(values) end)
Addon:On("MATCH_START", function()
    UI.previewVisible = false
    if UI.frame and UI.frame.endPanel then UI.frame.endPanel:Hide() end
    UI:Refresh(Addon.state)
end)

local displayEvents = CreateFrame and CreateFrame("Frame") or nil
if displayEvents then
    displayEvents:RegisterEvent("DISPLAY_SIZE_CHANGED")
    displayEvents:RegisterEvent("UI_SCALE_CHANGED")
    displayEvents:SetScript("OnEvent", function() UI:ApplyScale() end)
end
