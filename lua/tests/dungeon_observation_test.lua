os.getenv=function(k) if k=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED' then return '1' end end
function CreateLuaEvent() return 1 end
AI_MMO={chat_runtime={generation=function() return 7 end}}
dofile('lua/scripts/13_continuous_quest_execution.lua')
local reads=0
local row={character_guid=101,native_generation=22,evidence_source='native_lfg_readiness',execution_available=false}
local player={GetGUIDLow=function() return 101 end}
function player:ReadSoulDungeonObservation() reads=reads+1;return row end
local observe=AI_MMO.continuous_quest_execution.dungeon_observation
assert(observe(player,false)==nil and reads==0,'no native read outside cohort')
assert(observe(player,true)==row and reads==1,'bounded observation of this body')
assert(row.actor_generation==7 and row.native_generation==22,'independent Lua and native counters are retained')
row.execution_available=true;assert(observe(player,true)==nil,'readiness cannot grant queue authority')
row.execution_available=false;row.native_generation='22';assert(observe(player,true)==nil,'malformed native generation rejected')
row.native_generation=22;row.character_guid=102;assert(observe(player,true)==nil,'other body rejected')
player.ReadSoulDungeonObservation=function()error('unavailable')end
assert(observe(player,true)==nil,'native failure remains unknown')
player.ReadSoulDungeonObservation=nil
assert(observe(player,true)==nil,'old runtime cannot fabricate readiness')
local instance={character_guid=101,native_generation=22,dungeon_id=6,map_id=36,instance_id=44,
    group_guid=55,actor_phase_mask=1,member_character_guids={101,102,103,104,105},
    evidence_source='native_dungeon_instance_membership',encounter_authority_available=false,
    gameplay_completion_observed=false}
player.ReadSoulDungeonInstanceObservation=function()reads=reads+1;return instance end
local inside=AI_MMO.continuous_quest_execution.dungeon_instance_observation
local before=reads;assert(inside(player,false)==nil and reads==before,'no instance read outside cohort')
assert(inside(player,true)==instance and instance.actor_generation==7,'own native instance and Lua epoch retained')
instance.gameplay_completion_observed=true;assert(inside(player,true)==nil,'membership is never gameplay')
instance.gameplay_completion_observed=false;instance.member_character_guids={101,102,103,104,104}
assert(inside(player,true)==nil,'duplicate roster is rejected')
instance.member_character_guids={102,103,104,105,106};assert(inside(player,true)==nil,'actor must belong to exact roster')
player.ReadSoulDungeonInstanceObservation=function()error('unavailable')end
assert(inside(player,true)==nil,'native failure is unknown, never inferred instance entry')
print('Cohort-only dungeon readiness is body/generation bound, read-only and fail closed PASS')
instance.member_character_guids={101,102,103,104,105}
instance.alive=true;instance.in_combat=false;instance.native_role='tank'
player.ReadSoulDungeonInstanceObservation=function() return instance end
local scans,targetReads=0,0
local creatures={1,2,3,4,5,6}
player.GetCreaturesInRange=function(_,range) assert(range==60);scans=scans+1;return creatures end
local function copy(t) local r={} for k,v in pairs(t) do r[k]=type(v)=='table' and copy(v) or v end return r end
local function targetRow(index)
    return {instance=copy(instance),target={guid=string.format('f1300002840000%02x',100-index),entry=644,
        phase_mask=1,distance_yards=12,alive=true,hostile=true,attackable=true,evidence_source='native_dungeon_hostile_creature'}}
end
player.ReadSoulDungeonEncounterObservation=function(_,index) targetReads=targetReads+1;return targetRow(index) end
local encounter=AI_MMO.continuous_quest_execution.dungeon_encounter_observation
assert(encounter(player,false)==nil and scans==0 and targetReads==0,'no target scan/read outside cohort')
local result=encounter(player,true)
assert(result.target.guid=='f130000284000060' and targetReads==4,'stable hex choice from at most four eligible reads')
assert(result.instance.actor_generation==7 and result.instance.native_generation==22,'both own generations are retained')
assert(result.instance.encounter_authority_available==false and result.instance.gameplay_completion_observed==false,'no target-derived authority or success')
targetReads=0
assert(encounter(player,true,'f130000284000063').target.guid=='f130000284000063' and targetReads==1,'approved exact target overrides unrelated lexicographic choice')
local priorReads=targetReads
assert(encounter(player,true,'F130000284000064')==nil and targetReads==priorReads,'malformed expected target never scans')
for _,patch in ipairs({{guid=644},{guid='0000000000000000'},{guid='F130000284000064'},{guid='f13000028400064'},
    {distance_yards=61},{alive=false},{hostile=false},{attackable=false},{evidence_source='peer_claim'}}) do
    player.ReadSoulDungeonEncounterObservation=function(_,index)
        local row=targetRow(index) for k,v in pairs(patch) do row.target[k]=v end return row
    end
    assert(encounter(player,true)==nil,'malformed/foreign/unsafe target rejected')
end
for _,patch in ipairs({{character_guid=102},{native_generation=23},{instance_id=45},{group_guid=56},
    {actor_phase_mask=2},{native_role='damage'},{encounter_authority_available=true},{gameplay_completion_observed=true},
    {member_character_guids={101,102,103,104,106}}}) do
    player.ReadSoulDungeonEncounterObservation=function(_,index)
        local row=targetRow(index) for k,v in pairs(patch) do row.instance[k]=v end return row
    end
    assert(encounter(player,true)==nil,'changed own instance/body binding rejected')
end
creatures={} for i=1,50 do creatures[i]=i end
targetReads=0
player.ReadSoulDungeonEncounterObservation=function() targetReads=targetReads+1;return nil end
assert(encounter(player,true)==nil and targetReads==20,'bounded native inspection even without eligible target')
player.ReadSoulDungeonEncounterObservation=function() error('unavailable') end
assert(encounter(player,true)==nil,'native target failure remains unknown')
local beforeScans=scans;instance.in_combat=true
assert(encounter(player,true)==nil and scans==beforeScans,'no target lookup without own idle native readiness')
instance.in_combat=false;player.ReadSoulDungeonEncounterObservation=nil
assert(encounter(player,true)==nil,'old runtime cannot fabricate creature observations')
print('Exact own hostile-target grounding, hex precision, cohort isolation and bounded scans PASS; not encounter permission')

local boot='11111111-1111-4111-8111-111111111111'
instance.run_progress={run_id='22222222-2222-4222-8222-222222222222',boot_id=boot,
    observed_at_ms=100000,required_mask=5,completed_mask=0,execution_available=false,
    evidence_source='native_loaded_encounter_catalog_and_mask'}
local sent,admitted={},false
AI_MMO.soul_progress={enqueue_native_event=function(_,soul,kind,key,payload,at)
    sent[#sent+1]={soul=soul,kind=kind,key=key,payload=copy(payload),at=at};return admitted
end}
local progress=AI_MMO.continuous_quest_execution.dungeon_run_progress
assert(progress(player,1,boot,false)==false and #sent==0,'outside cohort never observes or emits')
assert(progress(player,1,boot,true)==false and #sent==1,'rejected outbox is retryable')
admitted=true;assert(progress(player,1,boot,true)==true and #sent==2)
assert(sent[2].kind=='dungeon.run.progress' and sent[2].payload.gameplay_certified==false)
assert(progress(player,1,boot,true)==false and #sent==2,'same mask is enqueued once')
instance.run_progress.completed_mask=5;instance.run_progress.observed_at_ms=100001
assert(progress(player,1,boot,true)==true and #sent==3)
assert(sent[3].kind=='dungeon.run.completed' and sent[3].at==100001)
assert(sent[3].payload.dungeon_run_observation.gameplay_completion_observed==false,'own full mask is not full run acceptance')
assert(progress(player,1,'changed-boot',true)==false and #sent==3)
print('Own run progress and terminal observation, no peer certification and bounded outbox deduplication PASS')
