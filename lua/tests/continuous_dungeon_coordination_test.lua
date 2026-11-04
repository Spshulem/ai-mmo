local now=1000;os.time=function()return now end
local flag='1';local selected={};for i=101,200 do selected[#selected+1]=tostring(i)end
os.getenv=function(key)if key=='AI_MMO_FIXED_COHORT_SIZE' then return nil end;if key=='AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS' then return table.concat(selected,',')end;return flag end
local function uuid(n)return string.format('00000000-0000-4000-8000-%012d',n)end
local serial=1000;io.open=function(path)assert(path=='/proc/sys/kernel/random/uuid');return{
  read=function()serial=serial+1;return uuid(serial)end,close=function()end}end
local timers={};function CreateLuaEvent(fn)timers[#timers+1]=fn end;function RegisterServerEvent()end
local boot=uuid(1);local actors={};local reads,lookups,claims,submits,commands,events=0,0,0,0,0,0
local pollCb,claimCb,dispatchCb,currentCb,nativeInput
local candidate={run_id=uuid(90),expires_at_ms=1200000,native_execution_observed=false,members={}}
for i=1,5 do
  local observation={character_guid=100+i,native_generation=20+i,actor_generation=7,dungeon_id=6,dungeon_map_id=36,
    level=20,minimum_level=15,maximum_level=25,team_id=0,talent_points=11,
    native_role=i==1 and 'tank' or i==2 and 'healer' or 'damage',level_in_catalog_range=true,native_lock_present=false,
    idle_for_lfg=true,execution_available=false,evidence_source='native_lfg_readiness'}
  candidate.members[i]={soul_id=i,observation=observation}
  local p={guid=100+i,soul=i,generation=7,row=observation};actors[p.guid]=p
  function p:GetGUIDLow()return self.guid end
  function p:ReadSoulDungeonObservation()reads=reads+1;local row={};for k,v in pairs(self.row)do row[k]=v end;return row end
  function p:SubmitSoulDungeonAuthority(run,dispatch,b,expiry,team,roster)
    assert(run==candidate.run_id and b==boot and expiry==candidate.expires_at_ms and team==0 and type(roster)=='string')
    submits=submits+1;self.receipt={run_id=run,dispatch_id=dispatch,boot_id=b,lease_id=uuid(10+self.soul),
      character_guid=self.guid,native_generation=self.row.native_generation,expires_at_ms=expiry,
      phase='admitted',evidence_source='native_dungeon_preparation',gameplay_completion_observed=false};return true
  end
  function p:ReadSoulDungeonAuthority()return self.receipt end
  function p:DispatchSoulDungeonAuthority()commands=commands+1;return true end
  function p:CancelSoulDungeonAuthority()return true end
end
function GetPlayerByGUID(guid)assert(guid>=101 and guid<=200,'outside cohort lookup');lookups=lookups+1;return actors[guid]end
AI_MMO={native_sessions={boot_id=boot,ready=true},cached_playerbot_soul=function(p)return p.soul end,
  chat_runtime={generation=function(p)return p.generation end,capture=function(p)return{guid=p.guid,generation=p.generation}end,
    resolve=function(ref)local p=actors[ref.guid];return p and p.generation==ref.generation and p or nil end},
  production_decode=function(v)return v end,sidecar_get_async=function(_,_,cb)pollCb=cb;return true end,
  sidecar_post_async=function(path,input,_,cb)
    if path=='/soul/life/dungeon-preparations/native-claim' then
      assert(input.boot_id==boot and input.run_constraint=='dungeon_run:'..candidate.run_id and #input.events==5)
      for i,e in ipairs(input.events)do assert(e.kind=='dungeon.preparation.snapshot' and e.soul_id==i
        and e.actor_generation==7 and e.authority=='observed' and e.payload.dungeon_observation.execution_available==false
        and e.occurred_at_ms==now*1000 and e.dedupe_key=='dungeon-readiness:'..e.event_id)end
      claims=claims+1;nativeInput=input;claimCb=cb
    elseif path=='/soul/life/dungeon-preparations/dispatch' then
      for i,id in ipairs(input.fresh_event_ids)do assert(id==nativeInput.events[i].event_id)end;dispatchCb=cb
    else assert(path=='/soul/life/dungeon-preparations/current');currentCb=cb end
    return true end,soul_progress={enqueue_native_event=function()events=events+1;return true end}}
dofile('lua/scripts/12_continuous_dungeon.lua');local D=AI_MMO.continuous_dungeon
local function answer()pollCb(200,{boot_id=boot,candidates={candidate}})end
D.drive();candidate.members[5].observation.character_guid=201
answer();assert(claims==0 and submits==0,'outside cohort candidate cannot become a native read or claim')
candidate.members[5].observation.character_guid=105
now=now+5;D.drive();actors[105].generation=8;answer();assert(claims==0,'changed actor epoch denies complete claim');actors[105].generation=7
now=now+5;D.drive();local valid=candidate.members[5].observation
candidate.members[5].observation={};for k,v in pairs(valid)do candidate.members[5].observation[k]=v end
candidate.members[5].observation.native_generation=999;answer();assert(claims==0,'changed native generation cannot borrow old approval')
candidate.members[5].observation=valid
now=now+5;D.drive();answer();answer();assert(claims==1 and submits==0 and commands==0,'discovery/read-only claims are not native dispatch')
local run={run_constraint='dungeon_run:'..candidate.run_id,execution_available=false,team_id=0,bindings={}}
local transport={run_id=candidate.run_id,dispatch_id=uuid(91),boot_id=boot,team_id=0,dungeon_id=6,dungeon_map_id=36,
  expires_at_ms=candidate.expires_at_ms,members={},evidence_source='persisted_dungeon_preparation',native_execution_observed=false}
local encoded={}
for i=1,5 do
  local b={lease_id=uuid(10+i),soul_id=i,activity_id=uuid(20+i),activity_version=1,character_guid=100+i,
    actor_generation=7,native_generation=20+i,expires_at_ms=candidate.expires_at_ms,native_role=valid.native_role}
  b.native_role=candidate.members[i].observation.native_role;run.bindings[i]=b
  local m={};for k,v in pairs(b)do m[k]=v end;m.role_mask=i==1 and 2 or i==2 and 4 or 8;transport.members[i]=m
  encoded[i]=string.format('%d:%d:%d:%s',b.character_guid,b.native_generation,m.role_mask,b.lease_id)
end
transport.roster_encoding=table.concat(encoded,';')
claimCb(200,run);claimCb(200,run);assert(submits==0 and commands==0)
dispatchCb(200,transport);dispatchCb(200,transport);assert(submits==5 and commands==0)
D.drive();currentCb(200,{boot_id=boot,run_id=candidate.run_id,dispatch_id=transport.dispatch_id,current=true})
assert(commands==5 and events==0,'queue preparation has exactly five commands and no invented completion')
assert(not D.observe_candidate(candidate,boot),'consumed run cannot replay through fresh observation')
for _,fn in ipairs(timers)do fn()end;assert(submits==5 and commands==5)
flag='0';assert(not D.observe_candidate(candidate,boot),'disabled gate cannot observe or dispatch')
print('Dungeon automatic coordination: exact five reads, immutable native claim, stale identity/cohort rejection, one-shot dispatch PASS; not gameplay proof')
