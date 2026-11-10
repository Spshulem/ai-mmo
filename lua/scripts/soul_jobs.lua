--[[
  Soul job emotes — every 45-90s, soul-spawned creatures perform a random
  in-character action emote drawn from a keyword-matched pool against
  their creature_template.subname (the persona's occupation).

  Currently no animation is played; lines appear as italic-style /say
  messages prefixed/suffixed with asterisks. We'll upgrade to true text
  emotes + matching animations once the basics are stable.

  Spec §6.1, MVP — Phase 2 will replace these hand-written pools with
  per-soul LLM-generated lines stored in soul.persona_json.job_emotes.
--]]

-- The unified soul adapter (01_soul_adapter.lua) owns this feature when enabled.
if AI_MMO.adapter_owns("jobs") then return end

local AI_MMO_GUID_MIN = 5400000
local AI_MMO_ENTRY_MIN = 80000
local AI_MMO_ENTRY_MAX = 99999

-- Substring keyword → pool. First match wins; longer/more-specific keys go first.
local EMOTE_POOLS = {
    {"egg-seller", {
        "counts the eggs in her basket again",
        "wipes her hands on her apron and sighs",
        "stares down the road toward Westbrook, then looks away",
        "ties and unties the same knot of twine",
        "calls out a price to no one in particular",
    }},
    {"egg",       {"counts the eggs in her basket again", "picks up a basket and sets it back down"}},
    {"smith",     {"strikes a length of steel three times", "plunges hot iron into the trough", "examines a blade against the light", "wipes soot from his brow"}},
    {"bake",      {"kneads a lump of dough", "dusts flour from her apron", "checks the oven and frowns", "slides a tray of pies onto the rack"}},
    {"pie",       {"prods a crust with the back of a spoon", "wipes flour from her cheek", "tastes the filling and nods slowly"}},
    {"guard",     {"scans the lane both ways", "rests a hand on his sword-hilt", "salutes a passing officer", "rolls his shoulders and groans"}},
    {"laborer",   {"stretches his back with a wince", "rubs his hands together against the chill", "spits in the dirt and mutters", "checks his palms for splinters"}},
    {"pig",       {"shoos a piglet back into the pen", "slings a half-empty bucket of slop", "scratches the side of an old sow"}},
    {"laundress", {"wrings water from a heavy cloth", "checks a line of hanging linen", "hauls a basket onto her hip"}},
    {"laundry",   {"wrings water from a heavy cloth", "scrapes mud from a stained collar"}},
    {"seamstress",{"holds a length of cloth up to the light", "snaps a thread between her teeth", "pins a hem with quick, sure stabs"}},
    {"cooper",    {"taps a cask-hoop tighter with a small mallet", "rolls an empty barrel a few feet and stops it", "inspects a stave for splits"}},
    {"mason",     {"flexes his stiff hands and frowns", "draws a finger along an imagined line in the dust"}},
    {"loader",    {"hefts a sack onto his shoulder and lowers it again", "tightens a rope around an unseen bundle"}},
    {"carter",    {"checks an axle for play", "cinches a strap and tests it", "spits and shakes his head at the road"}},
    {"cart",      {"checks the buckle on a harness", "looks under a cart and grunts"}},
    {"wheelwright",{"turns a wooden spoke between his hands", "rasps the edge of a felloe smooth"}},
    {"mule",      {"murmurs to a tied mule and pats its neck", "checks a bridle's stitching"}},
    {"errand",    {"glances about as if she's forgotten where she's going", "tightens her shawl and sets off, then doubles back"}},
    {"hen",       {"shoos a hen out from underfoot", "scatters a handful of grain"}},
    {"messenger", {"unfolds and refolds a small note", "tugs at his collar and looks self-important"}},
    {"runner",    {"tightens a strap on his shoe", "looks up the road, then back the way he came"}},
    {"matriarch", {"rests both hands on her hips and surveys the lane", "calls a name down the road and waits, listening"}},
    {"keeper",    {"wipes her hands on her apron", "checks a small ledger and pockets it again"}},
    {"widow",     {"folds and refolds her shawl", "looks toward the chapel and away again"}},
    {"grandmother",{"strips dry herbs into a small bowl", "rubs at a knuckle that aches in the cold"}},
    {"daughter",  {"hums a half-remembered tune", "twirls a strand of hair around her finger"}},
    {"boy",       {"kicks at a clod of dirt", "draws a stick along a fence rail"}},
    {"girl",      {"hops absently from one foot to the other", "ties and unties her hair-ribbon"}},
}

local GENERIC_POOL = {
    "shakes their head at something only they can see",
    "shifts from one foot to the other and looks down the lane",
    "mutters something under their breath",
    "stretches and rolls their shoulders",
    "draws a circle in the dirt with their toe",
}

-- Per-creature LLM emote pool cache (populated lazily on first emote).
-- Falls back to keyword pools if the sidecar misses or returns empty.
local EMOTE_CACHE = {} -- creature_guid -> array of emotes (or false if known empty)
local EMOTE_INFLIGHT = {} -- creature_guid -> true while the lazy fetch is pending

local function ParseEmotesFromJson(json)
    if not json then return nil end
    -- Find the emotes array between [ and ]; pull each "..." string out.
    local arrStart = json:find('"emotes"%s*:%s*%[')
    if not arrStart then return nil end
    local rest = json:sub(arrStart)
    local arr = rest:match('%[(.-)%]')
    if not arr then return nil end
    local out = {}
    -- Lua patterns don't have |/alternation; assume no escaped quotes inside
    -- emote strings (we control generation; LLM doesn't put quotes in them).
    for s in arr:gmatch('"([^"]*)"') do
        out[#out + 1] = s
    end
    if #out == 0 then return nil end
    return out
end

local function FetchSoulEmotes(creature)
    local guid = creature:GetDBTableGUIDLow()
    local cached = EMOTE_CACHE[guid]
    if cached ~= nil then
        if cached == false then return nil end
        return cached
    end
    if EMOTE_INFLIGHT[guid] then return nil end

    -- Emote events must never wait on the sidecar. The first event uses the
    -- deterministic occupation pool while ALE fills this cache in the
    -- background; later events consume the generated pool in order.
    EMOTE_INFLIGHT[guid] = true
    AI_MMO.sidecar_post_async("/soul/emotes", { creature_guid = guid }, nil,
        function(status, resp)
            EMOTE_INFLIGHT[guid] = nil
            if status < 200 or status >= 300 or not resp then return end
            local emotes = ParseEmotesFromJson(resp)
            EMOTE_CACHE[guid] = (emotes and #emotes > 0) and emotes or false
        end)
    return nil
end

local function PickPool(creature)
    -- 1. Per-soul LLM pool (cached after first hit).
    local llmPool = FetchSoulEmotes(creature)
    if llmPool then return llmPool end

    -- 2. Fallback: keyword pool by subname. Eluna fork in AC may not have
    -- GetCreatureSubname; pcall + multiple-method fallback.
    local subname = nil
    pcall(function() subname = creature:GetSubName() end)
    if not subname then pcall(function() subname = creature:GetCreatureSubname() end) end
    if not subname or subname == "" then return GENERIC_POOL end
    subname = subname:lower()
    for _, pair in ipairs(EMOTE_POOLS) do
        if subname:find(pair[1], 1, true) then return pair[2] end
    end
    return GENERIC_POOL
end

-- Ambient animation pools per activity context. Played silently every
-- 8-15s so souls always look like they're DOING something. The 3.3.5a
-- emote IDs vary in availability across builds — pcall keeps any missing
-- ones from breaking the loop.
--
-- Reference IDs (3.3.5a):
--   1 talk  4 bow  10 cheer  11 laugh  13 flee  14 tap-foot  16 wave  18 shy
--   25 point  26 shrug  27 applaud  35 chicken  53 use-standing  60 raise-fist
--   66 salute  67 dance  68 kneel  69 read  71 drink  72 eat  78 drink (alt)
--   88 sniff  92 eat (alt)  131 yawn  133 stretch  273 use-standing-2

local ANIMS_AT_HOME = {
    1, 25, 53, 16, 26, 53, 92, 131, 133, -- talk, point, use, wave, shrug, eat, yawn, stretch
}
local ANIMS_AT_WORK = {
    1, 25, 53, 273, 26, 53, 60, 14, 88, -- talk, point, work motions, raise fist, tap, sniff
}
local ANIMS_AT_SOCIAL = {
    1, 11, 16, 27, 71, 78, 92, 67, 1, -- talk, laugh, wave, applaud, drink, drink, eat, dance
}
local ANIMS_GENERIC = {
    1, 25, 26, 53, 16, 131, 133, 14,
}

-- Returns the most relevant animation pool given the soul's current
-- proximity to home / work / social hub. Cached spawn position drives
-- the call; we re-fetch from the world cache via creature:GetPosition.
local SOUL_LOC_CACHE = {} -- creature_guid -> {home, work, social}

local function FetchSoulLocations(creature)
    local guid = creature:GetDBTableGUIDLow()
    if SOUL_LOC_CACHE[guid] ~= nil then return SOUL_LOC_CACHE[guid] end
    -- Single sidecar call to fetch home/work/social coords. We piggyback
    -- on /soul/emotes existing infra by adding a tiny endpoint... actually
    -- to avoid a new round-trip, just rely on the soul:Get*() positions.
    -- For MVP: we can't easily query DB from Lua; just return false and
    -- pick by distance to spawn (home=spawn).
    SOUL_LOC_CACHE[guid] = false
    return false
end

local function PickAnimPool(creature)
    -- For MVP: pick by distance from creature's spawn. If close to spawn,
    -- they're "at home/work" (work is a few yards from home anyway). If
    -- far from spawn (>40y), they're somewhere social.
    local sx, sy, _sz, _so = creature:GetHomePosition()
    if not sx then return ANIMS_GENERIC end
    local x, y = creature:GetX(), creature:GetY()
    local dist = math.sqrt((x - sx)^2 + (y - sy)^2)
    if dist > 40 then return ANIMS_AT_SOCIAL end
    if dist > 12 then return ANIMS_AT_WORK end
    return ANIMS_AT_HOME
end

-- Quick silent animation, no text. Fires often (8-15s) so souls always
-- look mid-something.
local function DoSilentGesture(_eventId, _delay, _repeats, creature)
    if not creature or not creature:IsAlive() then return end
    local anims = PickAnimPool(creature)
    local anim = anims[math.random(#anims)]
    pcall(function() creature:HandleEmoteCommand(anim) end)
end

local function DoRandomEmote(_eventId, _delay, _repeats, creature)
    if not creature or not creature:IsAlive() then return end
    local pool = PickPool(creature)
    local line = pool[math.random(#pool)]
    local anims = PickAnimPool(creature)
    local anim = anims[math.random(#anims)]
    pcall(function() creature:HandleEmoteCommand(anim) end)
    creature:SendUnitSay("*" .. line .. "*", 0)
end

local function OnSoulSpawn(_event, creature)
    local guid = creature:GetDBTableGUIDLow()
    if not guid or guid < AI_MMO_GUID_MIN then return end
    local entry = creature:GetEntry()
    if entry < AI_MMO_ENTRY_MIN or entry > AI_MMO_ENTRY_MAX then return end

    -- Text emote (with bubble) every 90-180s. With ~21 souls in view that
    -- still gives ~10-15 messages per minute, plenty of ambient activity
    -- without spamming the chat log.
    creature:RegisterEvent(DoRandomEmote, math.random(15000, 60000), 1)
    creature:RegisterEvent(function(eId, d, r, c)
        DoRandomEmote(eId, d, r, c)
    end, math.random(90000, 180000), 0)

    -- Silent animation gesture every 20-40s. Animations are subtle so
    -- they're fine more often than text bubbles.
    creature:RegisterEvent(DoSilentGesture, math.random(5000, 20000), 1)
    creature:RegisterEvent(function(eId, d, r, c)
        DoSilentGesture(eId, d, r, c)
    end, math.random(20000, 40000), 0)
end

-- Register OnSpawn for each soul template entry currently in use.
-- pcall skips non-existent entries silently — lets us pre-register a
-- wide range that auto-fills as new souls are generated. Replace this
-- with a ScriptName-based hook once we're spawning thousands.
local registered = 0
for entry = AI_MMO_ENTRY_MIN + 1, AI_MMO_ENTRY_MAX do
    local ok = pcall(RegisterCreatureEvent, entry, 5, OnSoulSpawn) -- 5 = ON_SPAWN
    if ok then registered = registered + 1
    else break end -- entries are contiguous; stop at first miss
end

print("[ai-mmo] soul_jobs.lua loaded; emote loops registered for " .. registered .. " soul entries")
