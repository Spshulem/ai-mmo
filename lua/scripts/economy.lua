--[[
  Player economy: deeds, yields, hires, commissions.

  Whisper triggers on any bot/soul (or any player target via /w):
    "property", "list properties"   -> /economy/properties listing
    "buy property #N"               -> /economy/property/buy
    "hire <soul name>"              -> /economy/property/hire
    "commission <description>"      -> /economy/commission

  Daily yield: a 1h periodic tick rolls /economy/tick. On player login (and
  every 5min) we poll /economy/yield/pending for owed gold and mail via
  Eluna SendMail. Acked back to the sidecar so we don't double-pay.
--]]

-- The unified soul adapter (01_soul_adapter.lua) owns this feature when enabled.
if AI_MMO.adapter_owns("economy") then return end

if not (AI_MMO and AI_MMO.ECONOMY_ENABLED) then
    print("[ai-mmo] economy.lua disabled; opt in with AI_MMO_ECONOMY_ENABLED=1")
    return
end

local YIELD_TICK_INTERVAL_MS = 60 * 60 * 1000        -- 1h
local YIELD_DELIVERY_INTERVAL_MS = 5 * 60 * 1000     -- 5m
local MAIL_SENDER_GUID = 1                            -- the realm mailer (acct 1 char 1)

-- In-memory registry of spawned gameobjects: placement_id -> GameObject ref.
-- Used by pickup/rotate/move to avoid scanning. Lost on Eluna reload — that's
-- ok, scan-fallback handles it for objects placed before the reload.
local PLACED_GOBJS = {}

-- ---------- shared helpers ----------

local function trim(s)
    if type(s) ~= "string" then return "" end
    s = s:gsub("^%s+", "")
    s = s:gsub("%s+$", "")
    return s
end

local function lowerContains(s, ...)
    local lower = (s or ""):lower()
    for _, needle in ipairs({...}) do
        if lower:find(needle, 1, true) then return true end
    end
    return false
end

-- Pull a list of {id, name, zone, kind, price_copper} from response JSON.
-- Lazy parser — relies on key ordering from the sidecar.
local function ParsePropertyList(json)
    local out = {}
    local i = 1
    while true do
        local s, e, id = json:find('"id"%s*:%s*(%d+)', i)
        if not id then break end
        local _, _, kind = json:find('"kind"%s*:%s*"([^"]+)"', e)
        local _, _, name = json:find('"name"%s*:%s*"([^"]+)"', e)
        local _, _, zone = json:find('"zone"%s*:%s*"([^"]+)"', e)
        local _, ne, price = json:find('"price_copper"%s*:%s*(%d+)', e)
        out[#out + 1] = {
            id = tonumber(id), kind = kind or "?", name = name or "?",
            zone = zone or "?", price_copper = tonumber(price) or 0,
        }
        i = ne or (e + 1)
        if #out >= 8 then break end
    end
    return out
end

local function CopperToString(c)
    c = tonumber(c) or 0
    local g = math.floor(c / 10000)
    local s = math.floor((c % 10000) / 100)
    local cc = c % 100
    if g > 0 then return string.format("%dg %ds", g, s) end
    if s > 0 then return string.format("%ds %dc", s, cc) end
    return string.format("%dc", cc)
end

-- ---------- realtor whisper handler ----------

-- Send the listing as multiple system whisper lines so it actually arrives.
local function ReplyListing(target, listing)
    if #listing == 0 then
        target:SendBroadcastMessage("[Realtor] No properties for sale right now. Check back later.")
        target:SendBroadcastMessage("[SHOP-LIST-START] kind=property count=0")
        target:SendBroadcastMessage("[SHOP-LIST-END]")
        return
    end
    target:SendBroadcastMessage(string.format("[Realtor] %d properties for sale:", #listing))
    target:SendBroadcastMessage(string.format("[SHOP-LIST-START] kind=property count=%d", #listing))
    for _, p in ipairs(listing) do
        target:SendBroadcastMessage(string.format(
            "  #%d  %s (%s) in %s — %s",
            p.id, p.name, p.kind, p.zone, CopperToString(p.price_copper)
        ))
        target:SendBroadcastMessage(string.format(
            "[SHOP-LIST] kind=property id=%d name=%s zone=%s price=%d",
            p.id, p.name:gsub(" ", "_"), (p.zone or "?"):gsub(" ", "_"), p.price_copper
        ))
    end
    target:SendBroadcastMessage("[SHOP-LIST-END]")
    target:SendBroadcastMessage("[Realtor] (click rows in Estate panel to buy)")
end

local function HandleListProperty(player)
    local resp = AI_MMO.sidecar_post("/economy/properties", {})
    if not resp then
        player:SendBroadcastMessage("[Realtor] Records aren't loading. Try again in a moment.")
        return
    end
    -- The list endpoint is GET; sidecar_post is POST. We need a GET helper:
    -- fall back via curl directly.
    ReplyListing(player, ParsePropertyList(resp))
end

-- Direct GET helper (sidecar_post is POST-only).
local function SidecarGet(path)
    return AI_MMO.sidecar_get(path)
end

local function HandleListPropertyV2(player)
    local resp = SidecarGet("/economy/properties")
    if not resp or resp == "" then
        player:SendBroadcastMessage("[Realtor] Records aren't loading.")
        return
    end
    ReplyListing(player, ParsePropertyList(resp))
end

local function HandleBuyProperty(player, propertyId)
    -- Verify enough coin in player wallet.
    local price = nil
    do
        local resp = SidecarGet("/economy/properties")
        if resp then
            for _, p in ipairs(ParsePropertyList(resp)) do
                if p.id == propertyId then price = p.price_copper; break end
            end
        end
    end
    if not price then
        player:SendBroadcastMessage("[Realtor] Property #" .. propertyId .. " not found or already sold.")
        return
    end
    local coin = player:GetCoinage() or 0
    if coin < price then
        player:SendBroadcastMessage(string.format(
            "[Realtor] You don't have enough. Asking %s, you have %s.",
            CopperToString(price), CopperToString(coin)))
        return
    end
    -- Deduct coin first; on failure, refund.
    player:ModifyMoney(-price)
    local resp = AI_MMO.sidecar_post("/economy/property/buy", {
        property_id = propertyId,
        player_guid = player:GetGUIDLow(),
        player_name = player:GetName(),
    })
    if not resp or resp:find('"error"') then
        player:ModifyMoney(price) -- refund
        player:SendBroadcastMessage("[Realtor] Sale failed. Coin refunded.")
        return
    end
    local name = AI_MMO.json_get_string(resp, "name") or ("#" .. propertyId)
    player:SendBroadcastMessage(string.format(
        "[Realtor] Congratulations! '%s' is yours. Yield will be mailed each day.",
        name))
end

-- ---------- placement: catalog browsing, deeds, place, pickup ----------

local PLACEMENT_RADIUS_YDS = 25  -- must be within this of a property anchor

local function ParseCatalogList(json)
    local out = {}
    local i = 1
    while true do
        local s, e, id = json:find('"id"%s*:%s*(%d+)', i)
        if not id then break end
        local _, _, entry = json:find('"gobj_entry"%s*:%s*(%d+)', e)
        local _, _, name  = json:find('"display_name"%s*:%s*"([^"]+)"', e)
        local _, _, cat   = json:find('"category"%s*:%s*"([^"]+)"', e)
        local _, ne, price = json:find('"price_copper"%s*:%s*(%d+)', e)
        out[#out + 1] = {
            id = tonumber(id), gobj_entry = tonumber(entry),
            display_name = name or "?", category = cat or "?",
            price_copper = tonumber(price) or 0,
        }
        i = ne or (e + 1)
        if #out >= 50 then break end
    end
    return out
end

local function HandleCatalog(player, category)
    local path = "/economy/catalog"
    if category and category ~= "" then path = path .. "?category=" .. category end
    local resp = SidecarGet(path)
    if not resp or resp == "" then
        player:SendBroadcastMessage("[Foreman] Catalog not loading.")
        return
    end
    local items = ParseCatalogList(resp)
    if #items == 0 then
        player:SendBroadcastMessage("[Foreman] Nothing in that category.")
        return
    end
    player:SendBroadcastMessage(string.format("[Foreman] Catalog (%s): %d items",
        category or "all", #items))
    player:SendBroadcastMessage(string.format("[SHOP-LIST-START] kind=catalog count=%d", #items))
    local shown = 0
    for _, it in ipairs(items) do
        if shown < 12 then
            player:SendBroadcastMessage(string.format(
                "  #%d  [%s] %s — %s",
                it.id, it.category, it.display_name, CopperToString(it.price_copper)))
            shown = shown + 1
        end
        player:SendBroadcastMessage(string.format(
            "[SHOP-LIST] kind=catalog id=%d name=%s category=%s price=%d",
            it.id, it.display_name:gsub(" ", "_"), it.category or "?", it.price_copper))
    end
    player:SendBroadcastMessage("[SHOP-LIST-END]")
    player:SendBroadcastMessage("[Foreman] (click rows in browser to buy)")
end

local function FindCatalogItem(catalogId)
    local resp = SidecarGet("/economy/catalog")
    if not resp then return nil end
    for _, it in ipairs(ParseCatalogList(resp)) do
        if it.id == catalogId then return it end
    end
    return nil
end

local function HandleBuyDeed(player, catalogId)
    local it = FindCatalogItem(catalogId)
    if not it then
        player:SendBroadcastMessage("[Foreman] Item #" .. catalogId .. " not in catalog.")
        return
    end
    local coin = player:GetCoinage() or 0
    if coin < it.price_copper then
        player:SendBroadcastMessage(string.format(
            "[Foreman] '%s' costs %s; you have %s.",
            it.display_name, CopperToString(it.price_copper), CopperToString(coin)))
        return
    end
    player:ModifyMoney(-it.price_copper)
    local resp = AI_MMO.sidecar_post("/economy/deed/buy", {
        player_guid = player:GetGUIDLow(),
        catalog_id = catalogId,
        qty = 1,
    })
    if not resp or resp:find('"error"') then
        player:ModifyMoney(it.price_copper)
        player:SendBroadcastMessage("[Foreman] Purchase failed. Refunded.")
        return
    end
    player:SendBroadcastMessage(string.format(
        "[Foreman] You bought a deed for '%s'. Whisper 'place item #%d' on your property to set it down.",
        it.display_name, catalogId))
end

local function HandleListDeeds(player)
    local resp = SidecarGet("/economy/deeds?player_guid=" .. player:GetGUIDLow())
    if not resp or resp == "" then return end
    local items = {}
    local i = 1
    while true do
        local s, e, cid = resp:find('"catalog_id"%s*:%s*(%d+)', i)
        if not cid then break end
        local _, _, qty = resp:find('"qty"%s*:%s*(%d+)', e)
        local _, ne, name = resp:find('"display_name"%s*:%s*"([^"]+)"', e)
        items[#items + 1] = { id = tonumber(cid), qty = tonumber(qty) or 0, name = name or "?" }
        i = ne or (e + 1)
    end
    if #items == 0 then
        player:SendBroadcastMessage("[Foreman] You have no deeds. Whisper 'catalog' to browse.")
        player:SendBroadcastMessage("[SHOP-LIST-START] kind=deed count=0")
        player:SendBroadcastMessage("[SHOP-LIST-END]")
        return
    end
    player:SendBroadcastMessage(string.format("[Foreman] Your deeds (%d kinds):", #items))
    player:SendBroadcastMessage(string.format("[SHOP-LIST-START] kind=deed count=%d", #items))
    for _, it in ipairs(items) do
        player:SendBroadcastMessage(string.format("  #%d  %s  x%d", it.id, it.name, it.qty))
        player:SendBroadcastMessage(string.format(
            "[SHOP-LIST] kind=deed id=%d name=%s qty=%d",
            it.id, it.name:gsub(" ", "_"), it.qty))
    end
    player:SendBroadcastMessage("[SHOP-LIST-END]")
end

-- Find an owned property within PLACEMENT_RADIUS_YDS of the player's position.
local function NearestOwnedPropertyId(player)
    local resp = SidecarGet("/economy/yield/pending?owner_guid=" .. player:GetGUIDLow())
    -- HACK: yield endpoint doesn't return coords. We need a proper "my properties"
    -- listing. Fall back to scanning all properties (small dataset, ~25 rows).
    local list = SidecarGet("/economy/properties?owner_guid=" .. player:GetGUIDLow())
    -- /economy/properties only returns for_sale. We need owned. Use a
    -- direct sidecar GET via a new endpoint OR scan property list w/ owner.
    -- For v1, query the entire listing (any zone) and filter client-side.
    local px, py, pz, pmap = player:GetX(), player:GetY(), player:GetZ(), player:GetMapId()
    -- Cheap: re-list all properties and check owner_id == player_guid
    local all = SidecarGet("/economy/owned?player_guid=" .. player:GetGUIDLow())
    if not all or all == "" then return nil end
    local i, best, bestDist = 1, nil, PLACEMENT_RADIUS_YDS * PLACEMENT_RADIUS_YDS
    while true do
        local s, e, pid = all:find('"id"%s*:%s*(%d+)', i)
        if not pid then break end
        local _, _, mp = all:find('"map"%s*:%s*(%-?%d+)', e)
        local _, _, x = all:find('"x"%s*:%s*(%-?[%d%.]+)', e)
        local _, _, y = all:find('"y"%s*:%s*(%-?[%d%.]+)', e)
        local _, ne, z = all:find('"z"%s*:%s*(%-?[%d%.]+)', e)
        local mn = tonumber(mp) or -1
        local dx = (tonumber(x) or 0) - px
        local dy = (tonumber(y) or 0) - py
        local dist2 = dx*dx + dy*dy
        if mn == pmap and dist2 <= bestDist then
            best, bestDist = tonumber(pid), dist2
        end
        i = ne or (e + 1)
    end
    return best
end

local function HandlePlaceItem(player, catalogId)
    local propertyId = NearestOwnedPropertyId(player)
    if not propertyId then
        player:SendBroadcastMessage(string.format(
            "[Foreman] Stand within %dy of property you own to place items.",
            PLACEMENT_RADIUS_YDS))
        return
    end
    local resp = AI_MMO.sidecar_post("/economy/object/place", {
        player_guid = player:GetGUIDLow(),
        catalog_id = catalogId,
        property_id = propertyId,
        map = player:GetMapId(),
        x = player:GetX(),
        y = player:GetY(),
        z = player:GetZ(),
        o = player:GetO(),
    })
    if not resp or resp:find('"error"') then
        local err = AI_MMO.json_get_string(resp or "", "error") or "couldn't place"
        player:SendBroadcastMessage("[Foreman] " .. err)
        return
    end
    local entry = tonumber(resp:match('"gobj_entry"%s*:%s*(%d+)') or "0")
    local placeId = tonumber(resp:match('"placement_id"%s*:%s*(%d+)') or "0")
    local name = AI_MMO.json_get_string(resp, "name") or "object"
    if entry == 0 then return end
    -- Spawn the gameobject. SpawnGameObject(entry, x, y, z, o, respawnDelay).
    local map = player:GetMap()
    local gobj = nil
    if map and map.SpawnGameObject then
        gobj = map:SpawnGameObject(entry, player:GetX(), player:GetY(), player:GetZ(), player:GetO(), 0)
    end
    if not gobj then
        -- Fallback: PerformIngameSpawn(2, entry, mapId, instanceid, x, y, z, o)
        pcall(function()
            gobj = PerformIngameSpawn(2, entry, player:GetMapId(), 0,
                player:GetX(), player:GetY(), player:GetZ(), player:GetO(), false, 0, 0)
        end)
    end
    if not gobj then
        player:SendBroadcastMessage("[Foreman] DB recorded but world spawn failed.")
        return
    end
    local guid = (gobj.GetDBTableGUIDLow and gobj:GetDBTableGUIDLow()) or
                 (gobj.GetGUIDLow and gobj:GetGUIDLow()) or 0
    AI_MMO.sidecar_post("/economy/object/record-guid", {
        placement_id = placeId,
        gobj_db_guid = guid,
    })
    PLACED_GOBJS[placeId] = gobj
    player:SendBroadcastMessage(string.format(
        "[Foreman] Placed '%s' (#%d). 'rotate #%d left/right', 'move #%d', or 'pickup #%d'.",
        name, placeId, placeId, placeId, placeId))
end

-- Look up a placed gameobject. First check the in-memory registry; fall
-- back to scanning nearby gobjects for the recorded db guid.
local function LookupPlacedGobj(player, placementId, recordedGuid)
    local cached = PLACED_GOBJS[placementId]
    if cached then return cached end
    if not recordedGuid or recordedGuid <= 0 then return nil end
    if not player.GetGameObjectsInRange then return nil end
    local nearby = player:GetGameObjectsInRange(60, 0, 0)
    if not nearby then return nil end
    for _, go in ipairs(nearby) do
        if go.GetDBTableGUIDLow and go:GetDBTableGUIDLow() == recordedGuid then
            PLACED_GOBJS[placementId] = go
            return go
        end
    end
    return nil
end

-- Fetch one placed_object row from the sidecar by id. Returns table or nil.
local function FetchPlacedObject(player, placementId)
    local resp = SidecarGet("/economy/objects?player_guid=" .. player:GetGUIDLow())
    if not resp or resp == "" then return nil end
    local i = 1
    while true do
        local s, e, pid = resp:find('"id"%s*:%s*(%d+)', i)
        if not pid then break end
        local idNum = tonumber(pid)
        local _, _, entry = resp:find('"gobj_entry"%s*:%s*(%d+)', e)
        local _, _, dbg = resp:find('"gobj_db_guid"%s*:%s*(%d+)', e)
        local _, _, name = resp:find('"display_name"%s*:%s*"([^"]+)"', e)
        local _, _, mp = resp:find('"map"%s*:%s*(%-?%d+)', e)
        local _, _, x = resp:find('"x"%s*:%s*(%-?[%d%.]+)', e)
        local _, _, y = resp:find('"y"%s*:%s*(%-?[%d%.]+)', e)
        local _, _, z = resp:find('"z"%s*:%s*(%-?[%d%.]+)', e)
        local _, ne, o = resp:find('"o"%s*:%s*(%-?[%d%.]+)', e)
        if idNum == placementId then
            return {
                id = idNum, gobj_entry = tonumber(entry) or 0,
                gobj_db_guid = tonumber(dbg) or 0,
                display_name = name or "?",
                map = tonumber(mp) or 0,
                x = tonumber(x) or 0, y = tonumber(y) or 0,
                z = tonumber(z) or 0, o = tonumber(o) or 0,
            }
        end
        i = ne or (e + 1)
    end
    return nil
end

local function HandleRotate(player, placementId, direction)
    local po = FetchPlacedObject(player, placementId)
    if not po then
        player:SendBroadcastMessage("[Foreman] Object #" .. placementId .. " not found.")
        return
    end
    local delta = math.pi / 6  -- 30 degrees
    local newO = po.o
    if direction == "left" then newO = po.o + delta
    elseif direction == "right" then newO = po.o - delta
    else
        local deg = tonumber(direction)
        if deg then newO = po.o + (deg * math.pi / 180) end
    end
    -- Normalize to [0, 2π)
    while newO < 0 do newO = newO + 2 * math.pi end
    while newO >= 2 * math.pi do newO = newO - 2 * math.pi end

    local gobj = LookupPlacedGobj(player, placementId, po.gobj_db_guid)
    if gobj and gobj.RemoveFromWorld then
        pcall(function() gobj:RemoveFromWorld(true) end)
    end
    PLACED_GOBJS[placementId] = nil

    -- Respawn with new orientation
    local map = player:GetMap()
    local newGobj = nil
    if map and map.SpawnGameObject then
        newGobj = map:SpawnGameObject(po.gobj_entry, po.x, po.y, po.z, newO, 0)
    end
    if not newGobj then
        pcall(function()
            newGobj = PerformIngameSpawn(2, po.gobj_entry, po.map, 0,
                po.x, po.y, po.z, newO, false, 0, 0)
        end)
    end
    if not newGobj then
        player:SendBroadcastMessage("[Foreman] Couldn't respawn rotated object.")
        return
    end
    PLACED_GOBJS[placementId] = newGobj
    local newGuid = (newGobj.GetDBTableGUIDLow and newGobj:GetDBTableGUIDLow()) or 0

    AI_MMO.sidecar_post("/economy/object/update-pos", {
        player_guid = player:GetGUIDLow(),
        placement_id = placementId,
        o = newO,
    })
    AI_MMO.sidecar_post("/economy/object/record-guid", {
        placement_id = placementId,
        gobj_db_guid = newGuid,
    })
    player:SendBroadcastMessage(string.format(
        "[Foreman] Rotated '%s' to %.0f° (was %.0f°).",
        po.display_name, newO * 180 / math.pi, po.o * 180 / math.pi))
end

local function HandleMove(player, placementId)
    local po = FetchPlacedObject(player, placementId)
    if not po then
        player:SendBroadcastMessage("[Foreman] Object #" .. placementId .. " not found.")
        return
    end
    -- Must move within an owned property
    local propId = NearestOwnedPropertyId(player)
    if not propId then
        player:SendBroadcastMessage(string.format(
            "[Foreman] Stand within %dy of an owned property to move objects.",
            PLACEMENT_RADIUS_YDS))
        return
    end
    local gobj = LookupPlacedGobj(player, placementId, po.gobj_db_guid)
    if gobj and gobj.RemoveFromWorld then
        pcall(function() gobj:RemoveFromWorld(true) end)
    end
    PLACED_GOBJS[placementId] = nil

    local nx, ny, nz, no = player:GetX(), player:GetY(), player:GetZ(), player:GetO()
    local nmap = player:GetMapId()
    local map = player:GetMap()
    local newGobj = nil
    if map and map.SpawnGameObject then
        newGobj = map:SpawnGameObject(po.gobj_entry, nx, ny, nz, no, 0)
    end
    if not newGobj then
        pcall(function()
            newGobj = PerformIngameSpawn(2, po.gobj_entry, nmap, 0,
                nx, ny, nz, no, false, 0, 0)
        end)
    end
    if not newGobj then
        player:SendBroadcastMessage("[Foreman] Couldn't move object.")
        return
    end
    PLACED_GOBJS[placementId] = newGobj
    local newGuid = (newGobj.GetDBTableGUIDLow and newGobj:GetDBTableGUIDLow()) or 0
    AI_MMO.sidecar_post("/economy/object/update-pos", {
        player_guid = player:GetGUIDLow(),
        placement_id = placementId,
        map = nmap, x = nx, y = ny, z = nz, o = no,
        property_id = propId,
    })
    AI_MMO.sidecar_post("/economy/object/record-guid", {
        placement_id = placementId,
        gobj_db_guid = newGuid,
    })
    player:SendBroadcastMessage(string.format(
        "[Foreman] Moved '%s' here.", po.display_name))
end

-- Show owned properties with zone, coords, and how many objects are placed.
local function HandleShowProperties(player)
    local resp = SidecarGet("/economy/owned?player_guid=" .. player:GetGUIDLow())
    if not resp or resp == "" then
        player:SendBroadcastMessage("[Foreman] No properties on file.")
        return
    end
    local list = {}
    local i = 1
    while true do
        local s, e, pid = resp:find('"id"%s*:%s*(%d+)', i)
        if not pid then break end
        local _, _, kind = resp:find('"kind"%s*:%s*"([^"]+)"', e)
        local _, _, name = resp:find('"name"%s*:%s*"([^"]+)"', e)
        local _, _, zone = resp:find('"zone"%s*:%s*"([^"]+)"', e)
        local _, _, mp = resp:find('"map"%s*:%s*(%-?%d+)', e)
        local _, _, x = resp:find('"x"%s*:%s*(%-?[%d%.]+)', e)
        local _, _, y = resp:find('"y"%s*:%s*(%-?[%d%.]+)', e)
        local _, ne, z = resp:find('"z"%s*:%s*(%-?[%d%.]+)', e)
        list[#list + 1] = {
            id = tonumber(pid), kind = kind or "?", name = name or "?",
            zone = zone or "?", map = tonumber(mp) or 0,
            x = tonumber(x) or 0, y = tonumber(y) or 0, z = tonumber(z) or 0,
        }
        i = ne or (e + 1)
    end
    if #list == 0 then
        player:SendBroadcastMessage("[Foreman] You don't own any property yet. Whisper 'list properties'.")
        return
    end
    player:SendBroadcastMessage(string.format("[Foreman] Your properties (%d):", #list))
    for _, p in ipairs(list) do
        player:SendBroadcastMessage(string.format(
            "  #%d  %s (%s) — %s  [%.0f, %.0f]  whisper 'goto property #%d'",
            p.id, p.name, p.kind, p.zone, p.x, p.y, p.id))
    end
end

local function HandleGotoProperty(player, propertyId)
    local resp = SidecarGet("/economy/owned?player_guid=" .. player:GetGUIDLow())
    if not resp or resp == "" then return end
    local found
    local i = 1
    while true do
        local s, e, pid = resp:find('"id"%s*:%s*(%d+)', i)
        if not pid then break end
        if tonumber(pid) == propertyId then
            local _, _, mp = resp:find('"map"%s*:%s*(%-?%d+)', e)
            local _, _, x = resp:find('"x"%s*:%s*(%-?[%d%.]+)', e)
            local _, _, y = resp:find('"y"%s*:%s*(%-?[%d%.]+)', e)
            local _, _, z = resp:find('"z"%s*:%s*(%-?[%d%.]+)', e)
            local _, ne, name = resp:find('"name"%s*:%s*"([^"]+)"', e)
            found = {
                map = tonumber(mp) or 0,
                x = tonumber(x) or 0, y = tonumber(y) or 0, z = tonumber(z) or 0,
                name = name or "?",
            }
            break
        end
        local _, ne = resp:find('"id"%s*:%s*%d+', i)
        i = (ne or 0) + 1
    end
    if not found then
        player:SendBroadcastMessage("[Foreman] You don't own property #" .. propertyId .. ".")
        return
    end
    pcall(function() player:Teleport(found.map, found.x, found.y, found.z, 0) end)
    player:SendBroadcastMessage(string.format(
        "[Foreman] Welcome to '%s'.", found.name))
end

local function HandleListMyObjects(player)
    local resp = SidecarGet("/economy/objects?player_guid=" .. player:GetGUIDLow())
    if not resp or resp == "" then return end
    local i, count = 1, 0
    player:SendBroadcastMessage("[Foreman] Your placed objects:")
    player:SendBroadcastMessage("[SHOP-LIST-START] kind=object count=0")
    while true do
        local s, e, pid = resp:find('"id"%s*:%s*(%d+)', i)
        if not pid then break end
        local _, _, name = resp:find('"display_name"%s*:%s*"([^"]+)"', e)
        local _, _, cat = resp:find('"category"%s*:%s*"([^"]+)"', e)
        local _, ne, x = resp:find('"x"%s*:%s*(%-?[%d%.]+)', e)
        player:SendBroadcastMessage(string.format(
            "  #%s [%s] %s", pid, cat or "?", name or "?"))
        player:SendBroadcastMessage(string.format(
            "[SHOP-LIST] kind=object id=%d name=%s",
            tonumber(pid) or 0, (name or "?"):gsub(" ", "_")))
        i = ne or (e + 1)
        count = count + 1
        if count >= 15 then break end
    end
    player:SendBroadcastMessage("[SHOP-LIST-END]")
    if count == 0 then
        player:SendBroadcastMessage("  (none)")
    end
end

local function HandlePickupItem(player, placementId)
    local resp = AI_MMO.sidecar_post("/economy/object/pickup", {
        player_guid = player:GetGUIDLow(),
        placement_id = placementId,
    })
    if not resp or resp:find('"error"') then
        local err = AI_MMO.json_get_string(resp or "", "error") or "couldn't pickup"
        player:SendBroadcastMessage("[Foreman] " .. err)
        return
    end
    local guid = tonumber(resp:match('"gobj_db_guid"%s*:%s*(%d+)') or "0")
    local gobj = LookupPlacedGobj(player, placementId, guid)
    if gobj and gobj.RemoveFromWorld then
        pcall(function() gobj:RemoveFromWorld(true) end)
    end
    PLACED_GOBJS[placementId] = nil
    player:SendBroadcastMessage("[Foreman] Picked up. Deed returned to inventory.")
end

-- Whisper hook (event 33): receiver is the bot/soul being whispered to;
-- we look at the SENDER's message and reply on the SENDER.
local function HandleEconomyWhisper(_event, sender, msg, _type, _lang, _receiver)
    if not sender or not sender:IsInWorld() then return end
    local txt = trim(msg or "")
    if txt == "" then return end
    local low = txt:lower()

    if lowerContains(txt, "list propert", "real estate", "land for sale", "deeds for sale") then
        HandleListPropertyV2(sender)
        return
    end
    -- "show my properties" / "my properties" — owned listing with coords
    if low == "show my properties" or low == "my properties" or low == "my property" or
       low == "show properties" then
        HandleShowProperties(sender)
        return
    end
    -- "goto property #N" / "tp property #N"
    local gotoId = txt:match("goto%s+propert[yi]e?s?%s*#?(%d+)") or
                   txt:match("tp%s+propert[yi]e?s?%s*#?(%d+)") or
                   txt:match("visit%s+propert[yi]e?s?%s*#?(%d+)")
    if gotoId then
        HandleGotoProperty(sender, tonumber(gotoId))
        return
    end
    -- "buy property #5" or "buy #5"
    local id = txt:match("buy%s+propert[yi]e?s?%s*#?(%d+)")
    if id then
        HandleBuyProperty(sender, tonumber(id))
        return
    end

    -- catalog [category]
    local cat = low:match("^catalog%s+(%w+)") or (low == "catalog" and "" or nil)
    if cat ~= nil then
        HandleCatalog(sender, cat)
        return
    end

    -- buy item #N
    local itemId = txt:match("buy%s+item%s*#?(%d+)") or txt:match("buy%s+#(%d+)$")
    if itemId then
        HandleBuyDeed(sender, tonumber(itemId))
        return
    end

    -- my deeds / inventory
    if low == "my deeds" or low == "deeds" or low == "inventory" then
        HandleListDeeds(sender)
        return
    end

    -- place item #N (or place #N)
    local placeId = txt:match("place%s+item%s*#?(%d+)") or txt:match("^place%s+#?(%d+)$")
    if placeId then
        HandlePlaceItem(sender, tonumber(placeId))
        return
    end

    -- my objects / placed
    if low == "my objects" or low == "placed" or low == "list placed" then
        HandleListMyObjects(sender)
        return
    end

    -- pickup #N
    local pickId = txt:match("pickup%s*#?(%d+)") or txt:match("remove%s*#?(%d+)")
    if pickId then
        HandlePickupItem(sender, tonumber(pickId))
        return
    end

    -- rotate #N left / rotate #N right / rotate #N 45
    local rotId, rotDir = txt:match("rotate%s*#?(%d+)%s+(%S+)")
    if rotId and rotDir then
        HandleRotate(sender, tonumber(rotId), rotDir:lower())
        return
    end

    -- move #N — relocate placed object to player's current pos
    local moveId = txt:match("move%s*#?(%d+)")
    if moveId then
        HandleMove(sender, tonumber(moveId))
        return
    end

    -- "commission a sword called Wolfsbane with +5 str, paying 5g"
    local commission = txt:match("^commission%s+(.+)$")
    if commission then
        -- For MVP, charge a flat rate based on length of request (10s/word, max 50g)
        local words = 0
        for _ in commission:gmatch("%S+") do words = words + 1 end
        local cost = math.min(50 * 10000, math.max(5 * 10000, words * 1000))
        if (sender:GetCoinage() or 0) < cost then
            sender:SendBroadcastMessage(string.format(
                "[Crafter] Commission would cost %s; you have %s.",
                CopperToString(cost), CopperToString(sender:GetCoinage() or 0)))
            return
        end
        sender:ModifyMoney(-cost)
        local resp = AI_MMO.sidecar_post("/economy/commission", {
            player_guid = sender:GetGUIDLow(),
            request_text = commission,
            cost_copper = cost,
        })
        if not resp or resp:find('"error"') then
            sender:ModifyMoney(cost)
            sender:SendBroadcastMessage("[Crafter] Couldn't take commission. Coin refunded.")
            return
        end
        local name = AI_MMO.json_get_string(resp, "name") or "your item"
        sender:SendBroadcastMessage(string.format(
            "[Crafter] Working on '%s'. Ready in 60 minutes — delivered by mail.",
            name))
    end
end
RegisterPlayerEvent(33, HandleEconomyWhisper)

-- Chat-command bridge (event 42) so players can use '.shop ...' / '.econ ...'
-- instead of whispering a bot. Mirrors the whisper dispatcher.
local function HandleEconomyChatCommand(_event, player, command)
    if not player or type(command) ~= "string" then return end
    local raw = command
    if raw:sub(1, 1) == "." then raw = raw:sub(2) end
    local lower = raw:lower()
    if not (lower:find("^shop%s") or lower:find("^econ%s") or
            lower == "shop" or lower == "econ") then
        return
    end
    local rest = raw:gsub("^[Ss]hop%s*", ""):gsub("^[Ee]con%s*", "")
    if rest == "" or rest:lower() == "help" then
        player:SendBroadcastMessage("|cffffd700[Shop]|r Commands:")
        player:SendBroadcastMessage("  .shop list properties   - browse for-sale plots")
        player:SendBroadcastMessage("  .shop buy property #N   - buy plot N")
        player:SendBroadcastMessage("  .shop my properties     - list your plots + coords")
        player:SendBroadcastMessage("  .shop goto property #N  - teleport to your plot")
        player:SendBroadcastMessage("  .shop catalog [kind]    - browse buyable objects")
        player:SendBroadcastMessage("  .shop buy item #N       - buy a placement deed")
        player:SendBroadcastMessage("  .shop my deeds          - list unplaced deeds")
        player:SendBroadcastMessage("  .shop place item #N     - drop at your feet (on your land)")
        player:SendBroadcastMessage("  .shop my objects        - list placed objects")
        player:SendBroadcastMessage("  .shop rotate #N left|right|<deg>")
        player:SendBroadcastMessage("  .shop move #N           - relocate to your position")
        player:SendBroadcastMessage("  .shop pickup #N         - despawn + return deed")
        player:SendBroadcastMessage("  .shop commission <desc> - LLM-crafted item by mail")
        return false
    end
    HandleEconomyWhisper(_event, player, rest, 0, 0, nil)
    return false
end
RegisterPlayerEvent(42, HandleEconomyChatCommand)

-- ---------- yield: tick + delivery ----------

-- Roll yield (insert log rows). Idempotency relies on .paid_out flag and
-- the cron cadence — we don't dedupe by day to keep it simple.
local function YieldTick()
    local resp = AI_MMO.sidecar_post("/economy/tick", {})
    -- ignore response
end
CreateLuaEvent(YieldTick, YIELD_TICK_INTERVAL_MS, 0)

-- Iterate online players and pay their pending yield.
local function DeliverYieldToPlayer(player)
    local guid = player:GetGUIDLow()
    local resp = SidecarGet("/economy/yield/pending?owner_guid=" .. guid)
    if not resp or resp == "" then return end

    local logIds = {}
    local totalCopper = 0
    local properties = {}

    local i = 1
    while true do
        local s, e, logId = resp:find('"log_id"%s*:%s*(%d+)', i)
        if not logId then break end
        local _, _, gold = resp:find('"gold_earned"%s*:%s*(%d+)', e)
        local _, ne, propname = resp:find('"property_name"%s*:%s*"([^"]+)"', e)
        logIds[#logIds + 1] = tonumber(logId)
        totalCopper = totalCopper + (tonumber(gold) or 0)
        properties[#properties + 1] = propname or "?"
        i = ne or (e + 1)
    end
    if #logIds == 0 then return end

    -- Mail the player. Eluna global SendMail signature varies; try both.
    local subject = "Property Yield"
    local body = string.format(
        "From your holdings (%s):\n\n%s\n\nTotal: %s",
        table.concat(properties, ", "),
        table.concat(properties, "\n  - "),
        CopperToString(totalCopper))
    local sent = false
    pcall(function()
        SendMail(0, 0, MAIL_SENDER_GUID, guid, subject, body, totalCopper, 0, 0)
        sent = true
    end)
    if not sent then
        pcall(function()
            -- Fallback: deposit directly
            player:ModifyMoney(totalCopper)
            player:SendBroadcastMessage(string.format(
                "[Estate] Yield deposited: %s (mail backend unavailable)",
                CopperToString(totalCopper)))
            sent = true
        end)
    end
    if sent then
        AI_MMO.sidecar_post("/economy/yield/ack", { log_ids = logIds })
    end
end

local function YieldDeliveryTick()
    local players = GetPlayersInWorld and GetPlayersInWorld()
    if not players then return end
    for _, p in ipairs(players) do
        if p and p:IsInWorld() then
            pcall(function() DeliverYieldToPlayer(p) end)
        end
    end
end
CreateLuaEvent(YieldDeliveryTick, YIELD_DELIVERY_INTERVAL_MS, 0)

-- On login: deliver yield immediately so the owner sees their gold.
RegisterPlayerEvent(3, function(_event, player)
    if not player then return end
    pcall(function() DeliverYieldToPlayer(player) end)
end)

print("[ai-mmo] economy.lua loaded; realtor whisper + yield mailer active")
