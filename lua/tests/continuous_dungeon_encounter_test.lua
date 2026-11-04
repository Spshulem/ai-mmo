local now=1000;os.time=function()return now end
local flag='1';local ids={};for n=101,200 do ids[#ids+1]=tostring(n)end
os.getenv=function(k)if k=='AI_MMO_FIXED_COHORT_SIZE' then return nil end;if k=='AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS' then return table.concat(ids,',')end;return flag end
local timers={};function CreateLuaEvent(fn)timers[#timers+1]=fn end
function RegisterServerEvent()end
local function uuid(n)return string.format('00000000-0000-4000-8000-%012d',n)end
local boot=uuid(999);local actors,receipts,posts={},{},{}
local submits,binds,cancels,acks,lookups=0,0,0,0,0
local failBind,failSubmit=nil,nil
for i=1,5 do
    local p={guid=100+i,soul=i,epoch=0,native=20+i};actors[p.guid]=p
    function p:GetGUIDLow()return self.guid end
    function p:BindSoulDungeonEncounterActor(b,epoch)
        binds=binds+1;assert(b==boot and epoch==self.epoch);return failBind~=self.guid
    end
    function p:SubmitSoulDungeonEncounter(wire)
        submits=submits+1;if failSubmit==self.guid then return false end
        local fields={};for part in wire:gmatch('[^|]+')do fields[#fields+1]=part end
        receipts[self.guid]={boot_id=fields[2],encounter_id=fields[3],dispatch_id=fields[4],lease_id=uuid(tonumber(fields[3]:sub(-12))*10+self.soul),
            character_guid=self.guid,native_generation=self.native,actor_generation=self.epoch,expires_at_ms=tonumber(fields[14]),
            evidence_source='native_encounter_owner_bridge',gameplay_completion_observed=false,phase='submitted'}
        return true
    end
    function p:ReadSoulDungeonEncounter(lease)
        local r=receipts[self.guid];assert(not r or r.lease_id==lease);return r
    end
    function p:AcknowledgeSoulDungeonEncounterConsume(wire,consumed)
        assert(consumed==true and receipts[self.guid].phase=='native_reserved')
        acks=acks+1;receipts[self.guid].phase='database_acknowledged';return true
    end
    function p:CancelSoulDungeonEncounter(lease)
        cancels=cancels+1;local r=receipts[self.guid];if r and r.lease_id==lease then r.phase='cancelled'end;return true
    end
end
function GetPlayerByGUID(guid)lookups=lookups+1;assert(guid>=101 and guid<=200,'outside pilot lookup');return actors[guid]end
AI_MMO={native_sessions={boot_id=boot,ready=true},continuous_dungeon={bodies={}},
    chat_runtime={generation=function(p)return p.epoch end,capture=function(p)return {guid=p.guid,epoch=p.epoch}end,
        resolve=function(ref)local p=actors[ref.guid];if p.epoch==ref.epoch then return p end end},
    cached_playerbot_soul=function(p)return p.soul end,production_decode=function(raw)return raw end,
    sidecar_get_async=function(_,_,cb)return true end,
    sidecar_post_async=function(path,body,_,cb)posts[#posts+1]={path=path,body=body,cb=cb};return true end}
dofile('lua/scripts/12_continuous_dungeon_encounter.lua')
local E=AI_MMO.continuous_dungeon_encounter
local function fixture(n)
    local roster={};for i=1,5 do roster[i]=(100+i)..':'..(20+i)..':0:'..(i==1 and 2 or i==2 and 4 or 8)..':'..uuid(n*10+i)end
    local t={boot_id=boot,encounter_id=uuid(n),dispatch_id=uuid(1000+n),expires_at_ms=(now+100)*1000,
        evidence_source='persisted_dungeon_encounter_dispatch',native_execution_observed=false,members={}}
    for i=1,5 do t.members[i]={soul_id=i,character_guid=100+i,lease_id=uuid(n*10+i),wire=table.concat({
        'enc1',boot,t.encounter_id,t.dispatch_id,100+i,6,36,44,55,1,1,644,'f130000284000064',t.expires_at_ms,table.concat(roster,';')},'|')}end
    return t
end
local function active()local n=0;for _ in pairs(E.active)do n=n+1 end;return n end
local function reserve()for _,r in pairs(receipts)do r.phase='native_reserved'end end
local function consumePosts(from)
    local result={};for i=from or 1,#posts do if posts[i].path:match('/consume$')then result[#result+1]=posts[i]end end;return result
end
local t=fixture(1);assert(E.accept(t) and submits==5 and binds==5,'zero Lua epoch admitted via independent binder')
E.drive();assert(#posts==0 and acks==0,'submission is not native reservation')
for guid,r in pairs(receipts)do if guid~=105 then r.phase='native_reserved'end end
E.drive();assert(#posts==0,'four reservations cannot consume any owner')
reserve();E.drive();local consumes=consumePosts();assert(#consumes==5)
for i,q in ipairs(consumes)do
    assert(q.body.owner_soul_id==i and q.body.owner_lease_id==t.members[i].lease_id and q.body.wire==t.members[i].wire)
    assert(#q.body.lease_ids==5 and q.body.boot_id==boot and q.body.encounter_id==t.encounter_id)
    q.cb(200,{consumed=true,native_execution_observed=false});q.cb(200,{consumed=true,native_execution_observed=false})
end
assert(acks==5,'duplicate DB callbacks cannot repeat acknowledgments')
E.drive();assert(#consumePosts()==5,'database acknowledgment is not a second consume')
for _,r in pairs(receipts)do r.phase='consumed'end
E.drive();local check=posts[#posts];assert(check.path:match('/current$'))
check.cb(200,{boot_id=boot,encounter_id=t.encounter_id,dispatch_id=t.dispatch_id,current=true,native_execution_observed=false})
assert(active()==1,'consumed/current values do not emit or certify gameplay')
now=now+2;E.drive();check=posts[#posts]
check.cb(200,{boot_id=boot,encounter_id=t.encounter_id,dispatch_id=t.dispatch_id,current=false,native_execution_observed=false})
assert(active()==0 and cancels==5);assert(not E.accept(t),'withdrawn encounter cannot replay')

local beforeLookups=lookups
t=fixture(2);t.members[5].character_guid=999;assert(not E.accept(t) and lookups==beforeLookups,'outside pilot rejected before lookup')
t=fixture(2);t.members[5].wire=t.members[4].wire;assert(not E.accept(t),'copied owner wire rejected')
t=fixture(2);t.members[5].wire=t.members[5].wire:gsub('f130000284000064','f130000284000065');assert(not E.accept(t),'target substitution rejected')
t=fixture(2);t.members[5].wire=t.members[5].wire:gsub('|44|','|45|');assert(not E.accept(t),'instance substitution rejected')
t=fixture(2);t.members[5].wire=t.members[5].wire..'|extra';assert(not E.accept(t),'wire extra field rejected')
t=fixture(2);t.members[5].wire=t.members[5].wire:gsub('|105|','|0105|');assert(not E.accept(t),'noncanonical body rejected')
t=fixture(2);AI_MMO.continuous_dungeon.bodies[105]={};assert(not E.accept(t),'preparation still owns body');AI_MMO.continuous_dungeon.bodies[105]=nil
t=fixture(2);failBind=103;assert(not E.accept(t) and active()==0);failBind=nil
local oldSubmits=submits;assert(not E.accept(t) and submits==oldSubmits,'partial bind failure burns run')

t=fixture(3);assert(E.accept(t));reserve();local start=#posts+1;E.drive();consumes=consumePosts(start);assert(#consumes==5)
consumes[1].cb(503,nil);assert(active()==0)
local oldAcks=acks;for i=2,5 do consumes[i].cb(200,{consumed=true,native_execution_observed=false})end
assert(acks==oldAcks,'late successful consumes after uncertainty never acknowledge')
assert(not E.accept(t),'lost consume response cannot replay')

t=fixture(4);assert(E.accept(t));reserve();start=#posts+1;E.drive();consumes=consumePosts(start)
actors[105].epoch=1;consumes[5].cb(200,{consumed=true,native_execution_observed=false});assert(active()==0)
actors[105].epoch=0;oldAcks=acks;for i=1,4 do consumes[i].cb(200,{consumed=true,native_execution_observed=false})end
assert(acks==oldAcks,'replaced owner revokes all and fences callbacks')

t=fixture(5);assert(E.accept(t));reserve();start=#posts+1;E.drive();consumes=consumePosts(start)
AI_MMO.native_sessions.boot_id=uuid(888);consumes[1].cb(200,{consumed=true,native_execution_observed=false})
assert(active()==0 and acks==oldAcks,'restart cannot acknowledge old dispatch');AI_MMO.native_sessions.boot_id=boot

t=fixture(6);assert(E.accept(t));reserve();start=#posts+1;E.drive();consumes=consumePosts(start)
consumes[1].cb(200,{consumed=true,native_execution_observed=true});assert(active()==0,'unexpected gameplay claim denied')

t=fixture(7);assert(E.accept(t));reserve();start=#posts+1;E.drive();consumes=consumePosts(start)
for _,fn in ipairs(timers)do fn()end
assert(active()==0,'unanswered consumes time out without retry')
oldAcks=acks;for _,q in ipairs(consumes)do q.cb(200,{consumed=true,native_execution_observed=false})end
assert(acks==oldAcks,'timed out callbacks cannot acknowledge')

t=fixture(8);assert(E.accept(t));now=now+101;E.drive();assert(active()==0,'finite lease expires without renewal')
flag='0';assert(not E.accept(fixture(9)));E.drive()
-- Only an actual copied native witness can enqueue an ended boundary. Failed
-- peer reads remain failure facts, never five inferred defeats or dungeon wins.
flag='1';local emitted={}
AI_MMO.soul_progress={enqueue_native_event=function(p,soul,kind,key,payload,at)
    emitted[#emitted+1]={soul=soul,kind=kind,key=key,payload=payload,at=at};return true
end}
t=fixture(10);assert(E.accept(t))
local r=receipts[101];r.phase='failed';r.reason='native_encounter_readiness_changed';r.observed_at_ms=now*1000
r.target_defeat_observed=true;r.defeat_evidence_source='native_unit_kill_action';r.defeat_action_id=uuid(1234)
r.defeat_spell_id=0;r.defeat_observed_at_ms=now*1000;r.defeat_target_guid='f130000284000064';r.defeat_target_entry=644
r.loot_observation={evidence_source='native_attributed_corpse_loot',defeat_action_id=r.defeat_action_id,
 target_guid=r.defeat_target_guid,target_entry=644,observed_at_ms=now*1000,map_id=36,instance_id=44,
 group_guid=55,phase_mask=1,target_phase_mask=1,loot_method=3,distance_yards=4,native_loot_allowed=true,
 copper_available=10,actor_in_combat=false,execution_available=false,custody_observed=false,inventory_capacity_verified=false,
 items={{slot=0,item_id=118,count=1,blocked_by_native_distribution=true}}}
E.drive();assert(active()==0 and #emitted==1)
assert(emitted[1].kind=='dungeon.encounter.ended' and emitted[1].payload.dungeon_encounter_receipt.gameplay_completion_observed==false)
local copied=emitted[1].payload.dungeon_encounter_receipt.loot_observation
assert(copied.items[1].item_id==118 and copied.execution_available==false and copied.custody_observed==false)
r.loot_observation.items[1].item_id=999;r.loot_observation.custody_observed=true
assert(copied.items[1].item_id==118 and copied.custody_observed==false,'native loot values are frozen across transport retries')
for guid,row in pairs(receipts)do if guid~=101 then row.phase='cancelled';row.reason='native_cancelled';row.observed_at_ms=now*1000 end end
E.drive();assert(#emitted==5)
for i=2,5 do assert(emitted[i].kind=='dungeon.encounter.failed' and emitted[i].payload.dungeon_encounter_receipt.defeat==nil)end
E.drive();assert(#emitted==5,'immutable native event enqueued once, transport owns retries')
assert(E.retired[t.encounter_id]==nil,'all five own boundaries release the retained run')
assert(type(E.attack)=='nil' and type(E.complete)=='nil','no combat or completion API')
print('Encounter consumption: exact five reserved owners, zero epoch, one-shot DB acknowledgment, scope/restart/replay/uncertainty fencing PASS; not gameplay proof')
