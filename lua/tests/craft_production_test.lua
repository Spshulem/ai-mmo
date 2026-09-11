local trial='11111111-1111-4111-8111-111111111111'
local getenv,open,time=os.getenv,io.open,os.time
os.getenv=function(k)if k=='LIVING_WORLD_PRODUCTION_TRIAL_ID' then return trial elseif k=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED' then return '1' end return getenv(k) end
local serial=0
io.open=function(path,mode)
    if path=='/proc/sys/kernel/random/uuid' then serial=serial+1;return {read=function()return string.format('22222222-2222-4222-8222-%012d',serial)end,close=function()end}end
    return open(path,mode)
end
local now=20;os.time=function()return now end
local function encode(v)
    if type(v)=='string' then return '"'..v..'"' end
    if type(v)~='table' then return tostring(v) end
    local out={};local array=#v>0
    for k,x in pairs(v) do out[#out+1]=(array and '' or '"'..k..'":')..encode(x) end
    return (array and '[' or '{')..table.concat(out,',')..(array and ']' or '}')
end
local queue,timers,outcomes,casts,generation,stock,output,pending,fail,throwNative,wrongDelta
local player={GetGUIDLow=function()return 70 end,GetMapId=function()return 0 end,GetInstanceId=function()return 0 end,
    GetSkillValue=function()return 25 end,GetItemCount=function(_,id)return id==3371 and stock or output end,
    ReadCraftRecipe=function()return {spell_id=2331,skill_id=171,required_rank=25,reagents={{item_id=3371,count=1}},output={item_id=2455,count=1}} end,
    StartCraftRecipe=function(_,spell,id)
        assert(spell==2331 and id==trial);casts=casts+1;if throwNative then error('ambiguous') end
        local applied=false
        return function()
            if pending then return 'pending' end
            if fail then return 'failed' end
            if not applied then applied=true;stock=stock-(wrongDelta and 0 or 1);output=output+1 end
            return 'succeeded'
        end
    end}
function CreateLuaEvent(fn)timers[#timers+1]=fn end
local function reset()
    queue,timers,outcomes,casts,generation,stock,output,pending,fail,throwNative,wrongDelta={},{},{},0,1,3,0,false,false,false,false
    now=20
    AI_MMO={native_sessions={boot_id=trial,confirmed=function()return true end,enrolled=function()return true end,generation=function()return generation end},
        chat_runtime={actor_kind=function()return 'playerbot'end,capture=function(p)return p end,resolve=function(p)return p end},
        cached_playerbot_soul=function()return 7 end,
        sidecar_post_async=function(path,body,_,cb)queue[#queue+1]={path=path,body=body,cb=cb};return true end}
    assert(loadfile('lua/scripts/25_production_json.lua'))()
    assert(loadfile('lua/scripts/26_craft_production.lua'))()
end
local function start(reserves)return AI_MMO.craft_production.craft(player,2331,trial,1,reserves or {[3371]=2},function(r)outcomes[#outcomes+1]=r end)end
local function ack(path,response,status)
    local req=table.remove(queue,1);assert(req and req.path=='/living-world/native/production/'..path)
    local raw=type(response)=='string' and response or encode(response or {})
    req.cb(status or 200,raw);req.cb(status or 200,raw);return req
end
local function prepare()
    assert(start());ack('evidence');ack('propose',{state='proposed',version=0});ack('accept',{state='accepted',version=1})
end
local function authorization()return {command_authorized=true,duplicate=false,intent=queue[1].body}end
reset();prepare();ack('dispatch',authorization());assert(casts==1)
local receipt=ack('evidence').body.receipt;assert(receipt.inputs[1].after==2 and receipt.output.after==1 and receipt.cast_succeeded)
ack('settle',{state='fulfilled'});assert(outcomes[1]=='crafted_and_reconciled' and #outcomes==1)
assert(not start());for _,fn in ipairs(timers)do fn()end;assert(casts==1 and #outcomes==1)
reset();assert(not start({[3371]=false}));assert(not start({[3371]=3}));assert(casts==0)
reset();prepare();local auth=authorization();auth.duplicate=true;ack('dispatch',auth);assert(casts==0)
reset();prepare();local raw=encode(authorization()):gsub('"reserve":2','"reserve":1');ack('dispatch',raw);assert(casts==0)
reset();prepare();generation=2;ack('dispatch',authorization());assert(casts==0)
reset();prepare();stock=4;ack('dispatch',authorization());assert(casts==0)
reset();prepare();throwNative=true;ack('dispatch',authorization());assert(casts==1 and not start() and #queue==0)
reset();prepare();wrongDelta=true;ack('dispatch',authorization());assert(outcomes[1]=='inventory_unreconciled' and #queue==0)
reset();prepare();fail=true;ack('dispatch',authorization());assert(outcomes[1]=='cast_failed' and #queue==0)
reset();prepare();pending=true;ack('dispatch',authorization());assert(#queue==0 and casts==1)
local poll=timers[#timers];pending=false;poll();assert(#queue==1);ack('evidence');ack('settle',{state='fulfilled'});assert(casts==1)
reset();prepare();pending=true;ack('dispatch',authorization());now=50;timers[#timers]();assert(outcomes[1]=='native_indeterminate' and #queue==0)
reset();prepare();ack('dispatch',authorization());ack('evidence',{},503);assert(casts==1 and #queue==0 and not start())
reset();assert(start());ack('evidence');ack('propose',{error='native_evidence_conflict',stage='propose',code='profession_not_preferred'},409)
assert(outcomes[1]=='transport_propose_http_409_profession_not_preferred' and #queue==0 and casts==0)
reset();assert(start());ack('evidence');ack('propose',{error='native_evidence_conflict',stage='accept',code='profession_not_preferred'},409)
assert(outcomes[1]=='transport_unconfirmed' and #queue==0 and casts==0)
reset();prepare();local req=queue[1];local raw=encode(authorization());timers[#timers]();req.cb(200,raw);assert(casts==0)
os.getenv,io.open,os.time=getenv,open,time
print('PASS: crafting flow, exact nested authorization, duplicate callbacks, native failure/timeout, stock/session changes and lost result; doubles only')
