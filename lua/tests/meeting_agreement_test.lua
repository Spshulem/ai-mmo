local id='11111111-1111-4111-8111-111111111111';local event1='22222222-2222-4222-8222-222222222222';local event2='33333333-3333-4333-8333-333333333333'
local original=io.open;local ids={event1,event2}
io.open=function(path,mode)if path=='/proc/sys/kernel/random/uuid'then local v=table.remove(ids,1);return {read=function()return v end,close=function()end}end return original(path,mode)end
local first={GetGUIDLow=function()return 70 end};local second={GetGUIDLow=function()return 80 end}
local intent,offers,posts,dispatches,outcomes,timer,live,enabled
os.getenv=function()return enabled and '1' or '0'end;os.time=function()return 10 end
local function reset()
 ids={event1,event2};offers={};posts={};dispatches={};outcomes={};live=true;enabled=true
 intent={operation_id=id,expires_ms=30000,command_authorized=false,native_offer_required=true,scope={commitment_id=id,boot_id=id,
  supplier={soul_id=7,character_guid=70,generation=1},recipient={soul_id=8,character_guid=80,generation=1},terms={kind='rendezvous'}}}
 AI_MMO={native_sessions={ready=true,boot_id=id,confirmed=function()return live end,enrolled=function()return true end,generation=function()return 1 end},
  cached_playerbot_soul=function(p)return p==first and 7 or 8 end,
  chat_runtime={capture=function(p)return p:GetGUIDLow()end,resolve=function(ref)if live then return ref==70 and first or second end end,actor_kind=function()return 'playerbot'end},
  production_decode=function(raw)return raw end,
  rendezvous_offers={publishDiscovered=function(a,b,operation,commitment,terms,decision,cb)
   offers[#offers+1]={a,b,operation,commitment,terms,decision,cb};return true end},
  meeting_dispatch={start=function(a,b,expected,operation,cb)dispatches[#dispatches+1]={a,b,expected,operation,cb};return true end},
  sidecar_post_async=function(path,body,headers,cb)posts[#posts+1]={path,body,cb};return true end}
 CreateLuaEvent=function(cb)timer=cb;return 1 end
 assert(loadfile('lua/scripts/35_meeting_agreement.lua'))()
end
local function start()return AI_MMO.meeting_agreement.start(first,second,intent,function(v)outcomes[#outcomes+1]=v end)end
reset();assert(start() and not start());offers[1][7]('offer_recorded',event1);offers[2][7]('offer_recorded',event2)
assert(posts[1][1]=='/living-world/native/meeting-rendezvous/propose');posts[1][3](200,{state='proposed',version=0})
assert(posts[2][1]:match('/accept$') and posts[2][2].expected_version==0);posts[2][3](200,{state='proposed',version=1})
assert(posts[3][2].expected_version==1);posts[3][3](200,{state='accepted',version=2});assert(#dispatches==1 and dispatches[1][4].operation_id==id)
dispatches[1][5]('commands_submitted');timer();assert(outcomes[1]=='commands_submitted' and not start())
reset();assert(start());offers[1][7]('offer_unconfirmed',event1);assert(outcomes[1]=='offer_unconfirmed' and #posts==0)
reset();assert(start());live=false;offers[1][7]('offer_recorded',event1);assert(outcomes[1]=='actor_changed')
reset();assert(start());timer();assert(outcomes[1]=='agreement_timeout' and not start())
reset();enabled=false;assert(not start());enabled=true
reset();intent.scope.commitment_id=event1;assert(not start())
reset();intent.command_authorized=true;assert(not start())
reset();AI_MMO.meeting_agreement.active=20;assert(not start())
reset();AI_MMO.meeting_agreement.count=1000;assert(not start())
reset();CreateLuaEvent=function()return nil end;assert(start() and outcomes[1]=='agreement_timeout' and not start())
print('PASS discovered agreement: bilateral native offers, sequential durable acceptance, bounded dispatch handoff and no retry')
