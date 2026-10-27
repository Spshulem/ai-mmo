local nativeCalls,legacyCalls=0,0
AI_MMO={
 soul_authority={enabled=function()return true end},
 is_playerbot_session=function(p)return p.id~=1 end,
 cached_playerbot_soul=function()return 9 end,
 sidecar_post_async=function()end,
 client_text=function(s)return s end,
}
local function actor(id)
 local p={id=id}
 function p:GetGUIDLow()return self.id end
 function p:GetName()return 'Fixture' end
 function p:IsInWorld()return true end
 function p:GetGroup()return nil end
 function p:SendWhisperToPlayer()return true end
 function p:RegisterEvent()end
 function p:Whisper()legacyCalls=legacyCalls+1 end
 function p:IssueSoulGroupCommand(sender,decision,command)
  assert(sender.id==1 and decision=='00000000-0000-4000-8000-000000000001' and command=='invite')
  nativeCalls=nativeCalls+1;return true
 end
 return p
end
dofile('lua/scripts/playerbot_group.lua')
local p=actor(1)
local function plan()
 return AI_MMO.playerbot_group.plan({kind='invite'},{grouped=false,bot_in_other_group=false})
end
local b=actor(2)
assert(AI_MMO.playerbot_group.dispatch(p,b,plan()).status=='failed')
assert(nativeCalls==0 and legacyCalls==0,'unapproved chat used a command path')
local approved=plan();approved.soul_decision_id='00000000-0000-4000-8000-000000000001'
assert(AI_MMO.playerbot_group.dispatch(p,b,approved).status=='dispatched')
assert(nativeCalls==1 and legacyCalls==0)
assert(AI_MMO.playerbot_group.dispatch(p,b,approved).status=='busy')
local missing=actor(3);missing.IssueSoulGroupCommand=nil
assert(AI_MMO.playerbot_group.dispatch(p,missing,approved).status=='failed')
assert(nativeCalls==1 and legacyCalls==0,'missing native API fell back to legacy whisper')
print('PASS soul native group: approval required, no legacy fallback, bounded dispatch and pending guard')
