local scriptPath = debug.getinfo(1, "S").source:sub(2)
local testDir = scriptPath:match("(.*/)")
local root = testDir .. "../"

AIRTSHud = {}
dofile(root .. "Layout.lua")
local fixtures = dofile(testDir .. "fixtures.lua")
local Layout = AIRTSHud.Layout

local function assertTrue(value, label)
    if not value then error(label or "assertion failed") end
end

for _, resolution in ipairs(fixtures.resolutions) do
    local scale = Layout.ComputeScale(resolution.width, resolution.height, 1)
    assertTrue(scale >= Layout.MIN_SCALE and scale <= Layout.MAX_SCALE,
        "scale out of bounds at " .. resolution.width .. "x" .. resolution.height)
    local safe = Layout.SafeRect(resolution.width, resolution.height)
    local x, y = Layout.ClampCenter(
        resolution.width * 2,
        resolution.height * 2,
        460 * scale,
        294 * scale,
        resolution.width,
        resolution.height
    )
    assertTrue(x <= safe.right and x >= safe.left, "x outside safe area")
    assertTrue(y <= safe.top and y >= safe.bottom, "y outside safe area")
end

local low = Layout.ComputeScale(640, 480, 0.5)
local high = Layout.ComputeScale(7680, 2160, 2)
assertTrue(low == Layout.MIN_SCALE, "minimum scale clamp")
assertTrue(high == Layout.MAX_SCALE, "maximum scale clamp")

assertTrue(not Layout.ShouldShowHud(true, "", false), "HUD hidden outside a match")
assertTrue(Layout.ShouldShowHud(true, "match-1", false), "HUD shown during a match")
assertTrue(not Layout.ShouldShowHud(false, "match-1", false), "disabled HUD remains hidden")
assertTrue(Layout.ShouldShowHud(true, "", true), "explicit preview can show outside a match")

print("AIRTSHud layout tests: PASS")
