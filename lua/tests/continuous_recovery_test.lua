os.getenv=function()return '1' end
local now=1000;os.time=function()return now end
function CreateLuaEvent()end
local state={map_id=189,instance_id=321,native_generation=7,home_map_id=0,
    in_dungeon=true,grouped=false,can_return_home=true,at_home=false}
local calls,events,callback=0,{},nil
local actor={ReadSoulRecovery=function()local r={};for k,v in pairs(state)do r[k]=v end;return r end,
    ExecuteSoulRecovery=function(_,id,map,instance,generation,expiry)
        assert(map==189 and instance==321 and generation==7 and expiry==1060000);calls=calls+1;return true end}
AI_MMO={native_sessions={boot_id='boot'},cached_playerbot_soul=function()return 7 end,
    chat_runtime={generation=function()return 2 end,capture=function()return {guid=101}end,resolve=function()return actor end},
    production_decode=function(raw)return raw end,
    sidecar_post_async=function(_,input,_,cb)assert(input.recovery.generation==2);callback=cb;return true end,
    soul_progress={enqueue_native_event=function(_,_,kind,_,payload)events[#events+1]={kind=kind,payload=payload};return true end}}
dofile('lua/scripts/12_continuous_recovery.lua')
local r=AI_MMO.continuous_recovery
local lease={adapter='return_home',lease_id='00000000-0000-4000-8000-000000000001',
    activity_id='00000000-0000-4000-8000-000000000002',activity_version=1,target_id=321,expires_at_ms=1060000}
assert(r.observe(actor).generation==2 and calls==0,'observation never dispatches')
assert(r.claim(actor,7,'boot'));callback(200,lease);callback(200,lease)
assert(calls==1,'duplicate callbacks must not replay')
r.drive();assert(#events==0,'successful dispatch is not arrival')
state.at_home=true;state.map_id=0;state.instance_id=0;state.in_dungeon=false;state.can_return_home=false
r.drive();assert(#events==1 and events[1].kind=='recovery.completed')
assert(events[1].payload.origin_instance_id==321 and events[1].payload.recovery.at_home)
r.drive();assert(#events==1)
state.at_home=false;state.map_id=189;state.instance_id=321;state.in_dungeon=true;state.can_return_home=true
lease.lease_id='00000000-0000-4000-8000-000000000003'
assert(r.claim(actor,7,'boot'));callback(200,lease);assert(calls==2)
now=1061;r.drive();assert(events[2].kind=='recovery.failed')
assert(events[2].payload.reason=='arrival_not_observed')
now=1000;lease.lease_id='00000000-0000-4000-8000-000000000004'
assert(r.claim(actor,7,'boot'));state.can_return_home=false;state.grouped=true;callback(200,lease)
r.drive();assert(calls==2 and events[3].kind=='recovery.failed')
-- Walking recovery needs no item, but a changed map alone cannot prove exit.
state.grouped=false;state.can_return_home=false;state.exit={trigger_id=9,destination_map_id=0,distance_yards=100}
actor.ExecuteSoulExit=function(_,id,map,instance,generation,expiry,trigger)
    assert(trigger==9 and instance==321);calls=calls+1;return true end
lease={adapter='leave_instance',lease_id='00000000-0000-4000-8000-000000000005',
    activity_id='00000000-0000-4000-8000-000000000006',activity_version=1,target_id=321,expires_at_ms=1300000}
assert(r.claim(actor,7,'boot','leave_instance'));callback(200,lease);assert(calls==3)
state.map_id=0;state.instance_id=0;state.in_dungeon=false;r.drive();assert(#events==3)
state.exit_receipt={lease_id=lease.lease_id,phase='crossing',trigger_id=9,destination_map_id=0}
r.drive();assert(#events==3,'trigger dispatch is not completion')
state.exit_receipt.phase='completed';r.drive()
assert(events[4].kind=='recovery.completed' and events[4].payload.reason=='native_exit_arrival')
assert(events[4].payload.recovery_adapter=='leave_instance')
print('Model-owned recovery: dispatch, hearth/exit arrival, timeout and stale state PASS')
