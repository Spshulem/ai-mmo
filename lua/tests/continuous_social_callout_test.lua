local ids={}
for i=1,100 do ids[#ids+1]=tostring(i) end
local env={
    AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED='1',
    AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED='0',
    AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS=table.concat(ids,','),
}
os.getenv=function(k)return env[k] end
local now=1000
os.time=function()return now end
function CreateLuaEvent()end
function RegisterServerEvent()end
function RegisterPlayerEvent()end

local function make_bot(id,opts)
    opts=opts or {}
    local b={id=id,team=opts.team or 0,map=opts.map or 0,inst=opts.inst or 0,bg=opts.bg or false,dist=opts.dist or 18}
    function b:GetGUIDLow()return self.id end
    function b:GetGUID()return self.id end
    function b:GetName()return 'Bot'..self.id end
    function b:IsInWorld()return true end
    function b:IsAlive()return true end
    function b:IsInCombat()return false end
    function b:IsMoving()return false end
    function b:InBattleground()return self.bg end
    function b:GetTeam()return self.team end
    function b:GetMapId()return self.map end
    function b:GetInstanceId()return self.inst end
    function b:GetPhaseMask()return 1 end
    function b:GetZoneId()return 12 end
    function b:GetDistance()return self.dist end
    function b:SelectSoulChatPeer(peer)self.selected=peer;return true end
    function b:GetSelection()return self.selected end
    function b:ReadSoulDirectedChatContext(peer,ch)
        return {snapshot='boot:'..ch..':'..self.id..':'..peer:GetGUIDLow(),observed_at_ms=now*1000}
    end
    function b:SendSoulDirectedChat(_,ch,_,decisionId,snap)
        return true,{decision_id=decisionId,channel=ch,snapshot=snap}
    end
    function b:ReadSoulCoordinationContext(_,cmd)
        return 'boot:'..self.id..':1:99:1:489:7:1:1:55:88:'..cmd,now*1000,true
    end
    return b
end

local a=make_bot(1)
local b=make_bot(2)
local wsgBot=make_bot(3,{map=489,inst=7,bg=true})
local wsgLeader=make_bot(200,{map=489,inst=7,bg=true})
local grp={
    GetMembers=function()return {wsgLeader,wsgBot} end,
    IsLeader=function(_,guid)return guid==200 end,
}
function wsgBot:GetGroup()return grp end
function wsgLeader:GetGroup()return grp end

local followBot=make_bot(4,{dist=20})
local partyLeader=make_bot(5,{dist=20})
local partyGrp={
    GetMembers=function()return {partyLeader,followBot} end,
    IsLeader=function(_,guid)return guid==5 end,
}
function followBot:GetGroup()return partyGrp end
function partyLeader:GetGroup()return partyGrp end

local coordCalls={}
AI_MMO={
    HTTP_INFLIGHT=0,
    is_playerbot_session=function()return true end,
    native_sessions={ready=true,boot_id='00000000-0000-4000-8000-000000000001'},
    chat_runtime={
        attend=function()end,
        near=function(x,_,r)return (x.dist or 18)<=r end,
    },
    soul_pvp={active={[3]={entered=true}}},
    soul_authority={
        enabled=function()return true end,
        handle=function(sender,receiver,_,channel,id,sendCb)
            local ctx=receiver:ReadSoulDirectedChatContext(sender,channel)
            sendCb(receiver,sender,'hello back',ctx,id)
            return true
        end,
    },
    playerbot_coordination={
        propose_to_bot=function(bot,leader,channel,msg)
            coordCalls[#coordCalls+1]={bot=bot:GetGUIDLow(),leader=leader:GetGUIDLow(),channel=channel,msg=msg}
            return true
        end,
    },
}

assert(loadfile('lua/scripts/09_continuous_social_callout.lua'))()
local S=AI_MMO.continuous_social_callout
local players={a,b,wsgBot,wsgLeader,followBot,partyLeader}

-- Stage 1 (motor=0): completely inactive.
assert(S.tick(players,now)==nil)

-- Stage 2 (motor=1): prioritizes WSG attack, then 1 whisper, then 1 say, then follow.
env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED='1'
assert(S.tick(players,now)=='wsg_attack')
assert(#coordCalls==1 and coordCalls[1].bot==3 and coordCalls[1].msg=='attack my target')
assert(S.tick(players,now+1)=='whisper' and S.whispersDelivered==1)
assert(S.tick(players,now+2)=='say' and S.saysDelivered==1 and a.selected==b)
assert(S.tick(players,now+3)=='follow' and #coordCalls==2 and coordCalls[2].bot==4 and coordCalls[2].msg=='follow me')
-- Once 1 whisper & 1 say delivered and WSG/follow on cooldown, tick is a no-op.
assert(S.tick(players,now+4)==nil)
-- After 24h rolling window elapses, bounded daily counters reset for the new 24h window.
assert(S.tick(players,now+86400)=='wsg_attack')
assert(S.whispersDelivered==0 and S.saysDelivered==0 and S.attacksProposed==1)

print('PASS continuous social callout: stage2 gate, WSG attack priority, single whisper/say cap, follow callout')
