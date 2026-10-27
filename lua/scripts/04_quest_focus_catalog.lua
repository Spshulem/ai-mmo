-- Explicitly reviewed quest IDs only. A structural check is not capability
-- certification: kill-credit entries may also represent scripted interactions.
local F={enabled=os.getenv('LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED')=='1'}
AI_MMO.quest_focus_catalog=F
local allowed,cache={},{}
local raw=os.getenv('LIVING_WORLD_QUEST_FOCUS_IDS') or ''
local count=0
for token in raw:gmatch('[^,]+') do
    local id=tonumber(token)
    if not id or id<=0 or id%1~=0 or id>2147483647 then allowed={};break end
    if not allowed[id] then count=count+1 end
    if count>16 then allowed={};break end
    allowed[id]=true
end
local mapCache={}
function F.onMap(id,map)
    if not F.supported(id) or type(map)~='number' or map<0 or map%1~=0 or map>65535 then return false end
    local key=id..':'..map
    if mapCache[key]~=nil then return mapCache[key] end
    local ok,result=pcall(function()
        return WorldDBQuery('SELECT QuestID FROM quest_poi WHERE QuestID='..id..' AND ObjectiveIndex>=0 AND MapID='..map..' LIMIT 1')~=nil
    end)
    mapCache[key]=ok and result==true
    return mapCache[key]
end
function F.supported(id)
    if not F.enabled or not allowed[id] then return false end
    if cache[id]~=nil then return cache[id] end
    local ok,result=pcall(function()
        local row=WorldDBQuery('SELECT StartItem,RequiredPlayerKills,RequiredItemId1,RequiredItemId2,RequiredItemId3,RequiredItemId4,RequiredItemId5,RequiredItemId6,RequiredNpcOrGo1,RequiredNpcOrGo2,RequiredNpcOrGo3,RequiredNpcOrGo4,RequiredNpcOrGoCount1,RequiredNpcOrGoCount2,RequiredNpcOrGoCount3,RequiredNpcOrGoCount4 FROM quest_template WHERE ID='..id)
        if not row then return false end
        for i=0,7 do if row:GetUInt32(i)~=0 then return false end end
        local objectives=0
        for i=0,3 do
            local entry,n=row:GetInt32(8+i),row:GetUInt32(12+i)
            if entry<0 or (entry==0 and n~=0) or (entry>0 and n==0) then return false end
            if entry>0 then objectives=objectives+1 end
        end
        return objectives>0
    end)
    cache[id]=ok and result==true
    return cache[id]
end
