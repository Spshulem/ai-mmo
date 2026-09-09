-- Explicitly configured experiment, not autonomous soul consent or job policy.
-- The private manifest is written after native boot/session registration. It
-- carries both controller decisions; this runner never substitutes acceptance.
local T={enabled=false,outcome='disabled'};AI_MMO.rendezvous_trial=T
local trial=os.getenv('AI_MMO_RENDEZVOUS_TRIAL_ID') or ''
local deadline=tonumber(os.getenv('AI_MMO_RENDEZVOUS_DEADLINE_UNIX'))
if os.getenv('AI_MMO_RENDEZVOUS_TRIAL_ENABLED')~='1' or os.getenv('LIVING_WORLD_NATIVE_EVIDENCE_ENABLED')~='1'
 or #trial~=36 or trial:find('[^0-9a-f%-]') or not deadline or deadline%1~=0
 or deadline<=os.time() or deadline>os.time()+3600 then return end
local path='/azerothcore/env/dist/logs/ai-mmo-rendezvous-'..trial..'.json'
T.enabled=true;T.outcome='waiting_for_manifest'
local function stop(reason)T.enabled=false;T.outcome=reason;print('[ai-mmo] rendezvous_trial outcome='..reason)end
function T.tick()
 if not T.enabled then return end
 if os.time()>=deadline then stop('trial_expired');return end
 local N,C,F=AI_MMO.native_sessions,AI_MMO.chat_runtime,AI_MMO.rendezvous_agreement
 if not N or not N.ready or not C or not F or type(AI_MMO.production_decode)~='function'then return end
 local file=io.open(path,'r');if not file then return end
 local raw=file:read(8193);file:close()
 if type(raw)~='string' or #raw>8192 then stop('invalid_manifest');return end
 local ok,intent=pcall(AI_MMO.production_decode,raw)
 if not ok or type(intent)~='table' or type(intent.scope)~='table' or intent.operation_id~=trial
  or intent.scope.boot_id~=N.boot_id then stop('manifest_identity_changed');return end
 local scope=intent.scope
 if type(scope.supplier)~='table' or type(scope.recipient)~='table' or scope.supplier.soul_id==scope.recipient.soul_id
  or type(intent.expires_ms)~='number' or intent.expires_ms<=os.time()*1000+5000
  or intent.expires_ms>deadline*1000 or type(intent.decisions)~='table' then stop('invalid_manifest');return end
 local decisions={}
 for _,a in ipairs({scope.supplier,scope.recipient})do
  if not N.enrolled(a.soul_id) or intent.decisions[tostring(a.soul_id)]~='meet'then stop('consent_unconfirmed');return end
  decisions[a.soul_id]='meet'
 end
 local actors={};local players=GetPlayersInWorld() or {}
 for i=1,math.min(#players,1200)do
  local p=players[i]
  for index,a in ipairs({scope.supplier,scope.recipient})do
   if p:GetGUIDLow()==a.character_guid and C.actor_kind(p)=='playerbot' and N.confirmed(p)
    and N.generation(p)==a.generation and AI_MMO.cached_playerbot_soul(p)==a.soul_id then actors[index]=p end
  end
 end
 if not actors[1] or not actors[2]then return end
 -- Waiting for ordinary work to finish must not consume the durable attempt.
 -- The agreement and sender independently recheck readiness before dispatch.
 local ready=pcall(function()
  local spawn=scope.terms.meeting.spawn_id
  for _,p in ipairs(actors)do
   local sample=p:ReadRendezvousReadiness(trial,spawn)
   assert(type(sample)=='table' and sample.operation_id==trial and sample.character_guid==p:GetGUIDLow()
    and sample.eligible==true and sample.attempted==false and type(sample.observed_ms)=='number'
    -- os.time has second resolution; the native sample has milliseconds.
    -- Server-side evidence validation still uses its millisecond clock.
    and sample.observed_ms<(os.time()+1)*1000 and os.time()*1000-sample.observed_ms<=5000
    and type(sample.meeting)=='table' and sample.meeting.spawn_id==spawn)
  end
 end)
 if not ready then T.outcome='waiting_for_native_readiness';return end
 -- A reload/restart cannot rearm an uncertain proposal or native send.
 local claimed=os.execute('mkdir -m 700 /azerothcore/env/dist/logs/ai-mmo-rendezvous-controller-'..trial..'.once 2>/dev/null')
 if claimed~=true and claimed~=0 then stop('attempt_claim_unavailable');return end
 T.enabled=false;T.outcome='agreement_pending'
 local started=F.start(actors[1],actors[2],{operation_id=trial,scope=scope,expires_ms=intent.expires_ms},decisions,function(outcome)
  T.outcome=outcome;print('[ai-mmo] rendezvous_trial outcome='..outcome)
 end)
 if not started then stop('agreement_preflight_rejected')end
end
CreateLuaEvent(function()if not pcall(T.tick)then stop('trial_unconfirmed')end end,5000,0)
