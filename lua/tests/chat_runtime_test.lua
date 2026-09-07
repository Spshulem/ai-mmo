local events, players, now = {}, {}, 1000
local realTime = os.time
os.time = function() return now end
function RegisterPlayerEvent(id, fn) events[id] = fn end
function GetPlayerByName(name) return players[name] end
AI_MMO = {}
local function player(name, guid)
    local p = {name=name,guid=guid,valid=true,zone=1,member=true}
    function p:IsInWorld() assert(self.valid, 'stale userdata'); return true end
    function p:GetGUIDLow() assert(self.valid); return self.guid end
    function p:GetName() assert(self.valid); return self.name end
    function p:GetMapId() return 0 end
    function p:GetInstanceId() return 0 end
    function p:GetPhaseMask() return 1 end
    function p:GetZoneId() return self.zone end
    function p:GetTeam() return 0 end
    function p:GetDistance() return 10 end
    function p:GetGroup() return nil end
    function p:GetLevel() return 2 end
    function p:SharesChatChannel(other, channel) return channel==1 and self.member and other.member and self.zone==other.zone end
    players[name]=p
    return p
end
assert(loadfile('lua/scripts/01_chat_runtime.lua'))()
local r=AI_MMO.chat_runtime
local a,b=player('Alpha',1),player('Beta',2)
local ref=r.capture(a)
a.valid=false
a=player('Alpha',1)
assert(r.resolve(ref)==a, 'must reacquire fresh userdata')
events[4](4,a)
assert(r.resolve(ref)==nil, 'logout cancels old work')
events[3](3,a)
assert(r.resolve(ref)==nil, 'relogin must not revive old work')
assert(r.shares(a,b))
b.zone=2; assert(not r.shares(a,b)); b.zone=1
b.member=false; assert(not r.shares(a,b)); b.member=true
local entry=r.observe(a,'anyone questing?',{b},false,0)
assert(not r.audit_safe(b),'human context must not enter synthetic audit')
assert(#r.context(b)==1)
local c=player('Gamma',3)
assert(#r.context(c)==0, 'latecomer did not hear historical speech')
b.zone=2; assert(#r.context(b)==0); b.zone=1
r.offer(a,{b},'general')
assert(r.accept(b,a,'im down')=='invite me')
assert(r.accept(b,a,'im down')==nil, 'offer consumed once')
r.offer(a,{b},'general'); now=now+181
assert(r.accept(b,a,'yes')==nil, 'expired offer')
assert(#r.context(b)==0, 'context expires')
assert(r.audit_safe(b),'expired unrelated human context no longer supplied')
local safe=r.observe(a,'synthetic fixture',{b},true,0);safe.audit_safe=true
assert(r.audit_safe(b))
local tainted=r.observe(a,'reply derived from human text',{b},true,1);tainted.audit_safe=false
assert(not r.audit_safe(b),'synthetic replies can carry human-derived content')
assert(r.accept(c,a,'sure')==nil, 'no unobserved consent')
assert(not r.may_reply(2), 'two-reply chain ends')
assert(r.may_reply(1))
local crowd={}
for i=1,1201 do crowd[i]=player('Crowd'..i,100+i) end
r.observe(a,'public fixture',crowd,true,0)
assert(#r.context(crowd[1000])==1,'thousandth listener must receive shared context')
assert(#r.context(crowd[1200])==1,'human headroom must remain covered')
assert(#r.context(crowd[1201])==0,'audience memory remains bounded')
r.offer(a,crowd,'general')
assert(r.accept(crowd[1000],a,'yes')=='invite me','late-index listener can accept observed offer')
crowd[1000].member=false
r.observe(a,'private fixture must not leak',crowd,true,0)
assert(#r.context(crowd[1000])==0,'population scaling must not bypass membership')
os.time=realTime
print('chat runtime tests: PASS')
