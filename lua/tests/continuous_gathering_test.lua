local now=1000
os.time=function()return now end
os.getenv=function(key)if key=='AI_MMO_SOUL_GATHERING_GUIDS'then return '101' end
 if key=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED' or key=='AI_MMO_SOUL_GATHERING_ENABLED' then return '1' end end
function CreateLuaEvent()return 1 end
local callback,calls,events,receipt=nil,0,{},nil
local origin={node_guid=9,spawn_id=15,entry=1731,map_id=0,phase_mask=1,actor_phase_mask=1,
    native_generation=7,skill_id=186,spell_id=2575,required_skill=1,execution_available=true}
local actor={GetGUIDLow=function()return 101 end,GetGameObjectsInRange=function()return {origin}end,ReadSoulGatheringObservation=function(_,row)return row end,
    ReadSoulGatheringReceipt=function()return receipt end,
    ExecuteSoulGathering=function(_,id,object,generation,expiry,map,phase,spawn,entry,skill,spell,nodePhase)
        assert(object==origin and generation==7 and expiry==1100000 and map==0 and phase==1 and spawn==15 and entry==1731 and skill==186 and spell==2575 and nodePhase==1)
        calls=calls+1;return true end,
    RevokeSoulGathering=function(_,id,generation)assert(generation==7);receipt.phase='failed';receipt.reason='soul_plan_revoked';return true end}
function GetPlayerByGUID()return actor end
AI_MMO={native_sessions={boot_id='boot'},cached_playerbot_soul=function()return 7 end,
    chat_runtime={generation=function()return 2 end,capture=function()return {guid=101}end,resolve=function()return actor end},
    continuous_quest_execution={gathering_observations=function()return {origin}end},production_decode=function(raw)return raw end,
    sidecar_post_async=function(_,input,_,cb)assert(input.gathering.spawn_id==15 and input.actor_generation==2);callback=cb;return true end,
    soul_progress={enqueue_native_event=function(_,_,kind,_,payload)events[#events+1]={kind=kind,payload=payload};return true end}}
dofile('lua/scripts/12_continuous_gathering.lua')
local g=AI_MMO.continuous_gathering
assert(g.allowed_actor(actor) and not g.allowed_actor({GetGUIDLow=function()return 102 end}))
assert(not g.claim({GetGUIDLow=function()return 102 end},7,'boot',15),'outside selector never claims or dispatches')
local lease={adapter='gather',lease_id='00000000-0000-4000-8000-000000000001',
    activity_id='00000000-0000-4000-8000-000000000002',activity_version=1,target_id=15,expires_at_ms=1100000}
assert(not g.claim(actor,7,'boot',16),'must use exact approved resource, not first nearby node')
assert(g.claim(actor,7,'boot',15));callback(200,lease);callback(200,lease);assert(calls==1,'no callback replay')
receipt={lease_id=lease.lease_id,phase='casting',native_generation=7,acquired={}}
g.drive();assert(#events==0,'cast is not harvest completion')
receipt.phase='looting';g.drive();assert(#events==0,'loot window is not earned inventory')
receipt.phase='completed';g.drive();assert(#events==0,'completion without acquired items is not success')
receipt.acquired={{item_id=2770,quantity=2,item_guid='80',in_inventory=true}};g.drive()
assert(events[1].kind=='gathering.completed' and events[1].payload.gathering_receipt==receipt)
g.drive();assert(#events==1)
lease.lease_id='00000000-0000-4000-8000-000000000003'
assert(g.claim(actor,7,'boot',15));callback(200,lease);receipt={lease_id=lease.lease_id,phase='casting',native_generation=7,acquired={}}
assert(g.revoke({lease_id=lease.lease_id,character_guid=101,soul_id=7,actor_generation=2,gathering=origin}));g.drive()
assert(events[2].kind=='gathering.failed' and events[2].payload.reason=='soul_plan_revoked')
lease.lease_id='00000000-0000-4000-8000-000000000004';receipt=nil
assert(g.claim(actor,7,'boot',15));origin.native_generation=8;callback(200,lease)
AI_MMO.native_sessions.boot_id='new-boot';g.drive();assert(#events==2,'restart must not invent a receipt or replay')
print('Exact soul-owned gathering: claim, native receipt, revoke, dedupe and restart PASS')

for _,value in ipairs({'','101,101','101,','0','-1','4294967296',' 101'}) do
 os.getenv=function(key)if key=='AI_MMO_SOUL_GATHERING_GUIDS'then return value end
  if key=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED' or key=='AI_MMO_SOUL_GATHERING_ENABLED'then return '1'end end
 dofile('lua/scripts/12_continuous_gathering.lua')
 assert(not AI_MMO.continuous_gathering.allowed_actor(actor),'malformed selector must fail closed')
end
print('Gathering execution body selector is explicit, bounded and fail closed PASS')
