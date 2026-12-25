-- Private synthetic-public delivery evidence. No model calls, world actions,
-- whispers or human text. Seven fixed daily slots; data lives outside Git.
local A={day=nil,roots={},ids={},rootCount=0,rows=0,blocked=false}
AI_MMO.community_audit=A
local base='/azerothcore/env/dist/logs/'
local gate=io.open(base..'ai-mmo-community-audit.enabled','r')
A.enabled=gate~=nil;if gate then gate:close() end
local function path(day)return base..'ai-mmo-community-chat-'..tostring(day%7)..'.jsonl' end
local function uuid(value)
    return type(value)=='string' and #value==36 and value:match('^[0-9a-f%-]+$')~=nil
end
local function reset(day)
    A.day=day;A.roots={};A.ids={};A.rootCount=0;A.rows=0;A.blocked=false
    local file=io.open(path(day),'r')
    local header=file and file:read('*l') or nil
    local prior=header and tonumber(header:match('^{"audit_day":(%d+)}$'))
    if file and prior==day then
        for line in file:lines() do
            local root=line:match('"root_id"%s*:%s*"([0-9a-f%-]+)"')
            local id=line:match('"delivery_id"%s*:%s*"([0-9a-f%-]+)"')
            A.rows=A.rows+1
            if #line>8192 or A.rows>4000 or not uuid(root) or not uuid(id) or A.ids[id] then A.blocked=true;break end
            if not A.roots[root] then A.rootCount=A.rootCount+1;A.roots[root]=0 end
            A.roots[root]=A.roots[root]+1;A.ids[id]=root
            if A.rootCount>500 or A.roots[root]>8 then A.blocked=true;break end
        end
        file:close();return
    end
    if file then file:close() end
    -- A corrupt or future header is not permission to overwrite evidence.
    if header and (not prior or prior>=day-6) then A.blocked=true;return end
    file=io.open(path(day),'w')
    if not file then A.blocked=true;return end
    local permissions=os.execute('chmod 600 '..path(day))
    if permissions~=true and permissions~=0 then file:close();A.blocked=true;return end
    local written=file:write(string.format('{"audit_day":%d}\n',day))
    local closed=file:close();A.blocked=not written or not closed
end
function A.record(e)
    if not A.enabled then return false end
    if e.safe~=true then print('[ai-mmo] community_audit outcome=excluded_context');return false end
    local now=os.time();local day=math.floor(now/86400)
    if type(e.at)~='number' or math.abs(now-e.at)>30 or not uuid(e.delivery_id) or not uuid(e.root_id) or
        (e.parent_id~='' and not uuid(e.parent_id)) or type(e.actor)~='number' or e.actor<=0 or e.actor>4294967295 or e.actor%1~=0 or
        type(e.depth)~='number' or e.depth%1~=0 or e.depth<0 or e.depth>2 or type(e.text)~='string' or #e.text>500 or
        type(e.scope)~='string' or #e.scope>96 or not e.scope:match('^[%d:]+$') then return false end
    if A.day~=day then reset(day) end
    if A.blocked then print('[ai-mmo] community_audit outcome=storage_blocked');return false end
    if A.ids[e.delivery_id] then return false end
    if (e.depth==0 and (e.parent_id~='' or e.root_id~=e.delivery_id)) or
        (e.depth>0 and A.ids[e.parent_id]~=e.root_id) then
        print('[ai-mmo] community_audit outcome=missing_parent');return false
    end
    if A.rows>=4000 or (A.roots[e.root_id] or 0)>=8 or (not A.roots[e.root_id] and A.rootCount>=500) then
        print('[ai-mmo] community_audit outcome=sample_cap');return false
    end
    local file=io.open(path(day),'a')
    if not file then A.blocked=true;print('[ai-mmo] community_audit outcome=write_failed');return false end
    local written=file:write(AI_MMO.json_encode(e)..'\n');local closed=file:close()
    if not written or not closed then A.blocked=true;print('[ai-mmo] community_audit outcome=write_failed');return false end
    if not A.roots[e.root_id] then A.rootCount=A.rootCount+1;A.roots[e.root_id]=0 end
    A.roots[e.root_id]=A.roots[e.root_id]+1;A.ids[e.delivery_id]=e.root_id;A.rows=A.rows+1
    print('[ai-mmo] community_audit outcome=captured')
    return true
end
function A.purge()
    local day=math.floor(os.time()/86400)
    for slot=0,6 do
        local name=base..'ai-mmo-community-chat-'..slot..'.jsonl'
        local file=io.open(name,'r')
        if file then
            local header=file:read('*l');file:close()
            local prior=header and tonumber(header:match('^{"audit_day":(%d+)}$'))
            if prior and prior<day-6 then os.remove(name) end
        end
    end
end
if A.enabled then A.purge();CreateLuaEvent(function()A.purge()end,300000,0) end
