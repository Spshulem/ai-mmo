local events,timers,sent,receipts={}, {}, {}, {}
local enabled,near,alive,claimMode=true,true,true,'ok'
local cast=0
local player,bot={id=1},{id=2}
for _,p in ipairs({player,bot}) do
 function p:GetGUIDLow()return self.id end
 function p:IsAlive()return true end
 function p:IsInCombat()return false end
 function p:SendChatMessageToPlayer(_,__,text)sent[#sent+1]=text end
end
function bot:CastSpell(target,spell,triggered)
 assert(target==player and spell==7266 and not triggered);cast=cast+1
 events[9](9,player,bot)
end
os.getenv=function()return enabled and '1' or '0' end
function RegisterPlayerEvent(id,fn)events[id]=fn end
function CreateLuaEvent(fn,ms)timers[#timers+1]={fn=fn,ms=ms}end
AI_MMO={client_text=function(s)return s end,chat_runtime={
 capture=function(p)return {guid=p.id}end,
 resolve=function(ref)if alive then return ref.guid==1 and player or bot end end,
 near=function()return near end,attend=function()end,
},sidecar_post_async=function(path,body,_,cb)
 if path:find('/claim') then
  if claimMode=='lost' then cb(0,nil)
  elseif claimMode=='duplicate' then cb(200,'{"dispatch":false}')
  else cb(200,'{"dispatch":true}');cb(200,'{"dispatch":true}') end
 else receipts[#receipts+1]=body.state;cb(200,'{}') end
end}
local function fresh()assert(loadfile('lua/scripts/05_soul_duel.lua'))();return AI_MMO.soul_duel end
local D=fresh()
for _,s in ipairs({'duel','duel me','DUEL ME HERE','duel me now','can we duel?'}) do assert(D.is_request(s)) end
for _,s in ipairs({"don't duel me",'no duel','duel someone else','I won a duel','can we trade?'}) do assert(not D.is_request(s)) end
assert(D.handle(player,bot,'duel me at the gate','ambiguous') and cast==0)
assert(D.handle(player,bot,"don't duel me",'negative') and cast==0)
enabled=false;assert(D.handle(player,bot,'duel','a') and cast==0);enabled=true
near=false;assert(D.handle(player,bot,'duel','b') and cast==0);near=true
assert(D.handle(player,bot,'DUEL ME HERE','c') and cast==1)
assert(D.handle(player,bot,'duel me now','d') and cast==1)
events[10](10,player,bot);events[11](11,player,bot,1)
assert(table.concat(receipts,',')=='requested,started,completed')
assert(not D.active[2])
-- Native events are not replayable once terminal.
events[11](11,player,bot,1);assert(#receipts==3)
claimMode='lost';D=fresh();D.handle(player,bot,'duel','e');assert(cast==1)
claimMode='duplicate';D=fresh();D.handle(player,bot,'duel','f');assert(cast==1)
-- Re-resolve after asynchronous reservation: disconnected actors cannot execute.
claimMode='ok';alive=false;D=fresh();D.handle(player,bot,'duel','g');assert(cast==1);alive=true
-- Native handler may reject without an event. No success language follows.
function bot:CastSpell()cast=cast+1 end
D=fresh();D.handle(player,bot,'duel','h')
for _,timer in ipairs(timers) do if timer.ms==5000 then timer.fn() end end
assert(receipts[#receipts]=='indeterminate')
for _,line in ipairs(sent) do assert(not line:lower():find('goldshire') and not line:lower():find('heading out')) end
print('native soul duel loop tests: PASS')
