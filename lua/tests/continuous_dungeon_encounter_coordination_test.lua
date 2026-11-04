local now=1000;os.time=function()return now end
local flag='1';local ids={};for i=101,200 do ids[#ids+1]=tostring(i)end
os.getenv=function(key)if key=='AI_MMO_FIXED_COHORT_SIZE' then return nil end;if key=='AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS'then return table.concat(ids,',')end;return flag end
local function uuid(n)return string.format('00000000-0000-4000-8000-%012d',n)end
local serial=1000;io.open=function(path)assert(path=='/proc/sys/kernel/random/uuid');return{
    read=function()serial=serial+1;return uuid(serial)end,close=function()end}end
local timers={};function CreateLuaEvent(fn)timers[#timers+1]=fn end;function RegisterServerEvent()end
local function copy(value)local r={};for k,v in pairs(value)do r[k]=type(v)=='table' and copy(v) or v end;return r end
local boot=uuid(999);local actors,gets={},{}
local reads,lookups,binds,submits,claims=0,0,0,0,0
local claimCb,input,failBind,replaceTarget
local observationInput,observationCb,observations= nil,nil,0
local candidate={encounter_id=uuid(90),expires_at_ms=1100000,native_execution_observed=false,members={}}
for i=1,5 do
    local o={instance={character_guid=100+i,actor_generation=0,native_generation=20+i,dungeon_id=6,map_id=36,
        instance_id=44,group_guid=55,actor_phase_mask=1,native_role=i==1 and 'tank' or i==2 and 'healer' or 'damage',
        member_character_guids={101,102,103,104,105},alive=true,in_combat=false,encounter_authority_available=false,
        gameplay_completion_observed=false,evidence_source='native_dungeon_instance_membership'},
        target={guid='f130000284000064',entry=644,phase_mask=1,distance_yards=12,alive=true,hostile=true,attackable=true,
            evidence_source='native_dungeon_hostile_creature'}}
    candidate.members[i]={soul_id=i,observation=copy(o)}
    local p={guid=100+i,soul=i,epoch=0,o=o};actors[p.guid]=p
    function p:GetGUIDLow()return self.guid end
    function p:BindSoulDungeonEncounterActor(b,epoch)binds=binds+1;assert(b==boot and epoch==self.epoch);return failBind~=self.guid end
    function p:SubmitSoulDungeonEncounter(wire)submits=submits+1;assert(type(wire)=='string');return true end
    function p:ReadSoulDungeonEncounter()return nil end
    function p:CancelSoulDungeonEncounter()return true end
end
function GetPlayerByGUID(guid)assert(guid>=101 and guid<=200,'outside cohort body lookup');lookups=lookups+1;return actors[guid]end
AI_MMO={native_sessions={boot_id=boot,ready=true},continuous_dungeon={bodies={}},
    chat_runtime={generation=function(p)return p.epoch end,capture=function(p)return {guid=p.guid,epoch=p.epoch}end,
        resolve=function(ref)local p=actors[ref.guid];if p.epoch==ref.epoch then return p end end},
    cached_playerbot_soul=function(p)return p.soul end,production_decode=function(raw)return raw end,
    continuous_quest_execution={dungeon_encounter_observation=function(p,enabled,guid)
        reads=reads+1;assert(enabled==true and guid==p.o.target.guid,'read only independently approved exact target')
        local row=copy(p.o);if replaceTarget==p.guid then row.target.guid='f130000284000065'end;return row end},
    sidecar_get_async=function(path,_,cb)gets[path]=cb;return true end,
    sidecar_post_async=function(path,body,_,cb)
        if path=='/soul/life/dungeon-encounters/observations' then
            observations=observations+1;observationInput=body;observationCb=cb;return true
        end
        assert(path=='/soul/life/dungeon-encounters/native-dispatch')
        claims=claims+1;input=body;claimCb=cb;return true end}
dofile('lua/scripts/12_continuous_dungeon_encounter.lua');local E=AI_MMO.continuous_dungeon_encounter
AI_MMO.continuous_recovery={observe=function(p)return {map_id=36,instance_id=44,generation=p.epoch,
    native_generation=p.o.instance.native_generation,home_map_id=0,in_dungeon=true,grouped=true,can_return_home=false,at_home=false}end}
local own=copy(actors[101].o);own.instance.member_character_guids[5]=201
local priorLookups=lookups;assert(not E.observe_group(actors[101],1,boot,own) and lookups==priorLookups,
    'first-offer sampler rejects entire outside roster before peer lookup')
own=copy(actors[101].o)
assert(E.observe_group(actors[101],1,boot,own) and observations==1 and claims==0 and submits==0,
    'first five own reads create only independent observation delivery')
for i,e in ipairs(observationInput.events)do
    assert(e.soul_id==i and e.actor_soul_id==i and e.actor_generation==0 and e.dedupe_key=='encounter-observation:'..e.event_id
        and e.payload.recovery.generation==0 and e.payload.recovery.native_generation==20+i
        and e.payload.dungeon_encounter_observation.instance.character_guid==100+i
        and e.payload.available_adapters==nil and e.payload.dungeon_encounter_offer==nil)
end
observationCb(202,{execution_available=false});observationCb(202,{})
assert(E.pending==0 and submits==0 and claims==0,'observation HTTP response never grants native authority')
assert(not E.observe_group(actors[102],2,boot,actors[102].o),'same actual group is bounded across five due reviews')
E.observationNext={};local priorRecovery=AI_MMO.continuous_recovery.observe
AI_MMO.continuous_recovery.observe=function(p)if p.guid==105 then return nil end;return priorRecovery(p)end
assert(not E.observe_group(actors[101],1,boot,own) and observations==1,'missing actual recovery rejects all-five batch')
AI_MMO.continuous_recovery.observe=priorRecovery;E.observationNext={}
assert(E.observe_group(actors[101],1,boot,own));for _,fn in ipairs(timers)do fn()end
assert(E.pending==0 and not E.observe_group(actors[101],1,boot,own),'lost observation delivery is not retried or consented')
E.drive();assert(gets['/soul/life/dungeon-encounters/candidates?boot_id='..boot],'production candidate polling is connected')
local bad=copy(candidate);bad.members[5].observation.instance.character_guid=201
local before=lookups;assert(not E.observe_candidate(bad,boot) and lookups==before,'entire outside cohort roster rejected before any read')
bad=copy(candidate);bad.members[5]=false;assert(not E.observe_candidate(bad,boot),'malformed member denies without throwing')
bad=copy(candidate);bad.members[5].soul_id=4;assert(not E.observe_candidate(bad,boot),'duplicate own identity rejected')
bad=copy(candidate);bad.members[5].observation.instance.actor_generation=1
assert(not E.observe_candidate(bad,boot) and claims==0,'own epoch replacement denies all-five claim')
replaceTarget=105;assert(not E.observe_candidate(candidate,boot) and claims==0,'new actual native target cannot extend old consent');replaceTarget=nil
failBind=103;assert(not E.observe_candidate(candidate,boot) and claims==0,'native lifetime binder failure denies claim');failBind=nil
-- Native distance may change without changing consent identity; normal own
-- LOS/range/alive checks are still performed by the real native reader.
candidate.members[1].observation.target.distance_yards=13
gets['/soul/life/dungeon-encounters/candidates?boot_id='..boot](200,{boot_id=boot,candidates={candidate}})
assert(claims==1 and E.pending==1 and submits==0,'five actual reads precede a single atomic native dispatch request')
for i,e in ipairs(input.events)do
    assert(e.soul_id==i and e.actor_generation==0 and e.kind=='quest.snapshot' and e.audience=='self'
        and e.authority=='observed' and e.source.boot_id==boot and e.dedupe_key=='encounter-readiness:'..e.event_id
        and e.occurred_at_ms==now*1000 and e.payload.dungeon_encounter_observation.target.guid=='f130000284000064'
        and e.payload.available_adapters==nil and e.payload.consent==nil)
end
local function transport(c)
    local roster={};for i=1,5 do roster[i]=(100+i)..':'..(20+i)..':0:'..(i==1 and 2 or i==2 and 4 or 8)..':'..uuid(100+i)end
    local t={boot_id=boot,encounter_id=c.encounter_id,dispatch_id=uuid(990),expires_at_ms=c.expires_at_ms,
        native_execution_observed=false,evidence_source='persisted_dungeon_encounter_dispatch',members={}}
    for i=1,5 do t.members[i]={soul_id=i,character_guid=100+i,lease_id=uuid(100+i),wire=table.concat({
        'enc1',boot,t.encounter_id,t.dispatch_id,100+i,6,36,44,55,1,1,644,'f130000284000064',t.expires_at_ms,table.concat(roster,';')},'|')}end
    return t
end
local t=transport(candidate);claimCb(200,t);claimCb(200,t)
assert(E.pending==0 and submits==5 and E.active[candidate.encounter_id],'exact persisted response reaches each native mailbox once')
assert(not E.observe_candidate(candidate,boot),'no repeated atomic dispatch request')
E.drive();assert(not E.active[candidate.encounter_id],'missing actual native reservation cannot become consumption')

candidate.encounter_id=uuid(91);assert(E.observe_candidate(candidate,boot));local oldCb=claimCb
for _,fn in ipairs(timers)do fn()end
assert(E.pending==0 and submits==5);oldCb(200,transport(candidate));assert(submits==5,'lost response timeout cannot resurrect native submission')
assert(not E.observe_candidate(candidate,boot),'uncertain dispatch is not reissued')
-- A separately authenticated read-back of the same unconsumed persisted
-- dispatch can recover a lost HTTP response, not replay consumed native work.
assert(E.accept(transport(candidate)) and submits==10,'persisted unconsumed pickup recovers lost dispatch response')
E.drive();assert(not E.active[candidate.encounter_id])

candidate.encounter_id=uuid(92);assert(E.observe_candidate(candidate,boot));AI_MMO.native_sessions.boot_id=uuid(888)
claimCb(200,transport(candidate));assert(E.pending==0 and submits==10,'restart before acknowledgment denies old boot')
AI_MMO.native_sessions.boot_id=boot
candidate.encounter_id=uuid(93);assert(E.observe_candidate(candidate,boot));local wrong=transport(candidate);wrong.expires_at_ms=wrong.expires_at_ms+1
claimCb(200,wrong);assert(submits==10,'response cannot extend approved finite expiry')
flag='0';assert(not E.observe_candidate(candidate,boot))
-- All five native consumes precede every separately authorized swing. HTTP
-- results transport finite values only; callbacks resolve the owner again.
flag='1';candidate.encounter_id=uuid(94);local motorTransport=transport(candidate)
local meleeRequests,meleeSubmits,actionCbs={},{},{}
AI_MMO.sidecar_post_async=function(path,body,_,cb)
    if path=='/soul/life/dungeon-encounters/current' then
        cb(200,{boot_id=boot,encounter_id=body.encounter_id,dispatch_id=body.dispatch_id,current=true,native_execution_observed=false});return true
    end
    assert(path=='/soul/life/dungeon-encounters/melee-action');meleeRequests[#meleeRequests+1]=body;actionCbs[#actionCbs+1]=cb;return true
end
for i,m in ipairs(motorTransport.members)do
    local p=actors[m.character_guid]
    function p:SubmitSoulDungeonMeleeAction(wire,id,expires)
        assert(wire==m.wire and expires==now*1000+2000);meleeSubmits[#meleeSubmits+1]=id;self.actionPending=true;return true
    end
    function p:ReadSoulDungeonEncounter(lease)
        return {boot_id=boot,encounter_id=motorTransport.encounter_id,dispatch_id=motorTransport.dispatch_id,
            lease_id=lease,character_guid=m.character_guid,native_generation=20+i,actor_generation=0,
            expires_at_ms=motorTransport.expires_at_ms,evidence_source='native_encounter_owner_bridge',
            gameplay_completion_observed=false,phase='consumed',melee_ready=true,melee_action_pending=self.actionPending==true}
    end
end
assert(E.accept(motorTransport));E.drive();assert(#meleeRequests==4 and #meleeSubmits==0,'four non-healer own action requests, never a cached current permit')
for i,r in ipairs(meleeRequests)do
    assert(r.owner_soul_id~=2 and r.wire and r.action_id)
    actionCbs[i](200,{action_id=r.action_id,owner_lease_id=r.owner_lease_id,wire=r.wire,
        expires_at_ms=now*1000+2000,native_execution_observed=false})
    actionCbs[i](200,{})
end
assert(#meleeSubmits==4,'finite action values submitted exactly once');E.drive()
assert(#meleeRequests==4,'pending native action cannot receive another ticket')
-- Out-of-range owners, including the healer, request separate approach values.
-- Late/duplicate callbacks cannot replay a movement or authorize a swing.
local approachRequests,approachCbs,approachSubmits={},{},0
AI_MMO.sidecar_post_async=function(path,body,_,cb)
    if path=='/soul/life/dungeon-encounters/current' then
        cb(200,{boot_id=boot,encounter_id=body.encounter_id,dispatch_id=body.dispatch_id,current=true,native_execution_observed=false});return true
    end
    assert(path=='/soul/life/dungeon-encounters/approach-action');approachRequests[#approachRequests+1]=body
    approachCbs[#approachCbs+1]=cb;return true
end
for i,m in ipairs(motorTransport.members)do
    local p=actors[m.character_guid];local oldRead=p.ReadSoulDungeonEncounter;p.actionPending=false
    function p:ReadSoulDungeonEncounter(lease)
        local r=oldRead(self,lease);r.melee_ready=false;r.approach_needed=true;r.approach_action_pending=self.approachPending==true;return r
    end
    function p:SubmitSoulDungeonApproachAction(wire,id,expires)
        assert(wire==m.wire and expires==now*1000+2000);approachSubmits=approachSubmits+1;self.approachPending=true;return true
    end
end
E.drive();assert(#approachRequests==5 and approachSubmits==0)
for i,r in ipairs(approachRequests)do
    approachCbs[i](200,{action_id=r.action_id,owner_lease_id=r.owner_lease_id,wire=r.wire,
        expires_at_ms=now*1000+2000,native_execution_observed=false});approachCbs[i](200,{})
end
assert(approachSubmits==5);E.drive();assert(#approachRequests==5 and #meleeRequests==4)
local castRequests,castCbs,castSubmits={},{},0
AI_MMO.sidecar_post_async=function(path,body,_,cb)
    if path=='/soul/life/dungeon-encounters/current' then
        cb(200,{boot_id=boot,encounter_id=body.encounter_id,dispatch_id=body.dispatch_id,current=true,native_execution_observed=false});return true
    end
    assert(path=='/soul/life/dungeon-encounters/cast-action');castRequests[#castRequests+1]=body;castCbs[#castCbs+1]=cb;return true
end
for i,m in ipairs(motorTransport.members)do
    local p=actors[m.character_guid];local oldRead=p.ReadSoulDungeonEncounter;p.approachPending=false
    function p:ReadSoulDungeonEncounter(lease)
        local r=oldRead(self,lease);r.cast_ready=true;r.cast_action_pending=self.castPending==true
        r.cast_spell_id=i==2 and 2050 or 686;r.cast_heal=i==2
        r.cast_recipient_guid=i==2 and '0000000000000065' or 'f130000284000064';return r
    end
    function p:SubmitSoulDungeonCastAction(wire,id,expires,spell,recipient,heal)
        assert(wire==m.wire and expires==now*1000+8000 and spell==(i==2 and 2050 or 686) and heal==(i==2))
        assert(recipient==(heal and '0000000000000065' or 'f130000284000064'));castSubmits=castSubmits+1;self.castPending=true;return true
    end
end
E.drive();assert(#castRequests==5 and castSubmits==0)
for i,r in ipairs(castRequests)do
    castCbs[i](200,{action_id=r.action_id,owner_lease_id=r.owner_lease_id,wire=r.wire,spell_id=r.spell_id,
        recipient_guid=r.recipient_guid,heal=r.heal,expires_at_ms=now*1000+8000,native_execution_observed=false});castCbs[i](200,{})
end
assert(castSubmits==5);E.drive();assert(#castRequests==5 and #meleeRequests==4 and #approachRequests==5)
assert(type(E.attack)=='nil' and type(E.complete)=='nil','automatic claims remain separate from gameplay permission')
print('Automatic encounter coordination: fixed exact-five own reads, independent epoch, atomic dispatch, bounded polling, uncertainty/restart/replay fencing PASS; not combat proof')
