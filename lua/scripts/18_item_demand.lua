-- On-demand publication only. Desired stock is policy, not proof of consumption.
-- No autonomous timer, crafting, purchase or inventory mutation is enabled here.
local F={busy=false}
AI_MMO.item_demand=F
local function number(body,key)return tonumber((body or ''):match('"'..key..'"%s*:%s*(%d+)'))end
local function integer(n,min,max)return type(n)=='number' and n%1==0 and n>=min and n<=max end
local function uuid()
    local file=io.open('/proc/sys/kernel/random/uuid','r');if not file then return end
    local id=file:read('*l');file:close()
    if id and #id==36 and not id:find('[^0-9a-f%-]') then return id end
end
function F.publish(player,itemId,desired,callback)
    local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
    if F.busy or type(callback)~='function' or not integer(itemId,1,4294967295)
        or not integer(desired,1,20) or not N or not N.confirmed(player)
        or C.actor_kind(player)~='playerbot' then return false end
    local soul=AI_MMO.cached_playerbot_soul(player)
    if not soul or not N.enrolled(soul) then return false end
    local ref=C.capture(player);local boot=N.boot_id;local generation=N.generation(player)
    local function current()
        local actor=C.resolve(ref)
        if actor and N.boot_id==boot and N.generation(actor)==generation and N.confirmed(actor)
            and C.actor_kind(actor)=='playerbot' and AI_MMO.cached_playerbot_soul(actor)==soul then return actor end
    end
    local finished,readHandled=false,false
    F.busy=true
    local function finish(result)
        if finished then return end;finished=true;F.busy=false
        if current() then callback(result) end
    end
    local function read(status,response)
        if finished or readHandled then return end;readHandled=true
        local actor=current();local version=number(response,'version')
        if status~=200 or not actor or not integer(version,0,9007199254740990)
            or number(response,'soul_id')~=soul or number(response,'item_id')~=itemId then finish(nil);return end
        local ok,owned,usable=pcall(function()return actor:GetItemCount(itemId,true),actor:CanUseItem(itemId)end)
        local event=uuid()
        if not ok or not integer(owned,0,100000) or type(usable)~='boolean' or not event then finish(nil);return end
        local body={event_id=event,boot_id=boot,soul_id=soul,character_guid=actor:GetGUIDLow(),generation=generation,
            item_id=itemId,expected_version=version,desired_count=desired,owned_count=owned,usable=usable,observed_ms=os.time()*1000}
        -- Fulfilled and unusable targets must publish too, clearing old shortages.
        local attempts=0
        local function send()
            if finished then return end
            if not current() then finish(nil);return end
            attempts=attempts+1;local handled=false
            local function ack(code,result)
                if finished or handled then return end;handled=true
                if code==200 and number(result,'version')==version+1 then finish(result);return end
                if (code==0 or code==429 or code>=500) and attempts<3 then
                    CreateLuaEvent(send,1000,1)
                else finish(nil) end
            end
            local queued,sent=pcall(AI_MMO.sidecar_post_async,'/living-world/native/item-demand',body,nil,ack)
            if not queued or not sent then ack(0,nil) end
            CreateLuaEvent(function()ack(0,nil)end,4000,1)
        end
        send()
    end
    local ok,queued=pcall(AI_MMO.sidecar_request_async,'GET',
        '/living-world/souls/'..soul..'/item-demand/'..itemId,nil,nil,read)
    if not ok or not queued then finish(nil) end
    CreateLuaEvent(function()finish(nil)end,20000,1)
    return ok and queued==true
end
