-- Explicit requests bypass fictional persona actions. Native duel events are
-- the only evidence of request/start/end. No forced acceptance or teleporting.
local D={active={}}
AI_MMO.soul_duel=D
local Chat=AI_MMO.chat_runtime
function D.is_request(text)
    local s=(text or ''):lower():gsub('[%?!%.]',''):gsub('^%s+',''):gsub('%s+$',''):gsub('%s+',' ')
    return s=='duel' or s=='duel me' or s=='duel me here' or s=='duel me now'
        or s=='can we duel' or s=='can you duel me' or s=='lets duel' or s=="let's duel"
end
function D.is_related(text)
    return (text or ''):lower():find('%f[%a]duel%a*%f[%A]')~=nil
end
local function say(bot,player,text)
    pcall(function()bot:SendChatMessageToPlayer(7,0,AI_MMO.client_text(text),player)end)
end
local function actors(job)
    local player,bot=Chat.resolve(job.player),Chat.resolve(job.bot)
    if not player or not bot then return end
    return player,bot
end
local function release(bot)
    if Chat.release_attention then Chat.release_attention(bot) end
    Chat.attend(bot,30)
end
local function eligible(player,bot)
    return Chat.near(player,bot,15) and player:IsAlive() and bot:IsAlive()
        and not player:IsInCombat() and not bot:IsInCombat()
end
local function receipt(job,state)
    job.receipts[#job.receipts+1]=state
    if job.sending then return end
    local function drain()
        local nextState=job.receipts[1]
        if not nextState then job.sending=false;return end
        job.sending=true
        AI_MMO.sidecar_post_async('/playerbot/duel/receipt',{
            intent_id=job.id,character_guid=job.bot.guid,player_guid=job.player.guid,state=nextState,
        },nil,function(code)
            if code<200 or code>=300 then
                -- Stop rather than reorder later evidence after a missing receipt.
                job.sending=false;job.receipts={};job.receiptFailed=true
                print('[ai-mmo] duel receipt persistence failed');return
            end
            table.remove(job.receipts,1);drain()
        end)
    end
    if not job.receiptFailed then drain() end
end
function D.handle(player,bot,text,id,approved)
    if not D.is_related(text) then return false end
    if AI_MMO.soul_authority and AI_MMO.soul_authority.enabled(bot) and not approved then
        return AI_MMO.soul_authority.handle(player,bot,text,'whisper',id,say)
    end
    Chat.attend(bot,120)
    if not D.is_request(text) then
        say(bot,player,"if you want to challenge me here, use /duel or say 'duel me here'; no new challenge sent")
        return true
    end
    if os.getenv('AI_MMO_SOUL_DUEL_ENABLED')~='1' then
        say(bot,player,"can't start a duel from chat yet - challenge me directly");return true
    end
    local previous=D.active[bot:GetGUIDLow()]
    if previous then say(bot,player,'still handling a duel request - give me a moment');return true end
    if not eligible(player,bot) then
        say(bot,player,"need to be nearby, alive and out of combat to duel");return true
    end
    local job={id=id,player=Chat.capture(player),bot=Chat.capture(bot),state='claiming',receipts={}}
    D.active[job.bot.guid]=job
    CreateLuaEvent(function()
        if D.active[job.bot.guid]~=job then return end
        D.active[job.bot.guid]=nil
        local _,b=actors(job);if b then release(b) end
        if job.state~='claiming' then receipt(job,'indeterminate') end
    end,600000,1)
    AI_MMO.sidecar_post_async('/playerbot/duel/claim',{
        intent_id=id,character_guid=job.bot.guid,player_guid=job.player.guid,
    },nil,function(code,response)
        local livePlayer,liveBot=actors(job)
        if D.active[job.bot.guid]~=job or job.state~='claiming' then return end
        if code<200 or code>=300 or not response or not response:find('"dispatch"%s*:%s*true') then
            D.active[job.bot.guid]=nil
            if livePlayer then say(liveBot,livePlayer,"can't confirm a new challenge right now - try challenging me directly") end
            return
        end
        job.state='claimed'
        if not livePlayer or not eligible(livePlayer,liveBot) then
            receipt(job,'indeterminate');D.active[job.bot.guid]=nil;return
        end
        Chat.attend(liveBot,600)
        -- Native spell performs area/duel checks and asks the human to accept.
        -- Its return value is NOT a request receipt; event9 below is.
        pcall(function()liveBot:CastSpell(livePlayer,7266,false)end)
        CreateLuaEvent(function()
            if D.active[job.bot.guid]~=job or job.state~='claimed' then return end
            receipt(job,'indeterminate');D.active[job.bot.guid]=nil
            local p,b=actors(job)
            if p then release(b);say(b,p,"couldn't start a duel here - try challenging me directly") end
        end,5000,1)
    end)
    return true
end
local function match(a,b)
    local job=D.active[a:GetGUIDLow()] or D.active[b:GetGUIDLow()]
    if not job then return end
    local p,bot=actors(job)
    if p and ((p==a and bot==b) or (p==b and bot==a)) then return job,p,bot end
end
RegisterPlayerEvent(9,function(_,target,challenger)
    local job,p,b=match(target,challenger)
    if not job or challenger~=b or job.state~='claimed' then return end
    job.state='requested';receipt(job,'requested');say(b,p,'duel request sent - accept when ready')
end)
RegisterPlayerEvent(10,function(_,a,b)
    local job,p,bot=match(a,b)
    if not job or job.state~='requested' then return end
    job.state='started';Chat.attend(bot,600);receipt(job,'started');say(bot,p,'gl hf')
end)
RegisterPlayerEvent(11,function(_,winner,loser,kind)
    local job,p,bot=match(winner,loser)
    if not job then return end
    local state=(job.state=='started' and (kind==1 or kind==2)) and 'completed' or 'interrupted'
    receipt(job,state);D.active[job.bot.guid]=nil;release(bot)
    say(bot,p,state=='completed' and 'gg' or 'looks like that duel got cancelled')
end)
