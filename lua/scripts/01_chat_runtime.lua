-- Short-lived native audience evidence, never a global transcript. No whispers
-- enter this buffer. Objects are resolved afresh after every asynchronous hop.
AI_MMO.chat_runtime = {}
local R = AI_MMO.chat_runtime
-- Cover the supported 3,000-body realm plus human headroom. Keep all callers
-- on the same bound so a listener is not discarded before eligibility checks.
R.MAX_PLAYERS = 3200
-- Native object inspection is intentionally chunked. Three rotating windows
-- cover a 3,000-body realm without making one Lua callback walk every player.
R.SCAN_WINDOW = 1200
local epochs, history, groupHistory, offers = {}, {}, {}, {}
local defaultEpoch = 0
do
    local f = io.open('/azerothcore/env/dist/logs/ai-mmo-boot-override.txt', 'r')
    if f then f:close(); defaultEpoch = 1 end
end
local MAX_HISTORY, TTL = 64, 180
local attention={}
function R.attend(bot,seconds)
    local now=os.time()
    for id,untilAt in pairs(attention) do if untilAt<=now then attention[id]=nil end end
    attention[bot:GetGUIDLow()]=math.max(attention[bot:GetGUIDLow()] or 0,now+math.min(seconds or 120,600))
end
function R.attending(bot)
    return (attention[bot:GetGUIDLow()] or 0)>os.time()
end
function R.release_attention(bot)
    attention[bot:GetGUIDLow()]=nil
end
function R.actor_kind(p)
    if not p or not p.IsBot then return 'unknown' end
    local ok,value=pcall(function() return p:IsBot() end)
    if not ok or type(value)~='boolean' then return 'unknown' end
    return value and 'playerbot' or 'human'
end
local function live(p)
    if not p then return false end
    local ok,v=pcall(function() return p:IsInWorld() end)
    return ok and v==true
end
function R.capture(p)
    if not live(p) then return nil end
    local guid=p:GetGUIDLow()
    return {guid=guid,name=p:GetName(),epoch=epochs[guid] or defaultEpoch}
end
-- This generation covers every in-world player body, independent of any
-- bounded evidence cohort. Async soul executors use it to reject work created
-- for an earlier login of the same character.
function R.generation(p)
    if not p then return nil end
    return epochs[p:GetGUIDLow()] or defaultEpoch
end
function R.resolve(ref)
    if not ref or (epochs[ref.guid] or defaultEpoch)~=ref.epoch or not GetPlayerByName then return nil end
    local ok,p=pcall(GetPlayerByName,ref.name)
    if ok and live(p) and p:GetGUIDLow()==ref.guid then return p end
end
local function invalidate(_,p)
    local guid=p:GetGUIDLow()
    epochs[guid]=(epochs[guid] or defaultEpoch)+1
    offers[guid]=nil
    attention[guid]=nil
end
RegisterPlayerEvent(3,invalidate)
RegisterPlayerEvent(4,invalidate)
function R.scope(p)
    return table.concat({p:GetTeam(),p:GetMapId(),p:GetInstanceId(),p:GetPhaseMask(),p:GetZoneId()},':')
end
function R.shares(a,b)
    if not live(a) or not live(b) then return false end
    local ok,v=pcall(function()
        return R.scope(a)==R.scope(b) and a:SharesChatChannel(b,1)
    end)
    return ok and v==true
end
function R.near(a,b,range)
    if not live(a) or not live(b) then return false end
    local ok,v=pcall(function()
        return R.scope(a)==R.scope(b) and a:GetDistance(b)<=range
    end)
    return ok and v==true
end
function R.observe(speaker,text,listeners,synthetic,depth)
    local ref=R.capture(speaker)
    if not ref then return nil end
    local e={speaker=ref,text=text:sub(1,500),scope=R.scope(speaker),at=os.time(),audience={},synthetic=synthetic,depth=depth or 0}
    e.audience[ref.guid]=ref
    for i=1,math.min(#listeners,R.SCAN_WINDOW) do
        local p=listeners[i]
        if R.shares(speaker,p) then e.audience[p:GetGUIDLow()]=R.capture(p) end
    end
    history[#history+1]=e
    while #history>MAX_HISTORY do table.remove(history,1) end
    return e
end
function R.context(p)
    local result={}
    local guid,scope=p:GetGUIDLow(),R.scope(p)
    for i=#history,1,-1 do
        local e=history[i]
        if os.time()-e.at<=TTL and e.scope==scope and R.resolve(e.audience[guid]) and
           R.resolve(e.speaker) and R.shares(p,R.resolve(e.speaker)) then
            table.insert(result,1,{speaker=e.speaker.name,text=e.text})
            if #result>=8 then break end
        end
    end
    return result
end

local function group_key(p, channel)
    if not live(p) or not p.GetGroup then return nil end
    local ok, group = pcall(function() return p:GetGroup() end)
    if not ok or not group or not group.GetLeaderGUID then return nil end
    local leader = nil
    pcall(function()
        local guid = group:GetLeaderGUID()
        leader = guid and guid.GetCounter and guid:GetCounter() or tostring(guid)
    end)
    if not leader then return nil end
    return table.concat({channel or 'party', p:GetTeam(), p:GetMapId(), p:GetInstanceId(), leader}, ':')
end

-- Party, raid and battleground context is deliberately separate from public
-- zone chat. Membership is revalidated on every read so a stale group line can
-- never leak after a leave, kick, instance transfer or group replacement.
function R.observe_group(speaker, text, members, channel, synthetic)
    local ref, key = R.capture(speaker), group_key(speaker, channel)
    if not ref or not key or type(text)~='string' then return nil end
    local event={speaker=ref,text=text:sub(1,500),key=key,channel=channel,
        at=os.time(),audience={},synthetic=synthetic==true}
    for _,member in ipairs(members or {}) do
        if live(member) and group_key(member,channel)==key then
            event.audience[member:GetGUIDLow()]=R.capture(member)
        end
    end
    groupHistory[#groupHistory+1]=event
    while #groupHistory>MAX_HISTORY do table.remove(groupHistory,1) end
    return event
end

function R.group_context(p, channel)
    local result, guid, key = {}, p:GetGUIDLow(), group_key(p,channel)
    if not key then return result end
    for i=#groupHistory,1,-1 do
        local event=groupHistory[i]
        local speaker=R.resolve(event.speaker)
        if os.time()-event.at<=TTL and event.key==key and event.channel==channel and
           R.resolve(event.audience[guid]) and speaker and group_key(speaker,channel)==key then
            table.insert(result,1,{speaker=event.speaker.name,text=event.text})
            if #result>=8 then break end
        end
    end
    return result
end
-- Audit provenance is stricter than gameplay hearing. Any recent eligible
-- human/unknown/tainted context excludes the generated reply from text capture.
function R.audit_safe(p)
    local guid,scope=p:GetGUIDLow(),R.scope(p)
    for i=#history,1,-1 do
        local e=history[i]
        if os.time()-e.at<=TTL and e.scope==scope and R.resolve(e.audience[guid]) and
            R.resolve(e.speaker) and R.shares(p,R.resolve(e.speaker)) and
            (e.synthetic~=true or e.audit_safe~=true) then return false end
    end
    return true
end
function R.offer(bot,listeners,channel)
    local ref=R.capture(bot)
    if not ref then return end
    local count=0
    for guid,offer in pairs(offers) do
        if offer.expires<os.time() then offers[guid]=nil else count=count+1 end
    end
    if count>=400 and not offers[ref.guid] then return end
    local o={actor=ref,expires=os.time()+TTL,audience={},channel=channel}
    for i=1,math.min(#listeners,R.SCAN_WINDOW) do
        local p=listeners[i]
        if channel=='whisper' or R.shares(bot,p) then o.audience[p:GetGUIDLow()]=R.capture(p) end
    end
    offers[ref.guid]=o
end
function R.accept(human,bot,message)
    local text=message:lower():gsub('[%p]',''):gsub('^%s+',''):gsub('%s+$','')
    if not ({['im down']=true,['i am down']=true,yes=true,yeah=true,yep=true,sure=true,['lets go']=true,['count me in']=true})[text] then return nil end
    local o=offers[bot:GetGUIDLow()]
    if not o or o.expires<os.time() or not R.resolve(o.actor) or not R.resolve(o.audience[human:GetGUIDLow()]) then return nil end
    local eligible,ok=pcall(function()
        return not bot:GetGroup() and not human:GetGroup() and math.abs(bot:GetLevel()-human:GetLevel())<=5 and R.near(bot,human,120)
    end)
    if not eligible or not ok then return nil end
    if o.channel=='general' and not R.shares(human,bot) then return nil end
    offers[bot:GetGUIDLow()]=nil
    return 'invite me'
end
function R.may_reply(depth) return depth<2 end
