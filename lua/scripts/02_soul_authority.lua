-- Soul-owned semantic decisions. Candidate discovery never grants execution.
-- This migration adapter covers directed conversation; other native schedulers
-- remain explicitly legacy until their authority gates are installed.
AI_MMO.soul_authority={}
local A=AI_MMO.soul_authority
local pending={}
local Chat=AI_MMO.chat_runtime
-- Public installs retain normal Playerbot autonomy by default. Once the
-- continuous-soul runtime is explicitly enabled, every mapped soul routes
-- directed conversation through the same durable, fenced decision path as
-- the canaries. Candidate discovery still grants no execution authority.
function A.enabled(bot)
    if os.getenv('AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED')=='1' then return true end
    local wanted=tostring(bot:GetGUIDLow())
    for id in (os.getenv('AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS') or ''):gmatch('%d+') do
        if id==wanted then return true end
    end
    return false
end

function A.snapshot(p,b)
    local g=AI_MMO.playerbot_group
    local s=g and g.snapshot(p,b) or {}
    local group=b:GetGroup()
    local members={}
    if group then
        for _,m in ipairs(group:GetMembers() or {}) do members[#members+1]=m:GetGUIDLow() end
    end
    table.sort(members)
    local leader=0
    if group then pcall(function()leader=group:GetLeaderGUID():GetCounter()end) end
    local selected=0
    pcall(function()local t=p:GetSelection();if t then selected=t:GetGUIDLow()end end)
    return table.concat({Chat.scope(p),Chat.scope(b),p:GetGUIDLow(),b:GetGUIDLow(),
        tostring(p:IsAlive()),tostring(b:IsAlive()),tostring(p:IsInCombat()),tostring(b:IsInCombat()),
        tostring(s.grouped),tostring(s.bot_in_other_group),tostring(s.sender_is_leader),
        tostring(s.allow_all_proven),leader,selected,table.concat(members,','),
        tostring(Chat.near(p,b,15)),tostring(Chat.near(p,b,25))},'|')
end

local function candidates(p,b)
    local options,actions={},{}
    local g=AI_MMO.playerbot_group
    if g and not (AI_MMO.is_playerbot_session and AI_MMO.is_playerbot_session(p)) then
        local s=g.snapshot(p,b)
        for _,kind in ipairs({'invite','accept','follow','leave'}) do
            local allowed=(kind=='invite' or kind=='accept') and not s.grouped and not s.bot_in_other_group
                or kind=='follow' and s.grouped and s.sender_is_leader and s.allow_all_proven
                or kind=='leave' and s.grouped
            if allowed then
                local plan=g.plan({kind=kind},s)
                if plan and plan.chat_command and not plan.follow_after_group and plan.fanout_limit==1 then
                    options[#options+1]={action=kind,description=plan.acknowledgement}
                    actions[kind]=plan
                end
            end
        end
    end
    if AI_MMO.soul_duel and os.getenv('AI_MMO_SOUL_DUEL_ENABLED')=='1' and Chat.near(p,b,15)
      and p:IsAlive() and b:IsAlive() and not p:IsInCombat() and not b:IsInCombat() then
        options[#options+1]={action='duel',description='Attempt a native duel challenge to this player here now; they must consent.'}
        actions.duel=true
    end
    return options,actions
end

function A.handle(p,b,message,channel,id,send)
    local nativeOk,nativeStatus=pcall(function()return b:ReadSoulChatAuthority()end)
    if not nativeOk or not nativeStatus then
        p:SendBroadcastMessage('Soul control is unavailable; this request cannot approve a native action.')
        return true
    end
    local key=b:GetGUIDLow()
    if pending[key] then
        -- Explicit transport status, not invented soul dialogue or acceptance.
        p:SendBroadcastMessage('That player is processing an earlier message. Please try again shortly.')
        return true
    end
    local pRef,bRef=Chat.capture(p),Chat.capture(b)
    if not pRef or not bRef then return true end
    local snapshot=A.snapshot(p,b)
    local nativeContext
    if type(b.ReadSoulDirectedChatContext)=='function' then
        local ok,value=pcall(b.ReadSoulDirectedChatContext,b,p,channel)
        if ok and type(value)=='table' and type(value.snapshot)=='string' then
            value.actor_generation=Chat.generation(b);nativeContext=value
        end
    end
    local requestSnapshot=nativeContext and (snapshot..'|'..nativeContext.snapshot) or snapshot
    local options=candidates(p,b)
    local lines={}
    for _,line in ipairs(Chat.context(b) or {}) do
        lines[#lines+1]=tostring(line.speaker)..': '..tostring(line.text)
    end
    if AI_MMO.soul_progress then lines[#lines+1]=AI_MMO.soul_progress.describe(b) end
    local job={stage='deciding'};pending[key]=job
    local function finish()if pending[key]==job then pending[key]=nil end end
    local function unavailable(reason)
        if pending[key]~=job then return end
        local player=Chat.resolve(pRef)
        if player then player:SendBroadcastMessage(reason) end
        finish()
    end
    local function deliver(bot,player,line)
        local ok,result,witness=pcall(send,bot,player,line,nativeContext,id)
        if type(witness)=='table' then witness.actor_generation=Chat.generation(bot) else witness=nil end
        local receipt={
            decision_id=id,character_guid=key,player_guid=pRef.guid,
            outcome=ok and result==true and 'native_accepted' or 'unknown',
            native_witness=ok and result==true and witness or nil,
        }
        -- Retry this immutable evidence only. Never repeat speech or gameplay.
        local tries=0
        local publish
        publish=function()
            tries=tries+1
            local finished=false
            local function done(status)
                if finished then return end;finished=true
                if (not status or status==0 or status>=500 or status==408 or status==429) and tries<5 then
                    CreateLuaEvent(publish,math.min(2^tries,30)*1000,1)
                end
            end
            local invoked,queued=pcall(AI_MMO.sidecar_post_async,'/soul/authority/delivery',receipt,nil,done)
            if not invoked or queued==false then done(0) end
            CreateLuaEvent(function()done(0)end,12000,1)
        end
        publish()
    end
    local function actors()
        local player,bot=Chat.resolve(pRef),Chat.resolve(bRef)
        if pending[key]~=job or not player or not bot then return end
        if A.snapshot(player,bot)~=snapshot then return end
        if nativeContext then
            local ok,current=pcall(bot.ReadSoulDirectedChatContext,bot,player,channel)
            if not ok or type(current)~='table' or current.snapshot~=nativeContext.snapshot
                or Chat.generation(bot)~=nativeContext.actor_generation then return end
        end
        if channel=='say' then
            local selected=player:GetSelection()
            if not selected or selected:GetGUIDLow()~=key or not Chat.near(player,bot,25) then return end
        end
        return player,bot
    end
    Chat.attend(b,120)
    AI_MMO.sidecar_post_async('/soul/authority/decide',{
        decision_id=id,character_guid=key,player_guid=p:GetGUIDLow(),channel=channel,
        message=message,snapshot=requestSnapshot,chat_observation=nativeContext,
        context=table.concat(lines,'\n'):sub(1,4000),options=options,
    },nil,function(code,raw)
        if pending[key]~=job or job.stage~='deciding' then return end
        job.stage='decided'
        local player,bot=actors()
        if not player then unavailable('The situation changed while the soul was thinking; no new action was dispatched. Please try again.');return end
        if code~=200 or not raw then
            player:SendBroadcastMessage('Soul response unavailable; no new action was approved.')
            finish();return
        end
        local choice=AI_MMO.json_get_string(raw,'choice')
        local action=AI_MMO.json_get_string(raw,'action')
        local line=AI_MMO.json_get_string(raw,'say')
        if not line or line=='' then unavailable('The soul returned no usable response; no new action was dispatched.');return end
        if choice~='accept' then deliver(bot,player,line);finish();return end
        local _,fresh=candidates(player,bot)
        if not action or not fresh[action] then unavailable('That action is no longer available; nothing was dispatched.');return end
        job.stage='claiming'
        AI_MMO.sidecar_post_async('/soul/authority/claim',{
            decision_id=id,character_guid=key,player_guid=pRef.guid,snapshot=requestSnapshot,
        },nil,function(claimCode,claimRaw)
            if pending[key]~=job or job.stage~='claiming' then return end
            job.stage='claimed'
            local currentPlayer,currentBot=actors()
            if not currentPlayer or claimCode~=200 or not claimRaw
              or AI_MMO.json_get_string(claimRaw,'action')~=action then unavailable('The action approval expired or could not be claimed; nothing was dispatched.');return end
            local _,current=candidates(currentPlayer,currentBot)
            if not current[action] then unavailable('That action is no longer available; nothing was dispatched.');return end
            local outcome='rejected'
            -- Claim is one-shot; a callback failure never retries native effects.
            local ok=pcall(function()
                if action=='duel' then
                    AI_MMO.soul_duel.handle(currentPlayer,currentBot,'duel me here',id,true)
                    -- The duel adapter has its own asynchronous claim and native
                    -- event receipts. Starting it is not dispatch acceptance.
                    outcome='unknown'
                else
                    local plan=current[action];plan.correlation_id=id;plan.soul_decision_id=id
                    local result=AI_MMO.playerbot_group.dispatch(currentPlayer,currentBot,plan)
                    outcome=result and result.status=='dispatched' and 'issued' or 'rejected'
                    -- Never speak an acceptance before the native permit path
                    -- accepts the command. Acceptance is still not completion.
                    if outcome=='issued' then deliver(currentBot,currentPlayer,line) end
                end
            end)
            AI_MMO.sidecar_post_async('/soul/authority/receipt',{
                decision_id=id,character_guid=key,player_guid=pRef.guid,outcome=ok and outcome or 'unknown',
            },nil,function()end)
            if not ok or outcome=='rejected' then
                unavailable('Native dispatch failed or is uncertain; the action was not confirmed and will not be retried automatically.')
            end
            finish()
        end)
    end)
    CreateLuaEvent(function()unavailable('The soul request timed out; no action is confirmed. It will not be retried automatically.')end,60000,1)
    return true
end
local configured=0
for _ in (os.getenv('AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS') or ''):gmatch('%d+') do configured=configured+1 end
local scope=os.getenv('AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED')=='1' and 'all_mapped_opt_in' or 'canary_only'
print('[ai-mmo] soul_authority loaded; scope='..scope..'; configured_chat_canary='..configured..'; callback_phases=true; acceptance_after_dispatch=true')
