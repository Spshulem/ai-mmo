local ids,mode,queries='12','ok',0
os.getenv=function(key)return key=='LIVING_WORLD_QUEST_FOCUS_IDS' and ids or '1' end
function WorldDBQuery(sql)
    queries=queries+1;assert(sql:match('WHERE ID=12$'))
    if mode=='missing' then return nil end
    if mode=='error' then error('catalog unavailable') end
    return {GetUInt32=function(_,i)
        if mode=='item' and i==2 then return 123 end
        if mode=='start_item' and i==0 then return 456 end
        return i==12 and mode~='zero' and 5 or 0
    end,GetInt32=function(_,i)return i==8 and (mode=='gameobject' and -123 or 123) or 0 end}
end
local function setup(list,value)
    ids=list;mode=value;queries=0;AI_MMO={}
    assert(loadfile('lua/scripts/04_quest_focus_catalog.lua'))();return AI_MMO.quest_focus_catalog
end
local F=setup('12','ok');assert(F.supported(12));assert(F.supported(12) and queries==1,'bounded cached catalog')
assert(not F.supported(13) and queries==1,'unreviewed quest never queries catalog')
for _,value in ipairs({'missing','error','item','start_item','gameobject','zero'}) do
    assert(not setup('12',value).supported(12),'reject '..value)
end
for _,list in ipairs({'','12,bad','0','12,1.5','2147483648','1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17'}) do
    assert(not setup(list,'ok').supported(12),'invalid or unbounded allowlist')
end
print('quest focus catalog: PASS')
