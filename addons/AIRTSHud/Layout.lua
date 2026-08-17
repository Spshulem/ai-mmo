AIRTSHud = AIRTSHud or {}
if type(AIRTSHud.Layout) ~= "table" then AIRTSHud.Layout = {} end

local Layout = AIRTSHud.Layout

Layout.REFERENCE_WIDTH = 1280
Layout.REFERENCE_HEIGHT = 720
Layout.MIN_SCALE = 0.75
Layout.MAX_SCALE = 1.35
Layout.SAFE_MARGIN = 24

function Layout.Clamp(value, minimum, maximum)
    if value < minimum then return minimum end
    if value > maximum then return maximum end
    return value
end

function Layout.ComputeScale(width, height, userScale)
    width = tonumber(width) or Layout.REFERENCE_WIDTH
    height = tonumber(height) or Layout.REFERENCE_HEIGHT
    userScale = tonumber(userScale) or 1
    local fit = math.min(width / Layout.REFERENCE_WIDTH, height / Layout.REFERENCE_HEIGHT)
    return Layout.Clamp(fit * userScale, Layout.MIN_SCALE, Layout.MAX_SCALE)
end

function Layout.SafeRect(width, height, margin)
    width = tonumber(width) or Layout.REFERENCE_WIDTH
    height = tonumber(height) or Layout.REFERENCE_HEIGHT
    margin = tonumber(margin) or Layout.SAFE_MARGIN
    return {
        left = margin,
        right = math.max(margin, width - margin),
        bottom = margin,
        top = math.max(margin, height - margin),
    }
end

function Layout.ClampCenter(x, y, frameWidth, frameHeight, screenWidth, screenHeight, margin)
    local safe = Layout.SafeRect(screenWidth, screenHeight, margin)
    local halfWidth = (tonumber(frameWidth) or 0) / 2
    local halfHeight = (tonumber(frameHeight) or 0) / 2
    return Layout.Clamp(tonumber(x) or 0, safe.left + halfWidth, safe.right - halfWidth),
           Layout.Clamp(tonumber(y) or 0, safe.bottom + halfHeight, safe.top - halfHeight)
end

function Layout.ShouldShowHud(enabled, matchId, previewVisible)
    if enabled == false then return false end
    if previewVisible == true then return true end
    return type(matchId) == "string" and matchId ~= ""
end
