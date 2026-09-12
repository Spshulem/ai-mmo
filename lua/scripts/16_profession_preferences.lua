-- Preference initialization only: never learns skills, crafts or moves items.
local F={enabled=os.getenv('LIVING_WORLD_PROFESSION_PREFERENCES_ENABLED')=='1',done={},tries={},busy=false}
AI_MMO.profession_preferences=F
local skills={164,165,171,182,186,197,202,333,393,755,773}
local function number(body,key)return tonumber((body or ''):match('"'..key..'"%s*:%s*(%d+)'))end
local function uuid()
    local f=io.open('/proc/sys/kernel/random/uuid','r');if not f then return end
    local value=f:read('*l');f:close()
    if value and #value==36 and not value:find('[^0-9a-f%-]') then return value end
end
function F.begin(p)
    local N,C=AI_MMO.native_sessions,AI_MMO.chat_runtime
    if not F.enabled or F.busy or not N or not N.ready or not p then return false end
    local soul=AI_MMO.cached_playerbot_soul(p)
    if not soul or not N.enrolled(soul) or F.done[soul] or (F.tries[soul] or 0)>=3
        or C.actor_kind(p)~='playerbot' or not p:IsInWorld() then return false end
    local ref=C.capture(p);local boot=N.boot_id;local generation=N.generation(p)
    local function current()
        local actor=C.resolve(ref)
        if not actor or N.boot_id~=boot or N.generation(actor)~=generation or not actor:IsInWorld()
            or C.actor_kind(actor)~='playerbot' or AI_MMO.cached_playerbot_soul(actor)~=soul then return end
        return actor
    end
    F.busy=true;F.tries[soul]=(F.tries[soul] or 0)+1
    local finished=false
    local function finish()if finished then return end;finished=true;F.busy=false end
    local handled=false
    local function read(status,body)
        if finished or handled then return end;handled=true
        local actor=current();local version=number(body,'version')
        if status~=200 or not actor or number(body,'soul_id')~=soul or not version then finish();return end
        if version>0 then F.done[soul]=true;finish();return end -- includes an explicit empty preference
        local known={}
        for _,skill in ipairs(skills) do if actor:GetSkillValue(skill)>0 then known[#known+1]=skill end end
        if #known==0 then finish();return end
        -- Stable, varied starting taste, not a grant or profit-maximizing job.
        local preferred={};local offset=soul%#known
        for i=1,math.min(2,#known) do preferred[i]=known[(offset+i-1)%#known+1] end
        local event=uuid();if not event then finish();return end
        local request={event_id=event,boot_id=boot,soul_id=soul,character_guid=actor:GetGUIDLow(),generation=generation,
            expected_version=0,observed_ms=os.time()*1000,preferred_skills=preferred}
        local ok,queued=pcall(AI_MMO.sidecar_post_async,'/living-world/native/profession-preference',request,nil,function(code,response)
            if finished then return end
            if code>=200 and code<300 and number(response,'version')==1 then F.done[soul]=true end
            finish()
        end)
        if not ok or not queued then finish() end
    end
    local ok,queued=pcall(AI_MMO.sidecar_request_async,'GET','/living-world/souls/'..soul..'/profession-preferences',nil,nil,read)
    if not ok or not queued then finish() end
    CreateLuaEvent(finish,10000,1)
    return true
end
if F.enabled then
    local cursor=0
    CreateLuaEvent(function()
        if F.busy then return end
        local players=GetPlayersInWorld() or {};local count=math.min(#players,AI_MMO.chat_runtime.MAX_PLAYERS)
        for _=1,math.min(count,32) do
            cursor=cursor%count+1
            local ok,started=pcall(F.begin,players[cursor]);if ok and started then return end
        end
    end,5000,0)
end
