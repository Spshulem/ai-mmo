--[[
  Bounded group/dungeon adapter for mapped soul Playerbots.

  This is a library consumed by playerbot_bridge.lua. It never registers a
  competing whisper hook and never executes model-authored text. Every native
  command is selected from the closed allowlist verified against the pinned
  mod-playerbots revision.
--]]

AI_MMO.playerbot_group = AI_MMO.playerbot_group or {}
local group = AI_MMO.playerbot_group

local COMMAND_TIMEOUT_MS = 5000
local POLL_MS = 250
local FANOUT_DELAY_MS = 350
local FANOUT_RANGE = 120
local FANOUT_SCAN_LIMIT = 16
local MAX_PARTY_BOTS = 4
local SYNTHETIC = {}
local PENDING = {}
-- ALE does not expose PlayerbotAI::GetMaster. Preserve a conservative proof
-- only when this adapter issued the pinned lfg command that, on successful
-- AcceptInvitationAction, sets the requester as the random bot's master.
local OWNERSHIP = {}
local OWNERSHIP_CANDIDATE = {}

local COMMANDS = { invite = true, ["lfg 5"] = true, follow = true, leave = true }

local function player_guid(player)
    if type(player) == "number" then return player end
    if not player or not player.GetGUIDLow then return nil end
    local ok, guid = pcall(function() return player:GetGUIDLow() end)
    return ok and tonumber(guid) or nil
end

local function normalize(message)
    return (message or ""):lower():gsub("^%s+", ""):gsub("%s+$", ""):gsub("%s+", " ")
end

local function actor_key(sender, bot)
    if not sender or not bot then return nil end
    return tostring(sender:GetGUIDLow()) .. ":" .. tostring(bot:GetGUIDLow())
end

local function safe_bool(fn)
    local ok, value = pcall(fn)
    return ok and value == true
end

-- Eluna Player userdata belongs to the event that produced it. Delayed timers
-- and HTTP callbacks retain only the low GUID, then resolve the current object.
local function resolve_live_player(playerOrGuid)
    local guid = player_guid(playerOrGuid)
    if not guid then return nil end
    if type(playerOrGuid) ~= "number" and
       safe_bool(function() return playerOrGuid:IsInWorld() end) then
        return playerOrGuid
    end
    if GetPlayerByGUID then
        local ok, player = pcall(function() return GetPlayerByGUID(guid) end)
        if ok and player and safe_bool(function() return player:IsInWorld() end) then return player end
    end
    for _, player in ipairs(GetPlayersInWorld and GetPlayersInWorld() or {}) do
        if player_guid(player) == guid and safe_bool(function() return player:IsInWorld() end) then return player end
    end
    return nil
end

local function safe_distance(a, b)
    local distance = nil
    pcall(function() distance = a:GetDistance(b) end)
    return tonumber(distance)
end

local function player_group(player)
    if not player or not player.GetGroup then return nil end
    local ok, value = pcall(function() return player:GetGroup() end)
    return ok and value or nil
end

local function same_group(sender, bot)
    local senderGroup = player_group(sender)
    local botGroup = player_group(bot)
    return senderGroup ~= nil and botGroup ~= nil and senderGroup == botGroup
end

local function sender_is_leader(sender, activeGroup)
    if not sender or not activeGroup or not activeGroup.IsLeader or not sender.GetGUID then return false end
    return safe_bool(function() return activeGroup:IsLeader(sender:GetGUID()) end)
end

local function sender_is_gm(sender)
    local rank = 0
    pcall(function() rank = sender:GetGMRank() end)
    return tonumber(rank) ~= nil and tonumber(rank) >= 2
end

function group.snapshot(sender, bot)
    local senderGroup = player_group(sender)
    local botGroup = player_group(bot)
    local grouped = senderGroup ~= nil and botGroup ~= nil and senderGroup == botGroup
    local activeGroup = grouped and senderGroup or botGroup or senderGroup
    local key = actor_key(sender, bot)
    local leader = grouped and sender_is_leader(sender, activeGroup) or false
    local candidateExpires = key and OWNERSHIP_CANDIDATE[key] or nil
    if not grouped and key then OWNERSHIP[key] = nil end
    if grouped and leader and candidateExpires and candidateExpires >= os.time() then
        OWNERSHIP[key] = true
        OWNERSHIP_CANDIDATE[key] = nil
    elseif candidateExpires and candidateExpires < os.time() then
        OWNERSHIP_CANDIDATE[key] = nil
    end
    local snapshot = {
        grouped = grouped,
        bot_in_other_group = botGroup ~= nil and not grouped,
        sender_is_leader = leader,
        allow_all_proven = grouped and leader and
            (sender_is_gm(sender) or (key and OWNERSHIP[key] == true)) or false,
        in_lfg = false,
        in_dungeon = false,
        member_count = 0,
        members = {},
    }
    if activeGroup and activeGroup.GetMembers then
        local ok, members = pcall(function() return activeGroup:GetMembers() end)
        if ok and members then
            for _, member in ipairs(members) do
                if member then
                    snapshot.member_count = snapshot.member_count + 1
                    snapshot.members[#snapshot.members + 1] = member:GetName() or "?"
                end
            end
        end
    end
    if activeGroup and activeGroup.IsLFGGroup then
        snapshot.in_lfg = safe_bool(function() return activeGroup:IsLFGGroup() end)
    end
    if not snapshot.in_lfg then
        snapshot.in_lfg = safe_bool(function() return bot:IsUsingLfg() end) or
            safe_bool(function() return sender:IsUsingLfg() end)
    end
    snapshot.in_dungeon = safe_bool(function() return bot:InRandomLfgDungeon() end) or
        safe_bool(function() return sender:InRandomLfgDungeon() end)
    if not snapshot.in_dungeon then
        local map = nil
        pcall(function() map = bot:GetMap() end)
        snapshot.in_dungeon = map ~= nil and map.IsDungeon and
            safe_bool(function() return map:IsDungeon() end) or false
    end
    return snapshot
end

function group.classify(message)
    local text = normalize(message)
    if text == "" or #text > 500 then return nil end
    if text:find("party status", 1, true) or text:find("group status", 1, true) or
       text:find("lfg status", 1, true) or text:find("dungeon status", 1, true) or
       text:find("who is in the party", 1, true) or text:find("who's in the party", 1, true) then
        return { kind = "status" }
    end
    if text:find("leave the party", 1, true) or text:find("leave our party", 1, true) or
       text:find("leave the group", 1, true) or text:find("quit the group", 1, true) or
       text:find("disband", 1, true) then return { kind = "leave" } end
    if text:find("queue", 1, true) or text:find("dungeon finder", 1, true) or
       text == "lfg" or text:find(" lfg", 1, true) or text:find("fill the party", 1, true) or
       text:find("run a dungeon", 1, true) or text:find("run the dungeon", 1, true) or
       text:find("do a dungeon", 1, true) or text:find("dungeon together", 1, true) then
        return { kind = "queue" }
    end
    if text:find("tank", 1, true) or text:find("healer", 1, true) or
       text:find(" dps", 1, true) or text:find("damage role", 1, true) or
       text:find("what role", 1, true) then
        local role = "auto"
        if text:find("tank", 1, true) then role = "tank"
        elseif text:find("heal", 1, true) then role = "healer"
        elseif text:find("dps", 1, true) or text:find("damage", 1, true) then role = "damage" end
        return { kind = "role", role = role }
    end
    if text:find("follow", 1, true) or text:find("come with", 1, true) or
       text:find("stick with", 1, true) or text:find("stay with", 1, true) then return { kind = "follow" } end
    if text:find("invite me", 1, true) or text:find("send me an invite", 1, true) or
       text:find("send me the invite", 1, true) then return { kind = "invite" } end
    if text:find("join my group", 1, true) or text:find("join our group", 1, true) or
       text:find("join my party", 1, true) or text:find("accept my invite", 1, true) or
       text:find("group up", 1, true) then return { kind = "accept" } end
    return nil
end

function group.plan(intent, context)
    if not intent or not intent.kind then return nil end
    context = context or { grouped = false, bot_in_other_group = false, sender_is_leader = false,
        allow_all_proven = false, in_lfg = false, in_dungeon = false, member_count = 0 }
    local decision = { intent = intent, chat_command = nil, completion = "guidance",
        acknowledgement = "I cannot safely do that.", timeout_ms = 1000,
        fanout_limit = 1, follow_after_group = false }
    if intent.kind == "invite" then
        decision.chat_command = (context.grouped or context.bot_in_other_group) and nil or "invite"
        decision.completion = "grouped"
        decision.acknowledgement = context.grouped and "We are already in a party together." or
            (context.bot_in_other_group and "I already belong to another party and cannot invite you." or
            "I will send you a party invitation.")
        decision.timeout_ms = 4000
    elseif intent.kind == "accept" then
        decision.chat_command = (context.grouped or context.bot_in_other_group) and nil or "lfg 5"
        decision.completion = "grouped"
        decision.acknowledgement = context.grouped and "I am already in your party." or
            (context.bot_in_other_group and "I already belong to another party and will not abandon its leader." or
            "I will join if Playerbots accepts the role-balanced slot.")
        decision.timeout_ms = COMMAND_TIMEOUT_MS
    elseif intent.kind == "follow" then
        if context.grouped and context.sender_is_leader and context.allow_all_proven then
            decision.chat_command = "follow"
            decision.completion = "following"
            decision.acknowledgement = "You are the party leader; I will follow you."
            decision.timeout_ms = 4000
        elseif context.grouped and not context.sender_is_leader then
            decision.acknowledgement = "Only my current party leader can direct my follow behavior."
        elseif context.grouped then
            decision.acknowledgement = "You lead this party, but I cannot prove Playerbots ownership after this reload, so I will not issue follow. Re-invite me to establish control."
        elseif context.bot_in_other_group then
            decision.acknowledgement = "I already belong to another party and cannot follow you."
        else
            decision.chat_command = "lfg 5"
            decision.completion = "follow_after_group"
            decision.follow_after_group = true
            decision.acknowledgement = "I will try to join your party first; only then can I follow you as leader."
            decision.timeout_ms = COMMAND_TIMEOUT_MS
        end
    elseif intent.kind == "role" then
        decision.acknowledgement = "Playerbots derives my Dungeon Finder role from class and specialization; there is no safe role override command."
    elseif intent.kind == "queue" then
        decision.chat_command = (context.grouped or context.bot_in_other_group) and nil or "lfg 5"
        decision.completion = (context.grouped or context.bot_in_other_group) and "guidance" or "party_filled"
        decision.fanout_limit = (context.grouped or context.bot_in_other_group) and 1 or MAX_PARTY_BOTS
        decision.acknowledgement = context.grouped and
            "The human party leader must submit Dungeon Finder in the client; I will answer its role check and proposal." or
            (context.bot_in_other_group and "I already belong to another party and will not start a competing party fill." or
            "I will ask up to four nearby mapped souls to fill a role-balanced party; the human leader must submit Dungeon Finder.")
        decision.timeout_ms = (context.grouped or context.bot_in_other_group) and 1000 or COMMAND_TIMEOUT_MS
    elseif intent.kind == "leave" then
        decision.chat_command = context.grouped and "leave" or nil
        decision.completion = "ungrouped"
        decision.acknowledgement = context.grouped and "I will leave the party cleanly." or
            "I am not currently in your party."
        decision.timeout_ms = 4000
    elseif intent.kind == "status" then
        decision.completion = "status"
        if context.in_dungeon then decision.acknowledgement = "The party is inside a dungeon."
        elseif context.in_lfg then decision.acknowledgement = "The party is in Dungeon Finder."
        elseif context.grouped then decision.acknowledgement = "The party has " ..
            tostring(context.member_count or 0) .. " members and is not currently in Dungeon Finder."
        else decision.acknowledgement = "I am not currently in your party." end
    else return nil end
    if decision.chat_command and not COMMANDS[decision.chat_command] then return nil end
    return decision
end

function group.is_synthetic(sender, bot, message)
    local key = actor_key(sender, bot)
    local pending = key and SYNTHETIC[key] or nil
    if not pending then return false end
    if pending.expires_at < os.time() then SYNTHETIC[key] = nil return false end
    if normalize(message) ~= pending.command then return false end
    SYNTHETIC[key] = nil
    return true
end

local function infer_role(player)
    local class = player and player.GetClass and player:GetClass() or 1
    local tree = 0
    pcall(function() tree = player:GetMostPointsTalentTree() end)
    if class == 1 then return tree == 2 and "tank" or "damage" end
    if class == 2 then return tree == 0 and "healer" or (tree == 1 and "tank" or "damage") end
    if class == 5 then return tree == 2 and "damage" or "healer" end
    if class == 6 then return tree == 0 and "tank" or "damage" end
    if class == 7 then return tree == 2 and "healer" or "damage" end
    if class == 11 then return tree == 2 and "healer" or (tree == 1 and "tank" or "damage") end
    return "damage"
end

local function eligible_nearby(sender, candidate)
    if not sender or not candidate or sender == candidate then return false end
    if not candidate.IsInWorld or not candidate:IsInWorld() or not AI_MMO.is_playerbot_session(candidate) then return false end
    if player_group(candidate) ~= nil then return false end
    if safe_bool(function() return candidate:IsInCombat() end) or
       safe_bool(function() return candidate:InBattleground() end) or
       safe_bool(function() return candidate:InBattlegroundQueue() end) then return false end
    local sameTeam = true
    pcall(function() sameTeam = sender:GetTeam() == candidate:GetTeam() end)
    if not sameTeam or math.abs((sender:GetLevel() or 1) - (candidate:GetLevel() or 1)) > 4 then return false end
    local distance = safe_distance(sender, candidate)
    return distance ~= nil and distance <= FANOUT_RANGE
end

local function candidate_sort(sender, primary)
    return function(a, b)
        if a == primary then return true end
        if b == primary then return false end
        local ad, bd = safe_distance(sender, a) or 999999, safe_distance(sender, b) or 999999
        if ad ~= bd then return ad < bd end
        return (a:GetGUIDLow() or 0) < (b:GetGUIDLow() or 0)
    end
end

local function select_role_balanced(sender, primary, candidates)
    local counts = { tank = 0, healer = 0, damage = 0 }
    local senderGroup = player_group(sender)
    if senderGroup and senderGroup.GetMembers then
        local ok, members = pcall(function() return senderGroup:GetMembers() end)
        if ok and members then
            for _, member in ipairs(members) do local role = infer_role(member) counts[role] = counts[role] + 1 end
        end
    else
        local role = infer_role(sender) counts[role] = counts[role] + 1
    end
    local caps = { tank = 1, healer = 1, damage = 3 }
    table.sort(candidates, candidate_sort(sender, primary))
    local selected, used = {}, {}
    for _, wanted in ipairs({ "tank", "healer", "damage", "damage", "damage" }) do
        if #selected >= MAX_PARTY_BOTS then break end
        if counts[wanted] < caps[wanted] then
            for _, candidate in ipairs(candidates) do
                local guid = candidate:GetGUIDLow()
                if not used[guid] and infer_role(candidate) == wanted then
                    used[guid] = true selected[#selected + 1] = candidate counts[wanted] = counts[wanted] + 1
                    break
                end
            end
        end
    end
    for _, candidate in ipairs(candidates) do
        if #selected >= MAX_PARTY_BOTS then break end
        local guid = candidate:GetGUIDLow()
        if not used[guid] then used[guid] = true selected[#selected + 1] = candidate end
    end
    return selected
end

local function collect_fill_candidates(sender, primary, callback)
    local senderGuid = player_guid(sender)
    local primaryGuid = player_guid(primary)
    local candidates, seen = {}, {}
    local function add(candidate)
        if candidate and eligible_nearby(sender, candidate) then
            local guid = candidate:GetGUIDLow()
            if not seen[guid] and #candidates < FANOUT_SCAN_LIMIT then
                seen[guid] = true candidates[#candidates + 1] = candidate
            end
        end
    end
    add(primary)
    local nearby = sender:GetPlayersInRange(FANOUT_RANGE) or {}
    table.sort(nearby, candidate_sort(sender, primary))
    for _, candidate in ipairs(nearby) do add(candidate) end
    local candidateGuids = {}
    for _, candidate in ipairs(candidates) do candidateGuids[#candidateGuids + 1] = player_guid(candidate) end
    local mappedGuids, index = {}, 1
    local function next_candidate()
        local candidateGuid = candidateGuids[index] index = index + 1
        if not candidateGuid then
            local liveSender = resolve_live_player(senderGuid)
            local livePrimary = resolve_live_player(primaryGuid)
            if not liveSender or not livePrimary then callback({}) return end
            local mapped = {}
            for _, guid in ipairs(mappedGuids) do
                local candidate = resolve_live_player(guid)
                if candidate and eligible_nearby(liveSender, candidate) then mapped[#mapped + 1] = candidate end
            end
            callback(select_role_balanced(liveSender, livePrimary, mapped))
            return
        end
        local candidate = resolve_live_player(candidateGuid)
        if not candidate then next_candidate() return end
        AI_MMO.find_playerbot_soul_async(candidate, function(soulId)
            local liveSender = resolve_live_player(senderGuid)
            local liveCandidate = resolve_live_player(candidateGuid)
            if soulId and liveSender and liveCandidate and eligible_nearby(liveSender, liveCandidate) then
                mappedGuids[#mappedGuids + 1] = candidateGuid
            end
            next_candidate()
        end)
    end
    next_candidate()
end

local function send_command(sender, bot, command)
    if not COMMANDS[command] or not sender or not bot or not AI_MMO.cached_playerbot_soul(bot) then
        return false, "unverified_bot"
    end
    local key = actor_key(sender, bot)
    SYNTHETIC[key] = { command = normalize(command), expires_at = os.time() + 2 }
    local ok, err = pcall(function() sender:Whisper(command, 0, bot) end)
    if not ok then SYNTHETIC[key] = nil return false, tostring(err) end
    if command == "lfg 5" then OWNERSHIP_CANDIDATE[key] = os.time() + 10 end
    return true, nil
end

local function send_followup(bot, sender, text)
    if not bot or not sender or not bot.IsInWorld or not sender.IsInWorld or
       not bot:IsInWorld() or not sender:IsInWorld() then return end
    pcall(function()
        bot:SendWhisperToPlayer(AI_MMO.client_text("[Party] " .. text), sender)
    end)
end

-- Persist only observed outcomes. The callback captures primitive values so an
-- asynchronous HTTP response can never retain invalidated Eluna userdata.
local function record_group_outcome(bot, outcome, decision, snapshot)
    if not bot or not bot.GetGUIDLow or not AI_MMO.sidecar_post_async then return end
    snapshot = snapshot or { member_count = 0, in_lfg = false, in_dungeon = false }
    local botGuid = bot:GetGUIDLow()
    local botName = bot:GetName() or tostring(botGuid)
    local command = decision and decision.chat_command or nil
    if not command and decision and COMMANDS[decision.command] then command = decision.command end
    if AI_MMO.adapter_owns("group") and AI_MMO.adapter then
        if decision and decision.correlation_id then
            AI_MMO.adapter.emit({
                kind = "group.outcome", bot = AI_MMO.adapter.player_ref(bot),
                correlation_id = decision.correlation_id, outcome = outcome,
                completion = decision.completion or "guidance", command = command,
                member_count = snapshot.member_count or 0,
                in_lfg = snapshot.in_lfg == true, in_dungeon = snapshot.in_dungeon == true,
            })
        end
        return
    end
    AI_MMO.sidecar_post_async("/playerbot/group-event", {
        character_guid = botGuid,
        outcome = outcome,
        completion = decision and decision.completion or "guidance",
        command = command,
        member_count = snapshot.member_count or 0,
        in_lfg = snapshot.in_lfg == true,
        in_dungeon = snapshot.in_dungeon == true,
        correlation_id = decision and decision.correlation_id or nil,
    }, nil, function(status)
        local statusCode = tonumber(status) or 0
        if statusCode < 200 or statusCode >= 300 then
            print(string.format("[ai-mmo] group outcome persistence failed bot=%s outcome=%s status=%s",
                botName, outcome, tostring(status)))
        end
    end)
end

local function observed_completion(pending, liveBot)
    local sender = resolve_live_player(pending.sender_guid)
    if not sender then return false, nil, nil end
    local snapshot = group.snapshot(sender, liveBot)
    if pending.completion == "grouped" then return snapshot.grouped, snapshot, sender end
    if pending.completion == "ungrouped" then return not snapshot.grouped, snapshot, sender end
    if pending.completion == "party_filled" then return snapshot.member_count >= 5, snapshot, sender end
    if pending.completion == "follow_after_group" then
        if snapshot.grouped and snapshot.sender_is_leader and snapshot.allow_all_proven and
           not pending.follow_issued then
            local ok = send_command(sender, liveBot, "follow")
            pending.follow_issued = ok
            pending.completion = "following"
            pending.initial_distance = safe_distance(sender, liveBot)
        end
        return false, snapshot, sender
    end
    if pending.completion == "following" then
        if not snapshot.grouped or not snapshot.sender_is_leader then return false, snapshot, sender end
        local distance = safe_distance(sender, liveBot)
        local movedCloser = distance and pending.initial_distance and distance <= pending.initial_distance - 2
        return distance ~= nil and (distance <= 8 or movedCloser), snapshot, sender
    end
    return false, snapshot, sender
end

local function begin_poll(sender, bot, decision, commandLabel)
    local key = actor_key(sender, bot)
    local timeoutMs = math.max(500, math.min(COMMAND_TIMEOUT_MS, tonumber(decision.timeout_ms) or COMMAND_TIMEOUT_MS))
    local senderGuid = player_guid(sender)
    PENDING[key] = { sender_guid = senderGuid, command = commandLabel or decision.chat_command,
        chat_command = decision.chat_command, completion = decision.completion,
        deadline = os.time() + math.ceil(timeoutMs / 1000),
        initial_distance = safe_distance(sender, bot), follow_issued = decision.completion == "following" }
    local repeats = math.max(1, math.ceil(timeoutMs / POLL_MS))
    bot:RegisterEvent(function(_event, _delay, remaining, liveBot)
        local pending = PENDING[key]
        if not pending then return end
        local complete, snapshot, liveSender = observed_completion(pending, liveBot)
        if not snapshot or not liveSender then
            PENDING[key] = nil
            return
        end
        if complete then
            PENDING[key] = nil
            record_group_outcome(liveBot, "completed", pending, snapshot)
            send_followup(liveBot, liveSender, string.format("complete — %d/5 members; Dungeon Finder=%s; dungeon=%s.",
                snapshot.member_count or 0, snapshot.in_lfg and "yes" or "no", snapshot.in_dungeon and "yes" or "no"))
            print(string.format("[ai-mmo] playerbot group command acknowledged bot=%s command=%s status=complete",
                liveBot:GetName() or "?", pending.command or "?"))
            return
        end
        if remaining == 1 or os.time() >= pending.deadline then
            PENDING[key] = nil
            record_group_outcome(liveBot, "timeout", pending, snapshot)
            send_followup(liveBot, liveSender, string.format("timed out with observed state %d/5 members; Dungeon Finder=%s; dungeon=%s.",
                snapshot.member_count or 0, snapshot.in_lfg and "yes" or "no", snapshot.in_dungeon and "yes" or "no"))
            print(string.format("[ai-mmo] playerbot group command acknowledged bot=%s command=%s status=timeout",
                liveBot:GetName() or "?", pending.command or "?"))
        end
    end, POLL_MS, repeats)
end

function group.dispatch(sender, bot, decision)
    if not sender or not bot or not sender.IsInWorld or not bot.IsInWorld or
       not sender:IsInWorld() or not bot:IsInWorld() then
        return { status = "rejected", acknowledgement = "The player or bot is unavailable." }
    end
    if AI_MMO.is_playerbot_session(sender) or not AI_MMO.cached_playerbot_soul(bot) then
        record_group_outcome(bot, "rejected", decision, group.snapshot(sender, bot))
        return { status = "rejected", acknowledgement = "Only a real player may direct a verified mapped soul bot." }
    end
    if not decision or (decision.chat_command and not COMMANDS[decision.chat_command]) then
        record_group_outcome(bot, "rejected", decision, group.snapshot(sender, bot))
        return { status = "rejected", acknowledgement = "The requested command is outside the pinned allowlist." }
    end
    if not decision.chat_command then
        local snapshot = group.snapshot(sender, bot)
        local outcome = "completed"
        if decision.completion == "grouped" and not snapshot.grouped then outcome = "rejected" end
        if decision.completion == "ungrouped" and snapshot.grouped then outcome = "rejected" end
        record_group_outcome(bot, outcome, decision, snapshot)
        return { status = "guidance", acknowledgement = decision.acknowledgement }
    end
    local key = actor_key(sender, bot)
    if PENDING[key] then
        record_group_outcome(bot, "rejected", decision, group.snapshot(sender, bot))
        return { status = "busy", acknowledgement = "A prior party action is still pending." }
    end
    if (decision.fanout_limit or 1) > 1 then
        local senderGuid = player_guid(sender)
        local botGuid = player_guid(bot)
        collect_fill_candidates(sender, bot, function(candidates)
            local liveSender = resolve_live_player(senderGuid)
            local liveBot = resolve_live_player(botGuid)
            if not liveSender or not liveBot then return end
            if #candidates == 0 then
                record_group_outcome(liveBot, "rejected", decision, group.snapshot(liveSender, liveBot))
                send_followup(liveBot, liveSender, "no eligible mapped soul bots were nearby.")
                return
            end
            begin_poll(liveSender, liveBot, decision, "lfg 5 fanout")
            for index, candidate in ipairs(candidates) do
                candidate:RegisterEvent(function(_event, _delay, _remaining, candidateBot)
                    local currentSender = resolve_live_player(senderGuid)
                    local currentBot = resolve_live_player(botGuid)
                    if not currentSender or not currentBot then return end
                    if group.snapshot(currentSender, currentBot).member_count >= 5 then return end
                    local ok, err = send_command(currentSender, candidateBot, "lfg 5")
                    if not ok then print(string.format("[ai-mmo] Playerbot party-fill candidate rejected bot=%s error=%s",
                        candidateBot:GetName() or "?", tostring(err))) end
                end, (index - 1) * FANOUT_DELAY_MS + 1, 1)
            end
        end)
        return { status = "collecting", acknowledgement = decision.acknowledgement }
    end
    local ok, err = send_command(sender, bot, decision.chat_command)
    if not ok then
        record_group_outcome(bot, "rejected", decision, group.snapshot(sender, bot))
        send_followup(bot, sender, "the bounded Playerbots command was rejected before dispatch.")
        return { status = "failed", acknowledgement = tostring(err) }
    end
    begin_poll(sender, bot, decision)
    return { status = "dispatched", acknowledgement = decision.acknowledgement }
end

function group.handle_whisper(sender, bot, message)
    if group.is_synthetic(sender, bot, message) then return { synthetic = true } end
    local intent = group.classify(message)
    if not intent then return nil end
    local context = group.snapshot(sender, bot)
    local decision = group.plan(intent, context)
    if not decision then return nil end
    return { synthetic = false, intent = intent, context = context, decision = decision,
        dispatch = function() return group.dispatch(sender, bot, decision) end }
end

print("[ai-mmo] playerbot_group.lua loaded; observed invite/lfg/follow/leave adapter ready")
