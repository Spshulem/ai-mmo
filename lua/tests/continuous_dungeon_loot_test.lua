local now=1000;os.time=function()return now end
local flags={AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED='1',AI_MMO_SOUL_DUNGEON_ENABLED='1',AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED='1'}
local ids={};for n=101,200 do ids[#ids+1]=n end;flags.AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS=table.concat(ids,',')
os.getenv=function(key)return flags[key]end
local function uuid(n)return '00000000-0000-4000-8000-'..string.format('%012d',n)end
local boot=uuid(1);local actors,posts,events,timers,receipts={},{},{},{},{}
local submits,reads,lookups,terminalCalls=0,0,0,0
local terminalReady=false
function CreateLuaEvent(cb,delay,n)timers[#timers+1]=cb end
function RegisterServerEvent()end
for body=101,200 do
    local p={body=body,soul=body-100,epoch=0};actors[body]=p
    function p:GetGUIDLow()return self.body end
    function p:ReadSoulDungeonLoot()
        reads=reads+1;return {character_guid=self.body,native_generation=22,actor_generation=self.epoch,
            encounter_id=uuid(2),dispatch_id=uuid(3),defeat_lease_id=uuid(4),defeat_action_id=uuid(5),
            defeat_observed_at_ms=990000,member_character_guids={101,102,103,104,105},
            loot_observation={evidence_source='native_attributed_corpse_loot',observed_at_ms=now*1000+100,
                actor_in_combat=false,execution_available=false,custody_observed=false,inventory_capacity_verified=false}}
    end
    function p:SubmitSoulDungeonLoot(wire)submits=submits+1;self.wire=wire;return true end
    function p:ReadSoulDungeonLootReceipt(lease)return receipts[self.body]end
    function p:CancelSoulDungeonLoot(lease)self.cancelled=lease end
end
function GetPlayerByGUID(body)lookups=lookups+1;assert(body>=101 and body<=200,'outside cohort lookup');return actors[body]end
AI_MMO={native_sessions={boot_id=boot,ready=true},production_decode=function(raw)return raw end,
    cached_playerbot_soul=function(p)return p.soul end,
    chat_runtime={generation=function(p)return p.epoch end,capture=function(p)return {guid=p.body,epoch=p.epoch}end,
        resolve=function(ref)local p=actors[ref.guid];if p and p.epoch==ref.epoch then return p end end},
    sidecar_post_async=function(path,body,_,cb)posts[#posts+1]={path=path,body=body,cb=cb};return true end,
    sidecar_get_async=function(path,_,cb)return true end,
    soul_progress={enqueue_native_event=function(p,soul,kind,dedupe,payload,at)
        events[#events+1]={kind=kind,payload=payload,at=at,soul=soul,dedupe=dedupe}
        if kind=='dungeon.loot.completed' or kind=='dungeon.loot.failed' then terminalCalls=terminalCalls+1;return terminalReady end
        return true
    end}}
dofile('lua/scripts/12_continuous_dungeon_loot.lua');local L=AI_MMO.continuous_dungeon_loot
local function fixture(n,body)
    body=body or 101;local p=actors[body]
    local c={boot_id=boot,soul_id=p.soul,character_guid=body,actor_generation=p.epoch,
        activity_id=uuid(200+n),activity_version=1,fresh_event_id=uuid(300+n)}
    local lease={adapter='dungeon_loot',lease_id=uuid(100+n),activity_id=c.activity_id,activity_version=1,soul_id=p.soul,
        expires_at_ms=1020000,execution_available=false,native_execution_observed=false,
        offer={boot_id=boot,character_guid=body,actor_generation=p.epoch}}
    local t={lease_id=lease.lease_id,activity_id=c.activity_id,activity_version=1,boot_id=boot,soul_id=p.soul,
        character_guid=body,actor_generation=p.epoch,native_generation=22,expires_at_ms=1020000,
        native_execution_observed=false,evidence_source='persisted_dungeon_loot_dispatch'}
    t.wire=table.concat({'loot1',lease.lease_id,boot,uuid(2),uuid(3),uuid(4),uuid(5),body,36,44,55,1,1,644,
        118,2,0,3,22,p.epoch,'f130000284000064',990000,1020000,'ordinary','own','101;102;103;104;105'},'|')
    return c,lease,t
end
local function claimAndDispatch(n,body)
    local c,lease,t=fixture(n,body);assert(L.claim(c));local q=posts[#posts];assert(q.path:match('/claim$'))
    assert(q.body.fresh_event_id==c.fresh_event_id);q.cb(200,lease);q.cb(200,lease)
    q=posts[#posts];assert(q.path:match('/dispatch$') and q.body.lease_id==lease.lease_id)
    return c,lease,t,q
end
local c,lease,t,q=claimAndDispatch(1)
assert(submits==0,'claim/dispatch HTTP never proves a native attempt or custody')
q.cb(200,t);q.cb(200,t);q=posts[#posts];assert(q.path:match('/consume$') and q.body.wire==t.wire)
assert(submits==0);q.cb(200,{consumed=true,native_execution_observed=false});q.cb(200,{consumed=true,native_execution_observed=false})
assert(submits==1 and actors[101].wire==t.wire,'one exact owner submission after own durable consume only')
L.drive();assert(terminalCalls==0,'queue attempts without native receipts never emit outcomes')
assert(L.track(actors[101],1,boot,990000));L.drive();assert(reads==1 and events[#events].kind=='quest.snapshot')
assert(events[#events].payload.dungeon_loot_read.defeat_observed_at_ms==990000 and events[#events].at==1000100)
local r={lease_id=lease.lease_id,boot_id=boot,encounter_id=uuid(2),dispatch_id=uuid(3),defeat_lease_id=uuid(4),
    defeat_action_id=uuid(5),character_guid=101,native_generation=22,actor_generation=0,map_id=36,instance_id=44,group_guid=55,
    phase_mask=1,target_phase_mask=1,target_entry=644,item_id=118,quantity=2,slot=0,loot_method=3,
    target_guid='f130000284000064',defeat_observed_at_ms=990000,expires_at_ms=1020000,member_character_guids={101,102,103,104,105},
    phase='completed',reason='native_corpse_inventory_acquisition',observed_at_ms=1000500,
    item_guid='4611686018427388003',in_inventory=false,custody_observed=true,dungeon_completion_observed=false,
    evidence_source='native_corpse_inventory_acquisition'}
receipts[101]=r;L.drive();assert(terminalCalls==1 and L.active[101])
r.item_guid='0';r.slot=9;terminalReady=true;L.drive()
local delivered=events[#events];assert(delivered.kind=='dungeon.loot.completed' and delivered.at==1000500)
assert(delivered.payload.dungeon_loot_receipt.item_guid=='4611686018427388003' and delivered.payload.dungeon_loot_receipt.slot==0,
    'copied native receipt survives mutation and delivery retry without invented current inventory')
assert(not L.active[101] and submits==1)
-- Lost dispatch response burns local attempt. A duplicate/late success cannot submit.
c,lease,t,q=claimAndDispatch(2);q.cb(0,nil);q.cb(200,t);assert(submits==1 and not L.pending[101])
assert(L.claim(c));posts[#posts].cb(200,lease);assert(not L.pending[101] and posts[#posts].path:match('/claim$'))
-- Changed epoch after claim cannot apply a callback to the replacement owner.
c,lease,t,q=claimAndDispatch(3);actors[101].epoch=1;q.cb(200,t);assert(submits==1 and not L.pending[101]);actors[101].epoch=0
-- Mismatched full GUID or widened deadline is not transport authority.
c,lease,t,q=claimAndDispatch(4);t.wire=t.wire:gsub('f130000284000064','badguid');q.cb(200,t);assert(submits==1)
-- Native uncertainty is delivered as uncertainty, never success or zero-effect.
c,lease,t,q=claimAndDispatch(5);q.cb(200,t);posts[#posts].cb(200,{consumed=true,native_execution_observed=false});assert(submits==2)
r= L.active[101].expected
receipts[101]={};for k,v in pairs(r)do receipts[101][k]=v end
for k,v in pairs({phase='indeterminate',reason='native_consent_or_transport_uncertain',observed_at_ms=1000700,
    item_guid='0',in_inventory=false,custody_observed=false,dungeon_completion_observed=false,
    evidence_source='native_corpse_inventory_acquisition'})do receipts[101][k]=v end
L.drive();assert(events[#events].kind=='dungeon.loot.failed' and events[#events].payload.dungeon_loot_receipt.phase=='indeterminate')
-- Fixed-cohort fairness: bounded batches must not reread the first five forever.
L.tracked={};L.readCursor=0;reads=0
for body=101,120 do assert(L.track(actors[body],body-100,boot,990000))end
for i=1,4 do now=1000+i;L.drive()end;assert(reads==20,'all twenty tracked bodies observed once across four bounded batches')
local before=lookups;local bad=fixture(6);bad.character_guid=201;assert(not L.claim(bad) and lookups==before)
flags.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED='0';L.drive();assert(not L.claim(fixture(7)) and reads==20)
print('Bounded own post-defeat reads, persisted independent choice/dispatch/consume, one-shot native submission, immutable actual custody/uncertainty and cohort fairness PASS; not live gameplay')
