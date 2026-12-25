-- Evidence-only recovery must run without new-match readiness or model budget.
local now=100
local p={guid=9,epoch=1,ready=false,idle=true,level=25,instance=17}
local pending,timers,reports,choices,claims,queues=nil,{},0,0,0,0
os.time=function()return now end
os.getenv=function()return nil end
function CreateLuaEvent(fn)timers[#timers+1]=fn end
function p:GetGUIDLow()return self.guid end
local function snapshot(self)return self.epoch..':9:0:'..self.level..':33:'..self.instance..':1:2:44' end
local function readIdle(self)return self.idle and snapshot(self) or nil end
function p:ReadSoulWarsongOpportunity()
 return self.ready and self.level>=10 and self.level<=19 and self.instance==0 and readIdle(self) or nil
end
function p:QueueSoulWarsong()queues=queues+1;error('recovery cannot dispatch') end
AI_MMO={native_sessions={ready=true,boot_id='11111111-1111-4111-8111-111111111111'},
 chat_runtime={capture=function()return {epoch=p.epoch} end,
  resolve=function(ref)return ref.epoch==p.epoch and p or nil end,generation=function()return p.epoch end},
 json_get_string=function(body,key)return body[key] end}
AI_MMO.sidecar_post_async=function(path,body,_,cb)
 if path:match('/pvp%-idle$') then
  reports=reports+1;assert(body.snapshot==snapshot(p) and body.source=='native_warsong_idle');pending=cb
 elseif path:match('/decide$') then choices=choices+1;cb(200,{choice='decline'})
 elseif path:match('/claim$') then claims=claims+1;error('recovery cannot claim')
 else error('unexpected surface') end
end
local function fresh()
 now=100;p.epoch=1;p.ready=false;p.idle=true;p.level=25;p.instance=17;p.ReadSoulWarsongIdle=readIdle
 reports=0;choices=0;claims=0;queues=0;pending=nil;timers={}
 AI_MMO.native_sessions={ready=true,boot_id='11111111-1111-4111-8111-111111111111'}
 assert(loadfile(arg and arg[1] or 'lua/scripts/07_soul_pvp.lua'))()
 local P=AI_MMO.soul_pvp
 local old={id='previous-attempt',actor={epoch=1},outcome='unknown'}
 P.active[9]=old;P.cooldown[9]=1000
 return P,old
end
local P,old=fresh()
assert(P.request(p,now),'idle recovery must not require readiness for a new match')
assert(reports==1 and choices==0 and P.active[9]==old)
pending(200,{});pending(200,{})
assert(P.active[9]==nil and P.pending==0 and choices==0 and claims==0 and queues==0)
assert(P.cooldown[9]==1000,'recovery cannot reset refusal or budget/model backoff')
assert(not P.request(p,101),'recovery evidence has its own bounded polling cadence')
now=131;assert(P.request(p,now));pending(200,{})
assert(reports==2 and choices==0,'model backoff does not block evidence-only recovery')

for _,reason in ipairs({'quest_or_group','level','instance','model_backoff'}) do
 P,old=fresh();P.cooldown[9]=0;p.level=15;p.instance=0;p.ready=true
 if reason=='quest_or_group' then p.ready=false
 elseif reason=='level' then p.level=25
 elseif reason=='instance' then p.instance=17
 else P.cooldown[9]=1000 end
 assert(P.request(p,now));pending(200,{})
 assert(P.active[9]==nil and choices==0 and claims==0 and queues==0,reason)
end
P,old=fresh();P.cooldown[9]=0;p.level=15;p.instance=0;p.ready=true
assert(P.request(p,now));pending(200,{})
assert(choices==1 and claims==0 and queues==0,'only fresh eligible opportunity may request independent consent')

for _,change in ipairs({'failed','timeout','body','boot','publisher','snapshot','busy','replacement'}) do
 P,old=fresh();assert(P.request(p,now));local cb=pending
 if change=='timeout' then now=160
 elseif change=='body' then p.epoch=2
 elseif change=='boot' then AI_MMO.native_sessions.boot_id='22222222-2222-4222-8222-222222222222'
 elseif change=='publisher' then AI_MMO.native_sessions.ready=false
 elseif change=='snapshot' then p.instance=18
 elseif change=='busy' then p.idle=false
 elseif change=='replacement' then P.active[9]={id='replacement'} end
 local expected=P.active[9];cb(change=='failed' and 409 or 200,{})
 assert(P.active[9]==expected and P.pending==0 and choices==0 and queues==0,change..' cannot settle a different actor/job')
end
P=fresh();p.idle=false;assert(not P.request(p,now) and reports==0,'queued/match/pending packets never imply idle')
P=fresh();P.pending=2;assert(not P.request(p,now) and reports==0,'bounded concurrency')
P=fresh();P.active[9].reporting={};assert(not P.request(p,now),'do not race an outstanding evidence report')
P=fresh();p.ReadSoulWarsongIdle=nil;assert(not P.request(p,now),'old-native fallback cannot invent independent idle proof')
p.ready=true;p.level=15;p.instance=0;assert(P.request(p,now));pending(200,{})
assert(choices==0 and queues==0,'old-native proof cannot bypass model backoff')
print('Independent BG idle recovery, model backoff, exact identity, callback fencing and no replay PASS')
