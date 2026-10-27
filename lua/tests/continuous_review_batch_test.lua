-- Due fixed-cohort observations must fit within finite native activity windows.
-- This is an observation throughput test, not native gameplay certification.
local oldEnv,oldTime=os.getenv,os.time
os.getenv=function(k) if k=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED' then return '1' end return oldEnv(k) end
local now=1000
os.time=function() return now end
local timers,players,observations={},{},{}
local due=true
local bindings,rejectBinding=0,false
local lootReads=0
local boot='00000000-0000-4000-8000-000000000001'
for id=1,20 do
    local player={id=id}
    function player:GetGUIDLow() return 100+self.id end
    function player:IsInWorld() return true end
    function player:IsInCombat() return false end
    function player:IsAlive() return true end
    function player:InBattleground() return false end
    function player:GetGroup() return nil end
    function player:GetMap() return {IsDungeon=function() return false end} end
    function player:BindSoulDungeonEncounterActor(actualBoot,epoch)
        assert(actualBoot==boot and epoch==7,'native epoch binding is the actual own Lua lifetime')
        bindings=bindings+1;return not rejectBinding or self.id~=3
    end
    function player:ReadSoulDungeonLoot()
        lootReads=lootReads+1
        return {character_guid=100+self.id,actor_generation=7,
            loot_observation={observed_at_ms=now*1000+123}}
    end
    function player:Whisper(text)
        assert(not text:find(' activity ',1,true),'observation batching cannot dispatch a lease')
    end
    players[#players+1]=player
end
function GetPlayersInWorld() return players end
function CreateLuaEvent(fn) timers[#timers+1]=fn end
AI_MMO={
    native_sessions={ready=true,boot_id=boot},
    chat_runtime={actor_kind=function() return 'playerbot' end,generation=function() return 7 end},
    is_playerbot_session=function() return true end,
    cached_playerbot_soul=function(player) return player.id end,
    sidecar_request_async=function(_,_,_,_,done)
        local rows={}
        for id=1,20 do rows[#rows+1]='{"soul_id":'..id..',"character_guid":'..(100+id)..',"due_cohort_review":'..tostring(due)..',"observe_dungeon":'..tostring(due)..'}' end
        done(200,'{"boot_id":"'..boot..'","candidates":[],"bootstrap_candidates":['..table.concat(rows,',')..']}')
        return true
    end,
    soul_progress={enqueue_native_event=function(player,soul,kind,id,payload,nativeAt)
        assert(soul==player.id and kind=='quest.snapshot')
        if due then
            assert(payload.dungeon_loot_read.character_guid==player:GetGUIDLow())
            assert(nativeAt==now*1000+123,'snapshot must preserve native read instant')
        else assert(payload.dungeon_loot_read==nil and nativeAt==nil,'outside cohort must not read loot') end
        observations[#observations+1]={soul=soul,id=id}
        return true
    end},
}
dofile('lua/scripts/25_production_json.lua')
dofile('lua/scripts/13_continuous_quest_execution.lua')
timers[1]()
assert(#observations==5,'due-cohort throughput is bounded to five snapshots per poll')
for i=1,5 do assert(observations[i].soul==i,'batch cursor must not skip actors while advancing') end
for _,time in ipairs({1006,1012,1018}) do now=time;timers[1]() end
assert(#observations==20,'a full twenty-actor due page should drain within the native window')
assert(bindings==20,'every cohort self snapshot independently binds its actual epoch')
assert(lootReads==20,'fresh own loot observations follow cohort binding')
for i=1,20 do assert(observations[i].soul==i,'due actors must not be skipped or sampled twice') end
now=1024;timers[1]()
assert(#observations==20,'batching cannot bypass per-actor sixty-second throttling')
due=false;now=1700;timers[1]()
assert(#observations==21,'initial/wider sampling remains one snapshot per poll')
now=1706;timers[1]()
assert(#observations==22,'wider sampling must remain bounded even with a full page')
assert(bindings==20,'outside-cohort observations cannot call the native encounter binding')
assert(lootReads==20,'outside-cohort observations cannot read dungeon loot')
due=true;rejectBinding=true;now=1900;timers[1]()
assert(#observations==27,'failed native epoch binding cannot enqueue a self snapshot or steal a successful batch slot')
for i=23,27 do assert(observations[i].soul~=3,'failed actor binding must fail closed') end
os.getenv,os.time=oldEnv,oldTime
print('Bounded due-cohort review throughput, cursor fairness and wider isolation PASS')
