-- Exercise the real Lua handoff after independent acceptance, before any claim.
local now=100
local timers={}
local pendingDecision,pendingClaim
local choices,claims,queues=0,0,0
local p={ready=true,snapshot='7:9:0:11:0:0:1:0:0',epoch=1}
os.time=function()return now end
os.getenv=function()return nil end
function CreateLuaEvent(fn)timers[#timers+1]=fn end
function p:GetGUIDLow()return 9 end
function p:ReadSoulWarsongIdle()return self.snapshot end
function p:ReadSoulWarsongOpportunity()return self.ready and self.snapshot or nil end
function p:QueueSoulWarsong(_,snapshot)
 assert(self.ready and snapshot==self.snapshot);queues=queues+1;return true
end
function p:ReadSoulWarsongProgress()return nil end
AI_MMO={native_sessions={ready=true,boot_id='11111111-1111-4111-8111-111111111111'},
 chat_runtime={MAX_PLAYERS=3200,SCAN_WINDOW=1200,
  capture=function()return {epoch=p.epoch} end,
  resolve=function(ref)return ref.epoch==p.epoch and p or nil end,
  generation=function()return p.epoch end},
 json_get_string=function(body,key)return type(body)=='string' and body:match('"'..key..'"%s*:%s*"(.-)"') or nil end}
AI_MMO.sidecar_post_async=function(path,body,_,callback)
 if path:match('/pvp%-idle$') then callback(200,'{}')
 elseif path:match('/decide$') then choices=choices+1;pendingDecision=callback
 elseif path:match('/claim$') then claims=claims+1;pendingClaim=callback
 elseif path:match('/receipt$') then callback(200,'{}')
 else error('unexpected_surface') end
end
local function fresh()
 now=100;p.ready=true;p.epoch=1;p.snapshot='7:9:0:11:0:0:1:0:0'
 AI_MMO.native_sessions={ready=true,boot_id='11111111-1111-4111-8111-111111111111'}
 choices=0;claims=0;queues=0;pendingDecision=nil;pendingClaim=nil
 assert(loadfile('lua/scripts/07_soul_pvp.lua'))()
 local P=AI_MMO.soul_pvp;assert(P.request(p,now));return P
end
local function accept(deadline)
 pendingDecision(200,'{"choice":"accept","action":"queue_warsong","claim_expires_at_ms":'..tostring(deadline or 115000)..'}')
end
local function claimed(status)
 pendingClaim(status or 200,'{"action":"queue_warsong"}')
end

local P=fresh();p.ready=false;now=103;accept()
assert(P.pending==1 and P.jobs[9], 'accepted choice must survive transient readiness loss inside its original claim window')
assert(claims==0 and queues==0,'no claim or packet while native readiness is absent')
now=104;P.advance(now);assert(claims==0)
p.ready=true;now=105;P.advance(now)
assert(choices==1 and claims==1 and queues==0,'recover same-snapshot readiness without another model call')
P.advance(now);assert(claims==1,'one claim only')
claimed();claimed();assert(queues==1 and P.pending==0,'single packet, even for duplicate claim callback')

for _,change in ipairs({'expired','snapshot','body','boot','unready'}) do
 P=fresh();p.ready=false;now=103;accept()
 if change=='expired' then now=115;p.ready=true
 elseif change=='snapshot' then now=104;p.ready=true;p.snapshot='7:9:0:11:1:0:1:0:0'
 elseif change=='body' then now=104;p.ready=true;p.epoch=2
 elseif change=='boot' then now=104;p.ready=true;AI_MMO.native_sessions.boot_id='22222222-2222-4222-8222-222222222222'
 else now=115 end
 P.advance(now);assert(claims==0 and queues==0 and P.pending==0,change..' must retire without authority')
end

-- Failed/uncertain claims are not retried or rearmed after readiness recovers.
P=fresh();p.ready=false;now=103;accept();p.ready=true;now=104;P.advance(now)
claimed(409);now=105;P.advance(now)
assert(claims==1 and queues==0 and P.pending==0,'do not retry a failed claim')
P=fresh();now=103;accept();p.ready=false;claimed();p.ready=true;now=104;P.advance(now)
assert(claims==1 and queues==0 and P.pending==0,'do not rearm a rejected post-claim dispatch')

-- No server deadline means old immediate-only behavior, never a new wait grant.
P=fresh();p.ready=false;pendingDecision(200,'{"choice":"accept","action":"queue_warsong"}')
assert(P.pending==0 and claims==0)
P=fresh();p.ready=false;accept(999999999999999)
assert(P.pending==0 and claims==0,'unbounded deadline cannot extend the original job')
P=fresh();p.ready=false;now=150;accept(165000)
assert(P.pending==1 and P.jobs[9].claimDeadline==160000,'take the earlier original deadline, never extend the job')
now=160;p.ready=true;P.advance(now);assert(P.pending==0 and claims==0)
for _,invalid in ipairs({'114999.5','1e15','"115000"','0','99999'}) do
 P=fresh();pendingDecision(200,'{"choice":"accept","action":"queue_warsong","claim_expires_at_ms":'..invalid..'}')
 assert(P.pending==0 and claims==0,'invalid/expired deadline must fail closed: '..invalid)
end

-- World updates resume only bounded accepted jobs at one-second cadence. They
-- do not rescan the 3,000-body population or ask for fresh model choices.
local world,reads=nil,0
function RegisterServerEvent(event,fn)assert(event==13);world=fn end
function GetPlayersInWorld()reads=reads+1;return {p} end
function p:GetTeam()return 0 end
AI_MMO.is_playerbot_session=function()return true end
os.getenv=function(key)if key=='AI_MMO_SOUL_PVP_ALLIANCE_GUIDS' then return '9' end end
P=fresh();world();p.ready=false;now=103;accept();world()
assert(reads==1 and claims==0)
now=104;p.ready=true;world();world()
assert(reads==1 and choices==1 and claims==1,'bounded readiness retry without a population/model rescan')
claimed();assert(queues==1)
print('Soul PvP bounded pre-claim readiness recovery and no-replay regressions PASS')
