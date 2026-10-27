os.getenv=function()return '1' end
local now=1000;os.time=function()return now end
function CreateLuaEvent()end
local boot='11111111-1111-4111-8111-111111111111'
local source={character_guid=101,native_generation=9,group_guid=55,map_id=189,instance_id=88,phase_mask=1,
    member_count=5,lfg_party=true,deserter_possible=true,execution_available=true,evidence_source='native_party_departure_opportunity',
    travel={map_id=0,instance_id=0,x=10,y=20,z=30,orientation=1,method='normal_native_entry_point'}}
local claimCb,dispatchCb,calls,events,receipt=nil,nil,0,{},nil
local actor={GetGUIDLow=function()return 101 end,
    ReadSoulPartyDepartureObservation=function()local r={};for k,v in pairs(source)do r[k]=v end;return r end,
    ExecuteSoulPartyDeparture=function(_,id,b,g,native,expiry,map,instance,phase,members,travel,dm,x,y,z,o)
        assert(b==boot and g==55 and native==9 and expiry==1030000 and map==189 and instance==88 and phase==1 and members==5)
        assert(travel and dm==0 and x==10 and y==20 and z==30 and o==1);calls=calls+1;return true end,
    ReadSoulPartyDepartureReceipt=function()return receipt end}
AI_MMO={native_sessions={boot_id=boot},cached_playerbot_soul=function()return 7 end,
    chat_runtime={generation=function()return 2 end,capture=function()return {guid=101}end,resolve=function()return actor end},
    production_decode=function(raw)return raw end,
    sidecar_post_async=function(path,input,_,cb)
        assert(input.party_departure.actor_generation==2 and input.party_departure.soul_id==7)
        if path=='/soul/life/party-departures/claim' then claimCb=cb
        else assert(path=='/soul/life/party-departures/dispatch');dispatchCb=cb end
        return true end,
    soul_progress={enqueue_native_event=function(_,_,kind,_,payload,time)
        events[#events+1]={kind=kind,payload=payload,time=time};return true end}}
dofile('lua/scripts/12_continuous_party_departure.lua')
local p=AI_MMO.continuous_party_departure
local lease={adapter='leave_party',lease_id='00000000-0000-4000-8000-000000000001',
    activity_id='00000000-0000-4000-8000-000000000002',activity_version=1,target_id=55,expires_at_ms=1030000}
assert(p.observe(actor,7,boot).travel.map_id==0 and calls==0)
assert(p.claim(actor,7,boot));claimCb(200,lease);claimCb(200,lease)
assert(calls==0,'claim response cannot dispatch without its one-shot authorization')
dispatchCb(200,lease);dispatchCb(200,lease);assert(calls==1,'duplicate callbacks never replay')
p.drive();assert(#events==0,'HTTP and command dispatch are not departure completion')
receipt={lease_id=lease.lease_id,boot_id=boot,native_generation=9,phase='admitted'}
p.drive();assert(#events==0,'membership transition awaiting travel is not completion')
local resolve=AI_MMO.chat_runtime.resolve;AI_MMO.chat_runtime.resolve=function()return nil end
p.drive();assert(p.active[101] and #events==0,'temporary removal from world during teleport retains the finite receipt lookup')
AI_MMO.chat_runtime.resolve=resolve
receipt.phase='completed';receipt.own_membership_removed=true;receipt.peers_retained=true;receipt.departed_at_ms=1000123
p.drive();assert(#events==1 and events[1].kind=='party.departed' and events[1].time==1000123)
p.drive();assert(#events==1)
receipt=nil;lease.lease_id='00000000-0000-4000-8000-000000000003'
assert(p.claim(actor,7,boot));claimCb(200,lease)
source.member_count=4;dispatchCb(200,lease);p.drive();assert(#events==1,'rejection waits for a non-preissuance whole-second timestamp')
now=now+1;p.drive()
assert(calls==1 and events[2].kind=='party.departure.failed' and events[2].payload.reason=='native_scope_changed')
source.member_count=5;lease.lease_id='00000000-0000-4000-8000-000000000004'
assert(p.claim(actor,7,boot));claimCb(200,lease);dispatchCb(409,nil);now=now+1;p.drive()
assert(calls==1 and events[3].payload.reason=='native_dispatch_unobserved')
lease.lease_id='00000000-0000-4000-8000-000000000005'
assert(p.claim(actor,7,boot));claimCb(200,lease);AI_MMO.native_sessions.boot_id='new-boot';dispatchCb(200,lease);p.drive()
assert(calls==1 and #events==3,'restart is indeterminate, never replayed or completed')
print('Party departure: claim, one-shot authorization, fresh scope, native receipt and restart PASS')
