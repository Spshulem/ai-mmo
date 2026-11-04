local now=1000;os.time=function()return now end
local flag='1';local ids={};for i=101,200 do ids[#ids+1]=tostring(i)end
os.getenv=function(key)if key=='AI_MMO_FIXED_COHORT_SIZE' then return nil end;if key=='AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS' then return table.concat(ids,',')end;return flag end
local timers={};function CreateLuaEvent(fn)timers[#timers+1]=fn end
function RegisterServerEvent()end
local boot='11111111-1111-4111-8111-111111111111'
local function uuid(n)return string.format('00000000-0000-4000-8000-%012d',n)end
local actors,receipts,claimCb,dispatchCb,checkCb={},{},nil,nil,nil
local submits,commands,cancels,events=0,0,0,0
local queued={}
for i=1,5 do
    local p={guid=100+i,soul=i,generation=7,native=21+i};actors[p.guid]=p
    function p:GetGUIDLow()return self.guid end
    function p:SubmitSoulDungeonAuthority(run,dispatch,b,expiry,team,roster)
        assert(b==boot and expiry==1300000 and team==0 and type(roster)=='string')
        submits=submits+1
        receipts[self.guid]={run_id=run,dispatch_id=dispatch,boot_id=b,lease_id=uuid(10+self.soul),
            character_guid=self.guid,native_generation=self.native,expires_at_ms=expiry,
            phase='submitted',observed_at_ms=now*1000,queued_at_ms=0,
            evidence_source='native_dungeon_preparation',gameplay_completion_observed=false}
        return true
    end
    function p:ReadSoulDungeonAuthority()return receipts[self.guid]end
    function p:DispatchSoulDungeonAuthority(lease,native)
        assert(native==self.native and lease==uuid(10+self.soul));commands=commands+1;return true
    end
    function p:CancelSoulDungeonAuthority(_,native)assert(native==self.native);cancels=cancels+1;return true end
end
function GetPlayerByGUID(id)assert(id>=101 and id<=200,'outside-cohort actor lookup');return actors[id]end
AI_MMO={native_sessions={boot_id=boot,ready=true},cached_playerbot_soul=function(p)return p.soul end,
    chat_runtime={capture=function(p)return {guid=p.guid,generation=p.generation}end,generation=function(p)return p.generation end,
        resolve=function(ref)local p=actors[ref.guid];return p and p.generation==ref.generation and p or nil end},
    production_decode=function(v)return v end,
    sidecar_post_async=function(path,input,_,cb)
        assert(input.boot_id==boot)
        if path=='/soul/life/dungeon-preparations/claim' then assert(#input.fresh_event_ids==5);claimCb=cb
        elseif path=='/soul/life/dungeon-preparations/dispatch' then assert(#input.fresh_event_ids==5);dispatchCb=cb
        else assert(path=='/soul/life/dungeon-preparations/current' and #input.lease_ids==5);checkCb=cb end
        return true end,
    soul_progress={enqueue_native_event=function(p,soul,kind,dedupe,payload,occurred)
        assert(p.soul==soul and payload.dungeon_preparation_receipt.gameplay_completion_observed==false)
        assert(occurred==payload.dungeon_preparation_receipt.observed_at_ms)
        events=events+1;queued[#queued+1]={kind=kind,payload=payload};return true end}}
dofile('lua/scripts/12_continuous_dungeon.lua')
local D=AI_MMO.continuous_dungeon
local input={boot_id=boot,fresh_event_ids={uuid(1),uuid(2),uuid(3),uuid(4),uuid(5)}}
local function fixture(serial)
    local run={run_constraint='dungeon_run:'..uuid(100+serial),execution_available=false,team_id=0,bindings={}}
    for i=1,5 do run.bindings[i]={lease_id=uuid(10+i),soul_id=i,activity_id=uuid(20+i),activity_version=1,
        character_guid=100+i,actor_generation=7,native_generation=21+i,expires_at_ms=1300000,
        native_role=i==1 and 'tank' or i==2 and 'healer' or 'damage'} end
    local t={run_id=uuid(100+serial),dispatch_id=uuid(200+serial),boot_id=boot,team_id=0,
        dungeon_id=6,dungeon_map_id=36,expires_at_ms=1300000,members={},evidence_source='persisted_dungeon_preparation',
        native_execution_observed=false}
    local encoded={}
    for i,b in ipairs(run.bindings) do
        local m={};for k,v in pairs(b)do m[k]=v end;m.role_mask=i==1 and 2 or i==2 and 4 or 8;t.members[i]=m
        encoded[i]=string.format('%d:%d:%d:%s',b.character_guid,b.native_generation,m.role_mask,b.lease_id)
    end
    t.roster_encoding=table.concat(encoded,';');return run,t
end
local run,t=fixture(1)
local function proof(current)return {boot_id=boot,run_id=t.run_id,dispatch_id=t.dispatch_id,current=current}end
assert(D.request(input));claimCb(200,run);claimCb(200,run)
assert(submits==0 and commands==0,'DB claim is not native admission')
dispatchCb(200,t);dispatchCb(200,t);assert(submits==5 and commands==0,'enqueue cannot dispatch or replay')
D.drive();checkCb(200,proof(true));assert(commands==0,'five submitted mailboxes are not native admission')
for _,r in pairs(receipts)do r.phase='admitted' end
now=now+2;D.drive();assert(commands==0,'fresh persisted-consent read is required before native commands')
checkCb(200,proof(true));checkCb(200,proof(true))
assert(commands==5,'exact five native dispatch commands only once')
D.drive();assert(commands==5 and events==0,'queue commands do not certify gameplay')
now=now+2;D.drive();checkCb(200,proof(false))
assert(cancels==5 and next(D.active)~=nil,'revoked consent stops authority but briefly retains native receipt tracking')
assert(events==0,'preparation cancellation is not a dungeon outcome')
now=now+31;D.drive();assert(next(D.active)==nil,'missing native receipts are forgotten without fabricated outcomes')
assert(D.request(input));claimCb(200,run);assert(next(D.active)==nil and submits==5,'same run cannot replay after revocation')
run,t=fixture(2);assert(D.request(input));claimCb(200,run);actors[105].generation=8;dispatchCb(200,t)
assert(submits==5,'replacement before native submit denies the complete roster');actors[105].generation=7
run,t=fixture(3);assert(D.request(input));claimCb(200,run);t.roster_encoding=t.roster_encoding..';';dispatchCb(200,t)
assert(submits==5,'transport roster substitutions cannot reach native admission')
run,t=fixture(4);assert(D.request(input));claimCb(200,run);dispatchCb(200,t);assert(submits==10)
for _,r in pairs(receipts)do r.phase='admitted' end
now=now+2;D.drive();checkCb(503,nil);assert(commands==5,'model-side transport failure cannot renew or dispatch')
now=now+31;D.drive();assert(next(D.active)==nil)
run,t=fixture(5);assert(D.request(input));claimCb(200,run);dispatchCb(200,t)
for _,r in pairs(receipts)do r.phase='preparation_ended';r.reason='formed_group_or_instance_observed'
    r.observed_at_ms=now*1000;r.queued_at_ms=now*1000-1 end
D.drive();assert(next(D.active)==nil and events==5,'five actual preparation receipts, not dungeon wins')
for _,e in ipairs(queued)do assert(e.kind=='dungeon.preparation.ended')end
run,t=fixture(6);assert(D.request(input));claimCb(200,run);AI_MMO.native_sessions.boot_id=uuid(999);dispatchCb(200,t)
assert(submits==15 and commands==5,'restart before admission denies old preparation');AI_MMO.native_sessions.boot_id=boot
run,t=fixture(7);assert(D.request(input));claimCb(200,run);dispatchCb(200,t)
now=1301;D.drive();assert(commands==5,'finite preparation expires without renewal')
now=1332;D.drive();assert(next(D.active)==nil,'expiry without native receipt never invents outcomes')
flag='0';assert(not D.request(input),'disabled feature cannot claim or dispatch')
for _,fn in ipairs(timers)do fn()end
assert(commands==5 and events==5,'late timeouts cannot replay gameplay or invent outcomes')
print('Dungeon preparation: persisted values, all-five native admission, current consent, one-shot commands, cancellation/restart/expiry PASS; not gameplay proof')
