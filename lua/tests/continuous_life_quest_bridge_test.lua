-- Execute from the repository root with Lua 5.2; no server/network needed.
local handlers,timers,sent={}, {}, {}
local cachedSoul=42
local originalOpen=io.open
local sequence=0
io.open=function(path,mode)
    if path=='/proc/sys/kernel/random/uuid' then
        sequence=sequence+1
        local value=string.format('00000000-0000-4000-8000-%012d',sequence)
        return {read=function()return value end,close=function()end}
    end
    return originalOpen(path,mode)
end
AI_MMO={
    chat_runtime={MAX_PLAYERS=3200},
    native_sessions={boot_id='11111111-1111-4111-8111-111111111111',generation=function()return 7 end},
    is_playerbot_session=function()return true end,
    cached_playerbot_soul=function()return cachedSoul end,
    find_playerbot_soul_async=function(guid,callback)assert(guid==101);callback(42);return true end,
    sidecar_post_async=function(path,body,_,callback)
        sent[#sent+1]={path=path,body=body};callback(202,'{}',{});return true
    end,
}
function RegisterPlayerEvent(id,fn)handlers[id]=fn end
function CreateLuaEvent(fn)timers[#timers+1]=fn;return #timers end
local player={}
function player:GetGUIDLow()return 101 end
function player:GetLevel()return 23 end
function player:GetXP()return 456 end
dofile('lua/scripts/07_soul_progress.lua')
handlers[54](54,player,9001)
assert(#timers==1,'quest completion did not schedule durable delivery')
timers[1]()
assert(#sent==1 and sent[1].path=='/soul/life/events')
local event=sent[1].body
assert(event.soul_id==42 and event.actor_soul_id==42 and event.actor_generation==7)
assert(event.source.kind=='native' and event.source.identity=='worldserver.quest')
assert(event.source.boot_id=='11111111-1111-4111-8111-111111111111')
assert(event.kind=='quest.completed' and event.authority=='observed' and event.audience=='self')
assert(event.payload.quest_id==9001 and event.payload.level==23 and event.payload.xp==456)
assert(#event.payload.eligible_target_ids==0 and #event.payload.available_adapters==0)
assert(event.payload.outcome=='completed' and event.payload.evidence_source=='native_quest_reward')
assert(event.dedupe_key=='quest:9001:completed:soul:42:generation:7')
handlers[54](54,player,9001)
assert(#timers==1 and #sent==1,'duplicate native reward was delivered twice')
cachedSoul=nil
handlers[54](54,player,9002)
assert(#timers==2,'cold mapping dropped a native quest completion')
timers[2]()
assert(#sent==2 and sent[2].body.payload.quest_id==9002,'resolved cold mapping did not reach the inbox bridge')
AI_MMO.continuous_quest_execution={active={[101]={target_id=9003,soul_id=42,generation=7,
    lease_id='22222222-2222-4222-8222-222222222222',activity_id='33333333-3333-4333-8333-333333333333',
    activity_version=1,expires_at_ms=os.time()*1000+10000}}}
handlers[63](63,player,9004)
assert(#sent==2 and #timers==2,'another quest cannot borrow the acquisition receipt')
handlers[63](63,player,9003)
timers[3]()
assert(sent[3].body.kind=='quest.accepted' and sent[3].body.payload.quest_id==9003)
assert(sent[3].body.payload.execution_lease_id=='22222222-2222-4222-8222-222222222222')
assert(AI_MMO.continuous_quest_execution.active[101],'acceptance is not completion')
-- Exercise the real event bridge, not a mocked enqueue_native_event. Native
-- encounter receipts must keep their sub-second instant through delivery and
-- transport retry, while remaining explicitly non-completion evidence.
local clock=os.time();os.time=function()return clock end
local nativeAt=clock*1000+321
local receipt={lease_id='44444444-4444-4444-8444-444444444444',
    encounter_id='55555555-5555-4555-8555-555555555555',dispatch_id='66666666-6666-4666-8666-666666666666',
    boot_id=AI_MMO.native_sessions.boot_id,character_guid=101,native_generation=23,actor_generation=7,
    expires_at_ms=nativeAt+60000,observed_at_ms=nativeAt,phase='encounter_ended',reason='native_exact_target_defeated',
    evidence_source='native_encounter_owner_bridge',gameplay_completion_observed=false,
    defeat={action_id='77777777-7777-4777-8777-777777777777',spell_id=0,target_guid='f130000284000064',
        target_entry=644,observed_at_ms=nativeAt,evidence_source='native_unit_kill_action'}}
local payload={execution_lease_id=receipt.lease_id,reason=receipt.reason,dungeon_encounter_receipt=receipt,available_adapters={}}
local R=AI_MMO.soul_progress
assert(R.enqueue_native_event(player,42,'dungeon.encounter.ended','encounter:test:ended',payload,nativeAt),
    'real bridge dropped copied native encounter receipt before any HTTP delivery')
local deliveries={}
AI_MMO.sidecar_post_async=function(path,body,_,cb)
    deliveries[#deliveries+1]={path=path,body=body};cb(#deliveries==1 and 503 or 202,'{}',{});return true
end
timers[#timers]()
assert(#deliveries==1 and deliveries[1].path=='/soul/life/events')
local terminal=deliveries[1].body
assert(terminal.kind=='dungeon.encounter.ended' and terminal.actor_generation==7)
assert(terminal.occurred_at_ms==nativeAt and terminal.observed_at_ms==nativeAt)
assert(terminal.payload.dungeon_encounter_receipt.gameplay_completion_observed==false)
clock=clock+3;timers[#timers]()
assert(#deliveries==2 and deliveries[2].body==terminal,'retry must retain the same immutable event envelope')
assert(deliveries[2].body.event_id==terminal.event_id and deliveries[2].body.occurred_at_ms==nativeAt)
local failedAt=clock*1000+123
local failed={};for k,v in pairs(receipt)do failed[k]=v end
failed.phase='cancelled';failed.reason='native_cancelled';failed.defeat=nil;failed.observed_at_ms=failedAt
local failedPayload={execution_lease_id=failed.lease_id,reason=failed.reason,dungeon_encounter_receipt=failed,available_adapters={}}
assert(R.enqueue_native_event(player,42,'dungeon.encounter.failed','encounter:test:cancelled',failedPayload,failedAt))
timers[#timers]()
assert(#deliveries==3 and deliveries[3].body.kind=='dungeon.encounter.failed' and deliveries[3].body.occurred_at_ms==failedAt)
assert(deliveries[3].body.payload.dungeon_encounter_receipt.defeat==nil,'peer failure must not acquire defeat evidence')
for _,change in ipairs({'timestamp','completion','source','kind','boot','body','epoch','lease','reason','phase','defeat','future'})do
    local bad={};for k,v in pairs(failed)do bad[k]=v end
    if change=='timestamp' then bad.observed_at_ms=failedAt-1 end
    if change=='completion' then bad.gameplay_completion_observed=true end
    if change=='source' then bad.evidence_source='persisted_dungeon_encounter_dispatch' end
    if change=='boot' then bad.boot_id='88888888-8888-4888-8888-888888888888' end
    if change=='body' then bad.character_guid=102 end
    if change=='epoch' then bad.actor_generation=8 end
    if change=='lease' then bad.lease_id='99999999-9999-4999-8999-999999999999' end
    if change=='reason' then bad.reason='native_exact_target_defeated' end
    if change=='phase' then bad.phase='consumed' end
    if change=='defeat' then bad.defeat=receipt.defeat end
    local at=change=='future' and clock*1000+1000 or failedAt
    if change=='future' then bad.observed_at_ms=at end
    local kind=change=='kind' and 'dungeon.completed' or 'dungeon.encounter.failed'
    assert(not R.enqueue_native_event(player,42,kind,'encounter:test:bad:'..change,
        {execution_lease_id=failed.lease_id,reason=failed.reason,dungeon_encounter_receipt=bad},at),
        'invalid native-time envelope accepted: '..change)
end
local lootAt=clock*1000+456
local lootRead={character_guid=101,actor_generation=7,loot_observation={
    evidence_source='native_attributed_corpse_loot',observed_at_ms=lootAt,
    execution_available=false,custody_observed=false,inventory_capacity_verified=false}}
assert(R.enqueue_native_event(player,42,'quest.snapshot','loot:read:test',{dungeon_loot_read=lootRead},lootAt))
timers[#timers]()
assert(deliveries[#deliveries].body.occurred_at_ms==lootAt
    and deliveries[#deliveries].body.observed_at_ms==lootAt,'fresh corpse read lost native occurrence precision')
for _,change in ipairs({'body','epoch','source','time','execution','custody','capacity'})do
    local observation={};for k,v in pairs(lootRead.loot_observation)do observation[k]=v end
    local bad={character_guid=101,actor_generation=7,loot_observation=observation}
    if change=='body' then bad.character_guid=102 end
    if change=='epoch' then bad.actor_generation=8 end
    if change=='source' then observation.evidence_source='candidate' end
    if change=='time' then observation.observed_at_ms=lootAt-1 end
    if change=='execution' then observation.execution_available=true end
    if change=='custody' then observation.custody_observed=true end
    if change=='capacity' then observation.inventory_capacity_verified=true end
    assert(not R.enqueue_native_event(player,42,'quest.snapshot','loot:bad:'..change,{dungeon_loot_read=bad},lootAt),change)
end
local custody={lease_id='88888888-8888-4888-8888-888888888888',boot_id=AI_MMO.native_sessions.boot_id,
    character_guid=101,actor_generation=7,observed_at_ms=lootAt,defeat_observed_at_ms=lootAt-1000,
    expires_at_ms=lootAt+10000,phase='completed',reason='native_corpse_inventory_acquisition',
    item_guid='4611686018427388003',custody_observed=true,in_inventory=true,dungeon_completion_observed=false,
    evidence_source='native_corpse_inventory_acquisition'}
local custodyPayload={execution_lease_id=custody.lease_id,reason=custody.reason,dungeon_loot_receipt=custody}
assert(R.enqueue_native_event(player,42,'dungeon.loot.completed','loot:custody:test',custodyPayload,lootAt))
timers[#timers]()
assert(deliveries[#deliveries].body.occurred_at_ms==lootAt
    and deliveries[#deliveries].body.payload.dungeon_loot_receipt.item_guid==custody.item_guid,
    'real custody bridge changed native acquisition time or rounded item GUID')
for _,change in ipairs({'body','boot','epoch','source','time','custody','item','deadline','completion','kind'})do
    local bad={};for k,v in pairs(custody)do bad[k]=v end
    local kind='dungeon.loot.completed'
    if change=='body' then bad.character_guid=102 end
    if change=='boot' then bad.boot_id='99999999-9999-4999-8999-999999999999' end
    if change=='epoch' then bad.actor_generation=8 end
    if change=='source' then bad.evidence_source='candidate' end
    if change=='time' then bad.observed_at_ms=lootAt-1 end
    if change=='custody' then bad.custody_observed=false end
    if change=='item' then bad.item_guid='0' end
    if change=='deadline' then bad.expires_at_ms=lootAt end
    if change=='completion' then bad.dungeon_completion_observed=true end
    if change=='kind' then kind='dungeon.loot.failed' end
    assert(not R.enqueue_native_event(player,42,kind,'loot:custody:bad:'..change,
        {execution_lease_id=bad.lease_id,reason=bad.reason,dungeon_loot_receipt=bad},lootAt),change)
end
local uncertain={};for k,v in pairs(custody)do uncertain[k]=v end
uncertain.phase='indeterminate';uncertain.reason='native_slot_attempt_without_custody'
uncertain.item_guid='0';uncertain.custody_observed=false;uncertain.in_inventory=false
assert(R.enqueue_native_event(player,42,'dungeon.loot.failed','loot:custody:uncertain',
    {execution_lease_id=uncertain.lease_id,reason=uncertain.reason,dungeon_loot_receipt=uncertain},lootAt))
timers[#timers]()
assert(deliveries[#deliveries].body.payload.dungeon_loot_receipt.phase=='indeterminate')
io.open=originalOpen
print('Continuous-life real native quest/encounter receipt bridge and immutable transport retry PASS; not gameplay proof')

-- A cold soul lookup is transport, not a later native reward occurrence. Use
-- the real execution decorator: delayed mapping must not consume a replacement
-- lease, read a later body, or move the reward into a different runtime boot.
AI_MMO.chat_runtime.generation=function()return 7 end
local fences=0
function player:Whisper()fences=fences+1 end
local originalEnv=os.getenv
os.getenv=function(key)
    if key=='AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED' then return '1' end
    return originalEnv(key)
end
dofile('lua/scripts/13_continuous_quest_execution.lua')
os.getenv=originalEnv
local E=AI_MMO.continuous_quest_execution
assert(type(E.decorate_completion)=='function','fixture must enable the real production execution decorator')
local oldLease='88888888-8888-4888-8888-888888888888'
local newLease='99999999-9999-4999-8999-999999999999'
local activity='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
local originalBoot=AI_MMO.native_sessions.boot_id
local rewardAt=clock*1000
E.active[101]={target_id=9010,soul_id=42,generation=7,lease_id=oldLease,
    activity_id=activity,activity_version=4,expires_at_ms=rewardAt+1000}
local mapping
AI_MMO.find_playerbot_soul_async=function(guid,cb)assert(guid==101);mapping=cb;return true end
cachedSoul=nil
handlers[54](54,player,9010)
assert(mapping,'cold reward did not request soul mapping')
assert(E.active[101]==nil and fences==1,'native reward deferred originating lease retirement until mapping')
E.active[101]={target_id=9010,soul_id=42,generation=7,lease_id=newLease,
    activity_id=activity,activity_version=5,expires_at_ms=rewardAt+60000}
local replacement=E.active[101]
local replacementBoot='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
AI_MMO.native_sessions.boot_id=replacementBoot
clock=clock+2
function player:GetGUIDLow()error('prior body must not be accessed by a delayed mapping callback')end
function player:GetLevel()error('prior body must not be accessed by a delayed mapping callback')end
function player:GetXP()error('prior body must not be accessed by a delayed mapping callback')end
mapping(42)
timers[#timers]()
local coldReward=deliveries[#deliveries].body
assert(coldReward.payload.execution_lease_id==oldLease,'delayed mapping substituted the later execution lease')
assert(coldReward.payload.activity_version==4 and E.active[101]==replacement,'delayed reward consumed a newer activity')
assert(coldReward.source.boot_id==originalBoot and coldReward.occurred_at_ms==rewardAt,
    'native reward boot/time must be frozen at the actual core callback')
assert(coldReward.observed_at_ms>=coldReward.occurred_at_ms)
assert(coldReward.actor_generation==7 and coldReward.payload.level==23 and coldReward.payload.xp==456)
assert(fences==1,'only the originating native completion may fence its own execution')
print('Cold-mapped native quest reward preserves original body/boot/time/lease and replacement activity PASS')
