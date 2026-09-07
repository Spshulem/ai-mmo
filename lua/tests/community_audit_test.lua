local now=20000*86400+100
os.time=function()return now end
function CreateLuaEvent()end
local files,failed,permissions={},false,0
os.execute=function(command)assert(command:match('^chmod 600 /azerothcore/env/dist/logs/ai%-mmo%-community%-chat%-%d.jsonl$'));permissions=permissions+1;return true end
os.remove=function(path)files[path]=nil;return true end
io.open=function(path,mode)
    if path:find('ai%-mmo%-community%-audit.enabled$') then return {close=function()return true end} end
    if failed then return nil end
    if mode=='r' and not files[path] then return nil end
    if mode=='w' then files[path]='' end
    local offset=1
    local function read()
        local text=files[path] or '';if offset>#text then return nil end
        local stop=text:find('\n',offset) or #text+1;local line=text:sub(offset,stop-1);offset=stop+1;return line
    end
    return {read=read,lines=function()return read end,write=function(_,text)files[path]=(files[path] or '')..text;return true end,close=function()return true end}
end
AI_MMO={json_encode=function(e)
    return string.format('{"root_id":"%s","delivery_id":"%s","text":"fixture"}',e.root_id,e.delivery_id)
end}
local function load()assert(loadfile('lua/scripts/08_community_audit.lua'))();return AI_MMO.community_audit end
local function id(n)return string.format('00000000-0000-4000-8000-%012d',n)end
local function event(n,root,parent,depth)
    return {delivery_id=id(n),root_id=id(root or n),parent_id=parent and id(parent) or '',actor=1,depth=depth or 0,
        text='fixture',scope='0:0:0:1:12',at=now,safe=true}
end
local A=load();local e=event(1);e.safe=false
assert(not A.record(e) and permissions==0,'no human-tainted text or file creation')
e.safe=true;assert(A.record(e));assert(not A.record(e),'duplicate native delivery ignored')
assert(A.record(event(2,1,1,1)));assert(A.record(event(3,1,2,2)))
assert(not A.record(event(4,1,99,1)),'unknown parent is not a known conversation')
assert(not A.record(event(5,6,1,1)),'cross-root parent rejected')
A=load();assert(A.rows==0);assert(not A.record(event(1)) and A.rows==3,'restart restores dedup and caps')
local savedPrint=print;print=function()end
for n=10,508 do assert(A.record(event(n))) end
print=savedPrint
assert(A.rootCount==500 and not A.record(event(509)),'root sampling cap')
now=now+86400;assert(A.record(event(600)) and A.rootCount==1,'UTC day rotates budgets')
failed=true;assert(not A.record(event(601)) and A.blocked)
failed=false;assert(not A.record(event(602)),'uncertain storage stays blocked until next day/restart')
now=now+7*86400;A.purge();local count=0;for _ in pairs(files)do count=count+1 end
assert(count==0,'expired text is purged from fixed slots')
print('community audit: privacy, restart dedup, linked turns, bounded capture and retention PASS')
