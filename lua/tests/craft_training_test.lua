local trial='11111111-1111-4111-8111-111111111111'
local getenv,open,time=os.getenv,io.open,os.time
os.getenv=function(k)if k=='LIVING_WORLD_TRAINING_TRIAL_ID' then return trial elseif k=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED' then return '1' end return getenv(k) end
local serial=0
io.open=function(path,mode)
    if path=='/proc/sys/kernel/random/uuid' then serial=serial+1;return {read=function()return string.format('22222222-2222-4222-8222-%012d',serial)end,close=function()end}end
    return open(path,mode)
end
os.time=function()return 20 end
local queue,timers,outcomes,paid,generation,price,throwNative
local npc={GetGUIDLow=function()return 100 end,GetEntry=function()return 200 end}
local player={GetGUIDLow=function()return 70 end,GetMapId=function()return 0 end,GetInstanceId=function()return 0 end,
    GetCreaturesInRange=function()return {npc}end,
    QuoteCraftRecipe=function()return {attempted=false,learned=false,spell_id=2330,skill_id=171,quoted_cost=price,money_before=200}end,
    TrainCraftRecipe=function()paid=paid+1;if throwNative then error('ambiguous')end
        return {attempted=true,learned=true,quoted_cost=100,money_before=200,money_after=100}end}
function CreateLuaEvent(fn)timers[#timers+1]=fn end
local function reset()
    queue,timers,outcomes,paid,generation,price,throwNative={},{},{},0,1,100,false
    AI_MMO={native_sessions={boot_id=trial,confirmed=function()return true end,enrolled=function()return true end,generation=function()return generation end},
        chat_runtime={actor_kind=function()return 'playerbot'end,capture=function(p)return p end,resolve=function(p)return p end},
        cached_playerbot_soul=function()return 7 end,
        json_get_string=function(s,k)return s:match('"'..k..'"%s*:%s*"([^"]*)"')end,
        sidecar_post_async=function(path,body,_,cb)queue[#queue+1]={path=path,body=body,cb=cb};return true end}
    assert(loadfile('lua/scripts/20_craft_training.lua'))()
end
local function start()return AI_MMO.craft_training.train(player,npc,2330,100,50,function(r)outcomes[#outcomes+1]=r end)end
local function ack(path,response,status)
    local req=table.remove(queue,1);assert(req and req.path=='/living-world/native/training/'..path)
    req.cb(status or 200,response or '{}');req.cb(status or 200,response or '{}');return req
end
local function prepare()
    assert(start());ack('evidence');ack('propose','{"state":"proposed","version":0}');ack('accept','{"state":"accepted","version":1}')
end
local function authorization(authorized)
    local request=queue[1];local fields={'"command_authorized":'..tostring(authorized),'"duplicate":false'}
    for k,v in pairs(request.body) do fields[#fields+1]='"'..k..'":'..(type(v)=='string' and '"'..v..'"' or tostring(v)) end
    return '{'..table.concat(fields,',')..'}'
end
reset();prepare();ack('dispatch',authorization(true));assert(paid==1)
local result=ack('evidence');assert(result.body.receipt.money_after==100)
ack('settle','{"state":"fulfilled"}');assert(outcomes[1]=='learned_and_paid' and #outcomes==1)
assert(not start());for _,fn in ipairs(timers)do fn()end;assert(paid==1 and #outcomes==1)
reset();prepare();ack('dispatch',authorization(false));assert(paid==0 and outcomes[1]=='dispatch_not_authorized')
reset();prepare();generation=2;ack('dispatch',authorization(true));assert(paid==0)
reset();prepare();price=99;ack('dispatch',authorization(true));assert(paid==0 and outcomes[1]=='native_indeterminate')
reset();prepare();throwNative=true;ack('dispatch',authorization(true));assert(paid==1 and not start())
reset();prepare();ack('dispatch',authorization(true));ack('evidence',nil,503);assert(paid==1 and #queue==0 and not start())
reset();prepare();local late=queue[1];local response=authorization(true)
timers[#timers]();late.cb(200,response);assert(paid==0 and outcomes[1]=='unconfirmed')
reset();prepare();local response=authorization(true):gsub('"trainer_guid":100','"trainer_guid":101')
ack('dispatch',response);assert(paid==0 and outcomes[1]=='dispatch_changed')
os.getenv,io.open,os.time=getenv,open,time
print('PASS training flow: real-call fixture, duplicate callbacks, retry denial, session/price/identity changes, native exception and lost responses')
