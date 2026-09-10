local id='11111111-1111-4111-8111-111111111111'
local first={GetGUIDLow=function()return 70 end};local second={GetGUIDLow=function()return 80 end}
local expected,timers,posts,outcomes,samples,now,live
os.getenv=function(k)if k=='LIVING_WORLD_NATIVE_EVIDENCE_ENABLED'then return '1'elseif k=='AI_MMO_RENDEZVOUS_TRIAL_ID'then return id end end
local originalOpen=io.open
io.open=function(path,mode)if path=='/proc/sys/kernel/random/uuid'then return {read=function()return id end,close=function()end}end return originalOpen(path,mode)end
os.time=function()return now end
local function reset()
 timers,posts,outcomes,samples,now,live={},{},{},{},10,true
 expected={operation_id=id,expires_ms=300000,scope={boot_id=id,commitment_id=id,terms={meeting={spawn_id=30}},
  supplier={soul_id=7,character_guid=70,generation=1},recipient={soul_id=8,character_guid=80,generation=1}}}
 AI_MMO={native_sessions={ready=true,boot_id=id,confirmed=function()return true end,generation=function()return 1 end},
  cached_playerbot_soul=function(p)return p==first and 7 or 8 end,
  chat_runtime={capture=function(p)return p:GetGUIDLow()end,resolve=function(ref)if live then return ref==70 and first or second end end},
  rendezvous_results={publish=function(a,b,operation,commitment,spawn,cb)
   assert(a==first and b==second and operation==id and commitment==id and spawn==30);samples[#samples+1]=cb;return true
  end},sidecar_post_async=function(path,body,_,cb)posts[#posts+1]={path=path,body=body,cb=cb};return true end}
 CreateLuaEvent=function(fn,delay)timers[#timers+1]={fn=fn,delay=delay};return #timers end
 assert(loadfile('lua/scripts/25_production_json.lua'))();assert(loadfile('lua/scripts/34_rendezvous_watch.lua'))()
end
local function start()return AI_MMO.rendezvous_watch.start(first,second,expected,function(status,event)outcomes[#outcomes+1]={status,event}end)end
local function tick()local t=table.remove(timers,1);assert(t);t.fn()end
reset();assert(start() and not start());tick();assert(#samples==1)
samples[1]('observation_recorded',id,'meeting_observed');assert(outcomes[1][1]=='meeting_observed' and #posts==0)
tick();samples[2]('observation_recorded',id,'meeting_observed');assert(#outcomes==1)
tick();samples[3]('observation_recorded',id,'both_legs_ended');assert(#posts==1)
assert(posts[1].path=='/living-world/native/rendezvous/fail' and posts[1].body.expected_version==3 and posts[1].body.evidence_id==id)
posts[1].cb(200,'{"state":"failed","version":4,"duplicate":false}');tick()
assert(#outcomes==2 and outcomes[2][1]=='meeting_failed_reconciled' and not AI_MMO.rendezvous_watch.busy)
reset();assert(start());tick();samples[1]('observation_duplicate',id,'both_legs_ended');assert(#posts==0)
tick();samples[2]('observation_unconfirmed',id,'both_legs_ended');assert(#posts==0)
now=320;tick();assert(outcomes[1][1]=='observation_window_ended' and #posts==0)
reset();assert(start());live=false;tick();assert(outcomes[1][1]=='actor_changed' and #samples==0)
reset();assert(start());tick();samples[1]('observation_recorded',id,'both_legs_ended');tick()
posts[1].cb(200,'{"state":"failed","version":4,"duplicate":false}')
assert(outcomes[1][1]=='failure_unconfirmed' and #outcomes==1 and #posts==1)
reset();CreateLuaEvent=function()return nil end;assert(not start() and #samples==0)
reset();assert(start());tick();samples[1]('observation_recorded',id,'meeting_observed')
assert(not AI_MMO.rendezvous_watch.handoffConfirmed(id,'wrong'))
assert(AI_MMO.rendezvous_watch.handoffConfirmed(id,id));tick()
assert(#samples==1 and #posts==0 and outcomes[2][1]=='meeting_handed_off')
reset();local cancels=0
first.CancelRendezvousPair=function(_,peer,operation,spawn)
 assert(peer==second and operation==id and spawn==30);cancels=cancels+1;return true
end
assert(start());now=299;tick();assert(cancels==0)
samples[1]('observation_unconfirmed');now=300;tick();assert(cancels==1 and #posts==0)
samples[2]('observation_unconfirmed');tick();assert(cancels==1 and #posts==0,'no replay or release from boolean ack')
samples[3]('observation_recorded',id,'both_legs_ended');assert(#posts==1)
reset();first.CancelRendezvousPair=nil;assert(start());now=300;tick()
assert(outcomes[1][1]=='cancellation_unconfirmed' and #posts==0 and #samples==0,'old native runtime fails closed')
reset();expected.expires_ms=nil;assert(not start(),'unbounded cancellation rejected')
print('PASS rendezvous watch: meeting != delivery, terminal-only failure request, stale/duplicate suppression, bounded lifetime, identity loss and no failure replay; doubles only')
