-- Bounded observation trial. Never dispatches a job or modifies inventory.
local D={enabled=false}
AI_MMO.demand_refresh=D
local function integer(value,min,max)
    local n=tonumber(value)
    if n and n%1==0 and n>=min and n<=max then return n end
end
local ids=os.getenv('LIVING_WORLD_DEMAND_SOUL_IDS') or ''
local item=integer(os.getenv('LIVING_WORLD_DEMAND_ITEM_ID'),1,4294967295)
local target=integer(os.getenv('LIVING_WORLD_DEMAND_TARGET_COUNT'),1,20)
local duration=integer(os.getenv('LIVING_WORLD_DEMAND_OBSERVATION_SECONDS') or '900',30,3600)
if os.getenv('LIVING_WORLD_DEMAND_REFRESH_ENABLED')~='1' then return end
local cohort,seen={},{}
if ids=='' or ids:find('[^0-9,]') or ids:sub(1,1)==',' or ids:sub(-1)==',' or ids:find(',,',1,true) then return end
for value in ids:gmatch('[^,]+') do
    local id=integer(value,1,9007199254740991)
    if not id or seen[id] or #cohort>=4 then return end
    seen[id]=true;cohort[#cohort+1]=id
end
if not item or not target or not duration or #cohort==0 then return end
D.enabled=true;D.deadline=os.time()+duration
local cursor,playerCursor=0,0
function D.tick()
    if not D.enabled then return end
    if os.time()>=D.deadline then D.enabled=false;return end
    local F,N,C=AI_MMO.item_demand,AI_MMO.native_sessions,AI_MMO.chat_runtime
    if not F or F.busy or not N or not N.ready or not C then return end
    cursor=cursor%#cohort+1;local soul=cohort[cursor]
    if not N.enrolled(soul) then return end
    local players=GetPlayersInWorld() or {}
    local total=math.min(#players,AI_MMO.chat_runtime.MAX_PLAYERS)
    for _=1,math.min(total,AI_MMO.chat_runtime.SCAN_WINDOW) do
        playerCursor=playerCursor%total+1
        local p=players[playerCursor]
        if C.actor_kind(p)=='playerbot' and AI_MMO.cached_playerbot_soul(p)==soul and N.confirmed(p) then
            F.publish(p,item,target,function()end)
            return
        end
    end
end
CreateLuaEvent(function()
    local ok=pcall(D.tick)
    if not ok then D.enabled=false end -- Native API failures stop the trial.
end,5000,0)
