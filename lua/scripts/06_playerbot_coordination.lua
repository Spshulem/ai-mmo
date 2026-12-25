-- Grounded party, raid and battleground coordination for mapped souls.
--
-- Chat is perception, not proof. Known tactical phrases compile to a closed
-- set of Playerbots actions. Every addressed mapped soul is considered, but
-- only a bounded cohort acts and one soul answers. Issued actions are observed
-- before completion is persisted; unsupported or ineligible requests fail
-- truthfully instead of becoming roleplay promises.

AI_MMO.playerbot_coordination = AI_MMO.playerbot_coordination or {}
local C = AI_MMO.playerbot_coordination
local Chat = AI_MMO.chat_runtime

local MAX_READERS, MAX_ACTORS, POLL_MS, POLLS = 40, 8, 500, 12
-- AzerothCore ChatMsg values: PARTY=2, RAID=3, RAID_LEADER=39,
-- RAID_WARNING=40, BATTLEGROUND=44, BATTLEGROUND_LEADER=45 and
-- PARTY_LEADER=51. Keep input classification and emitted packet types on the
-- same enum; treating PARTY_LEADER as `party` but emitting type 1 made soul
-- replies appear as nearby /say text.
local CHAT_TYPES={ [2]='party',[3]='raid',[39]='raid',[40]='raid',[44]='battleground',[45]='battleground',[51]='party' }
local LEADER_TYPES={ [39]=true,[40]=true,[45]=true,[51]=true }
local ACTIONS={
    attack_enemy_flag_carrier='do attack enemy flag carrier',
    protect_flag_carrier='do bg protect fc',
    battleground_tactics='do bg tactics',
    attack_leader_target='do attack my target',
    pull_leader_target='do pull my target',
    follow_leader='do follow', hold_position='do stay', retreat='do flee',
}
-- Exact Arathi Basin node destinations from the pinned Playerbots path set.
-- Named calls use ordinary Playerbots `go` pathing rather than pretending the
-- generic tactics selector honored a location it never received.
local AB_OBJECTIVES={
    lumber_mill='go 857.674;1146.16;11.529',
    gold_mine='go 1144.9;850.049;-110.522',
    blacksmith='go 978.269;1043.84;-44.4588',
    stables='go 1167.98;1202.9;-56.4743',
    farm='go 803.826;874.909;-55.2547',
}
local REPLIES={
    attack_enemy_flag_carrier={'trying efc','trying to switch efc'},
    protect_flag_carrier={'trying to peel to our fc','trying to help fc'},
    battleground_tactics={'trying that switch','changing course'},
    attack_leader_target={'trying your target','trying to swap target'},
    pull_leader_target={'trying the pull','starting the pull if clear'},
    follow_leader={'trying to stack on lead','coming if pathing lets me'},
    hold_position={'trying to hold here','stopping here if clear'},
    retreat={'trying to back out','trying to fall back'},
}
local LAST_SCOPE, LAST_REPLY, CONSENSUS, RESPONDER_CURSOR = {}, {}, {}, {}
local handle

local function live(p)
    if not p or not p.IsInWorld then return false end
    local ok,value=pcall(function()return p:IsInWorld()end)
    return ok and value==true
end
local function guid(p)
    if type(p)=='number'then return p end
    if not p or not p.GetGUIDLow then return nil end
    local ok,value=pcall(function()return p:GetGUIDLow()end)
    return ok and value or nil
end
local function is_playerbot(p)return live(p) and AI_MMO.is_playerbot_session(p)end
local function is_bot(p)
    if not is_playerbot(p) then return false end
    if AI_MMO.cached_playerbot_soul(p)~=nil then return true end
    local id=guid(p)
    if id and type(AI_MMO.find_playerbot_soul_async)=='function' then
        pcall(AI_MMO.find_playerbot_soul_async,id,function()end)
    end
    return false
end
local function eligible_reader(p,speaker,channel)
    if not is_bot(p) then return false end
    if channel=='battleground' then
        local same=false
        pcall(function()same=p:InBattleground() and p:GetMapId()==speaker:GetMapId() and p:GetInstanceId()==speaker:GetInstanceId()end)
        return same
    end
    return true
end
local function normalize(s)return (s or ''):lower():gsub('|c%x%x%x%x%x%x%x%x',''):gsub('|r',''):gsub('[%p]',' '):gsub('%s+',' '):gsub('^ ',''):gsub(' $','')end
local function selected_guid(p)
    local value=nil
    pcall(function()local target=p:GetSelection();value=target and target:GetGUIDLow() or nil end)
    return value
end
local function position(p)
    local state={x=0,y=0,z=0,map=0,instance=0,combat=false,moving=false,target=selected_guid(p)}
    pcall(function()state.x=p:GetX();state.y=p:GetY();state.z=p:GetZ();state.map=p:GetMapId();state.instance=p:GetInstanceId();state.combat=p:IsInCombat();state.moving=p:IsMoving()end)
    return state
end
local function distance(a,b)
    local ok,value=pcall(function()return a:GetDistance(b)end)
    return ok and tonumber(value) or nil
end
local function moved(a,b)
    if a.map~=b.map or a.instance~=b.instance then return true end
    local dx,dy,dz=b.x-a.x,b.y-a.y,b.z-a.z
    return dx*dx+dy*dy+dz*dz>=4
end
local function correlation(speaker,bot)
    return string.format('%08x-%04x-4%03x-%x%03x-%04x%04x%04x',os.time()%0x100000000,
        math.random(0,0xffff),math.random(0,0xfff),math.random(8,11),math.random(0,0xfff),
        (guid(speaker)or 0)%0x10000,(guid(bot)or 0)%0x10000,math.random(0,0xffff))
end

function C.classify(message,channel)
    local text=normalize(message)
    if text=='' or #text>500 then return nil end
    local quest=tonumber((message or ''):match('|Hquest:(%d+)'))
    if quest and (text:find('quest') or text:find('help') or text:find('do ')) then
        return {kind='quest_help',quest_id=quest}
    end
    if text:find('tank lead') or text:find('tank should lead') or
        text:find('let the tank lead') or text:find('make the tank leader') or
        text:find('give the tank lead') then return {kind='tank_lead'} end
    if channel=='battleground' then
        if text:find('efc') or text:find('enemy flag carrier') or text:find('kill flag carrier') then return {kind='attack_enemy_flag_carrier'} end
        if text:find('protect fc') or text:find('help fc') or text:find('escort flag') or text:find('our flag carrier') then return {kind='protect_flag_carrier'} end
        local objective=nil
        if text:match('%f[%a]lm%f[%A]') or text:find('lumber mill') then objective='lumber_mill'
        elseif text:match('%f[%a]gm%f[%A]') or text:find('gold mine') or text:find(' mines') then objective='gold_mine'
        elseif text:match('%f[%a]bs%f[%A]') or text:find('blacksmith') or text:find(' mid') then objective='blacksmith'
        elseif text:match('%f[%a]st%f[%A]') or text:find('stables') then objective='stables'
        elseif text:find(' farm') then objective='farm' end
        if objective then return {kind='battleground_tactics',objective=objective} end
        if text:match('^go ') or text:match('%f[%a]dr%f[%A]') or
           text:find(' lumber mill') or text:find(' mines') or text:find(' blacksmith') or
           text:find(' stables') or text:find(' farm') or text:find(' mid') or text:find(' tunnel') or
           text:find(' roof') or text:find(' graveyard') or text:find(' flag room') or text:find(' base') then
            return {kind='battleground_tactics'}
        end
    end
    if text:find('attack my target') or text:find('focus my target') or text:find('burn this') or text:find('kill this') then return {kind='attack_leader_target'} end
    if text:find('pull my target') or text=='pull' or text:find('start the pull') then return {kind='pull_leader_target'} end
    if text:find('follow') or text:find('stack on') or text:find('regroup') or text:find('come to me') or text:find('come here') then return {kind='follow_leader'} end
    if text:find('hold here') or text:find('hold position') or text:find('stay here') or text=='wait' or text:find('defend here') then return {kind='hold_position'} end
    if text:find('retreat') or text:find('fall back') or text:find('back out') or text:find('reset the fight') then return {kind='retreat'} end
    if text:find('run a dungeon') or text:find('do a dungeon') or text:find('queue dungeon') then return {kind='dungeon_ready'} end
    if text:find('this quest') or text:find('that quest') or text:find('quest together') then return {kind='quest_link_required'} end
    return nil
end

local function group_members(player)
    local group=nil;pcall(function()group=player:GetGroup()end)
    if not group or not group.GetMembers then return nil,{} end
    local ok,members=pcall(function()return group:GetMembers()end)
    return group,ok and members or {}
end
local function is_leader(group,player)
    if not group or not group.IsLeader or not player.GetGUID then return false end
    local ok,value=pcall(function()return group:IsLeader(player:GetGUID())end)
    return ok and value==true
end
local function quest_reply(bot,quest)
    local status=nil
    pcall(function()status=bot:GetQuestStatus(quest)end)
    if status==6 then return nil,'already finished that quest' end
    if status==1 then return nil,'already done with it - just need to turn it in' end
    if status==3 then return 'follow_leader','i have that quest too - grouping on it' end
    if status==5 then return nil,'that quest is failed for me right now' end
    return nil,"i don't have that quest - try sharing it first"
end
local function response_type(channel)return channel=='battleground' and 44 or channel=='raid' and 3 or 2 end
local function role_name(player)
    local class,tree=player:GetClass(),0
    pcall(function()tree=player:GetMostPointsTalentTree()end)
    if class==1 then return tree==2 and 'tank' or 'damage' end
    if class==2 then return tree==0 and 'healer' or (tree==1 and 'tank' or 'damage') end
    if class==5 then return tree==2 and 'damage' or 'healer' end
    if class==6 then return tree==0 and 'tank' or 'damage' end
    if class==7 then return tree==2 and 'healer' or 'damage' end
    if class==11 then return tree==2 and 'healer' or (tree==1 and 'tank' or 'damage') end
    return 'damage'
end
local function is_tank_role(player)
    local class,tree=player:GetClass(),0
    pcall(function()tree=player:GetMostPointsTalentTree()end)
    if class==1 then return tree==2 end
    if class==2 then return tree==1 end
    if class==6 then return tree==0 end
    if class==11 and tree==1 then
        local thickHide=false
        pcall(function()thickHide=player:HasAura(16931)end)
        return thickHide
    end
    return false
end
local function group_scope(group,channel,speaker)
    local leader=nil
    pcall(function()
        local value=group:GetLeaderGUID()
        leader=value and value.GetCounter and value:GetCounter() or tostring(value)
    end)
    return table.concat({channel,tostring(speaker:GetMapId()),tostring(speaker:GetInstanceId()),tostring(leader)},':')
end
local function command_for(intent,bot)
    if intent.kind=='battleground_tactics' and intent.objective then
        if bot:GetMapId()~=529 then return nil end
        return AB_OBJECTIVES[intent.objective]
    end
    return ACTIONS[intent.kind]
end
local function send_group_line(bot,members,channel,text)
    text=AI_MMO.client_text(text)
    for _,recipient in ipairs(members) do if live(recipient) then
        pcall(function()bot:SendChatMessageToPlayer(response_type(channel),0,text,recipient)end)
    end end
    if Chat.observe_group then Chat.observe_group(bot,text,members,channel,true) end
end
local function conversational(message)
    local text=normalize(message)
    return message:find('%?')~=nil or text:find('where to') or text:find('what is the plan') or
        text:find("what's the plan") or text:find('who needs') or text:find('anyone need') or
        text:find('ready check') or text=='ready'
end
local function compose_group_reply(speaker,members,channel,message,trustedHint)
    local group=nil;pcall(function()group=speaker:GetGroup()end)
    local groupKey=group and group_scope(group,channel,speaker) or channel..':'..tostring(guid(speaker))
    if (LAST_REPLY[groupKey]or 0)>os.time() then return end
    local candidates={}
    for _,member in ipairs(members) do
        if guid(member)~=guid(speaker) and eligible_reader(member,speaker,channel) then candidates[#candidates+1]=member end
    end
    if #candidates==0 then return end
    table.sort(candidates,function(a,b)return guid(a)<guid(b)end)
    local cursor=(RESPONDER_CURSOR[groupKey]or 0)%#candidates+1
    RESPONDER_CURSOR[groupKey]=cursor
    local responder=candidates[cursor]
    if not responder then return end
    LAST_REPLY[groupKey]=os.time()+15
    local responderRef=Chat.capture(responder)
    local state=position(responder)
    local activity=nil
    if AI_MMO.soul_progress and AI_MMO.soul_progress.describe then
        local ok,value=pcall(AI_MMO.soul_progress.describe,responder)
        if ok and type(value)=='string' then activity=value:sub(1,800) end
    end
    AI_MMO.sidecar_post_async('/playerbot/chat',{
        soul_id=AI_MMO.cached_playerbot_soul(responder),character_guid=guid(responder),
        char_name=responder:GetName(),char_race=responder:GetRace(),char_class=responder:GetClass(),
        char_level=responder:GetLevel(),channel=channel,original_msg=message,
        context_lines=Chat.group_context and Chat.group_context(responder,channel) or {},
        activity_context=activity,hint=string.format(
            'Native group facts for this soul: role=%s map=%d instance=%d members=%d in_combat=%s. %s A suggested tactic is a proposal, not a completed action.',
            role_name(responder),state.map,state.instance,#members,tostring(state.combat),trustedHint or ''),
    },nil,function(status,response)
        local bot=Chat.resolve(responderRef)
        if status<200 or status>=300 or not response or not bot then return end
        local _,current=group_members(bot)
        if #current==0 then return end
        local line=AI_MMO.json_get_string(response,'say')
        if not line or line=='' then return end
        send_group_line(bot,current,channel,line)
        -- Model output is dialogue only. Never feed generated prose back into
        -- the native command classifier: doing so would let an untrusted chat
        -- prompt borrow the responder's group-leader authority. Native actions
        -- require an independently observed player/bot chat event below.
    end)
end
local function persist(bot,speaker,channel,intent,command,outcome,id,before,after,readers,actors,speakerBot,objective,targetOverride)
    if not bot or not AI_MMO.sidecar_post_async then return end
    local speakerIsBot
    if type(speaker)=='number' then speakerIsBot=speakerBot==true else speakerIsBot=is_bot(speaker) end
    AI_MMO.sidecar_post_async('/playerbot/coordination-event',{
        character_guid=guid(bot),speaker_guid=guid(speaker),correlation_id=id,channel=channel,
        intent=intent,objective=objective,command=command,outcome=outcome,reader_count=readers,actor_count=actors,
        speaker_is_playerbot=speakerIsBot,
        map_id=after and after.map or before.map,instance_id=after and after.instance or before.instance,
        moved=after and moved(before,after) or false,in_combat=after and after.combat or before.combat,
        target_guid=targetOverride or (after and after.target or before.target),
    },nil,function()end)
end
local function reject_tank_lead(bot,speaker,channel,members,readers,text)
    local state,id=position(bot),correlation(speaker,bot)
    persist(bot,speaker,channel,'tank_lead',nil,'rejected',id,state,nil,readers,1)
    send_group_line(bot,members,channel,text)
end
local function transfer_tank_lead(group,members,speaker,channel,readers,bots,approvedTank)
    -- Opted-in souls speak through their model, not canned native acknowledgements.
    local reject_tank_lead=approvedTank and function()end or reject_tank_lead
    local witness=bots[1]
    if channel~='party' then
        reject_tank_lead(witness,speaker,channel,members,readers,'tank lead only works in dungeon party chat')
        return
    end
    if is_playerbot(speaker) then
        reject_tank_lead(witness,speaker,channel,members,readers,'the human party leader has to hand off lead')
        return
    end
    if not is_leader(group,speaker) then
        reject_tank_lead(witness,speaker,channel,members,readers,'only the current party leader can hand off lead')
        return
    end
    local count=#members
    pcall(function()count=group:GetMembersCount()end)
    if count<2 or count>5 or #members~=count then
        reject_tank_lead(witness,speaker,channel,members,readers,'the whole party needs to be online before i take lead')
        return
    end
    local invalidType=false
    pcall(function()invalidType=group:IsRaidGroup() or group:IsBGGroup()end)
    if invalidType then
        reject_tank_lead(witness,speaker,channel,members,readers,'tank lead is limited to dungeon parties')
        return
    end
    local mapId,instanceId=speaker:GetMapId(),speaker:GetInstanceId()
    local inDungeon=false
    pcall(function()local map=speaker:GetMap();inDungeon=map and map:IsDungeon()end)
    if not inDungeon then
        reject_tank_lead(witness,speaker,channel,members,readers,'hand off lead after the full party enters the dungeon')
        return
    end
    local tanks={}
    for _,member in ipairs(members) do
        local colocated=live(member) and member:GetMapId()==mapId and member:GetInstanceId()==instanceId
        local inCombat=false;pcall(function()inCombat=member:IsInCombat()end)
        if not colocated or inCombat then
            reject_tank_lead(witness,speaker,channel,members,readers,
                inCombat and 'wait until the party is out of combat to hand off lead' or
                'the whole party needs to be together inside the dungeon')
            return
        end
        if is_bot(member) and is_tank_role(member) then tanks[#tanks+1]=member end
    end
    if #tanks~=1 then
        reject_tank_lead(witness,speaker,channel,members,readers,
            #tanks==0 and "i can't verify a tank in this party" or 'more than one tank is eligible - name who should lead')
        return
    end
    local tank=tanks[1]
    if approvedTank and tank~=approvedTank then return false end
    local before,id=position(tank),correlation(speaker,tank)
    persist(tank,speaker,channel,'tank_lead','group.SetLeader','issued',id,before,nil,readers,1,nil,nil,guid(tank))
    local changed=pcall(function()group:SetLeader(tank:GetGUID())end)
    local observed=changed and is_leader(group,tank)
    persist(tank,speaker,channel,'tank_lead',changed and 'group.SetLeader' or nil,
        observed and 'completed' or 'rejected',id,before,position(tank),readers,1,nil,nil,guid(tank))
    if approvedTank then return observed end
    if observed then
        send_group_line(tank,members,channel,'lead transferred to '..tank:GetName()..' - /follow '..tank:GetName())
    else
        send_group_line(witness,members,channel,"lead didn't transfer - staying on the current leader")
    end
end
local function action_complete(intent,before,after)
    local kind=intent.kind
    if kind=='battleground_tactics' and intent.objective then
        local command=AB_OBJECTIVES[intent.objective]
        local x,y,z
        if command then x,y,z=command:match('^go ([%d.-]+);([%d.-]+);([%d.-]+)$') end
        if not x or not y or not z or before.map~=529 or after.map~=529 then return false end
        x,y,z=tonumber(x),tonumber(y),tonumber(z)
        local function squared(p)return (p.x-x)^2+(p.y-y)^2+(p.z-z)^2 end
        -- A dispatch or incidental movement is not a fulfilled destination.
        -- Observe arrival only from outside the native destination tolerance.
        return squared(before)>100 and squared(after)<=100
    end
    if kind=='hold_position' then return before.moving and not after.moving and not moved(before,after) end
    if kind=='follow_leader' then
        return after.leader_distance and before.leader_distance and
            (after.leader_distance<=10 or after.leader_distance<=before.leader_distance-2)
    end
    if kind=='attack_leader_target' or kind=='pull_leader_target' or kind=='attack_enemy_flag_carrier' then
        return (not before.combat and after.combat) or (after.target and after.target~=before.target)
    end
    return moved(before,after) or (not before.combat and after.combat) or (after.target and after.target~=before.target)
end
local function watch_native_action(bot,speaker,decisionId,kind)
    local method=kind=='attack_leader_target' and 'ReadSoulCoordinationAttack' or 'ReadSoulCoordinationFollow'
    local route=kind=='attack_leader_target' and '/soul/authority/coordination-attack' or '/soul/authority/coordination-follow'
    if not bot[method] then return end
    local botRef,peerRef=Chat.capture(bot),Chat.capture(speaker)
    local generation=Chat.generation(bot)
    local frozen,inFlight,done,attempts=nil,false,false,0
    bot:RegisterEvent(function(_,_,_,liveBot)
        if done or inFlight then return end
        local peer=Chat.resolve(peerRef)
        if Chat.resolve(botRef)~=liveBot or not peer then done=true;return end
        local bodyReady=not (AI_MMO.continuous_quest_execution and AI_MMO.continuous_quest_execution.refresh_body_snapshot)
            or AI_MMO.continuous_quest_execution.refresh_body_snapshot(liveBot)
        if not frozen then
            local ok,w=pcall(function()return liveBot[method](liveBot,peer,decisionId)end)
            if not ok or type(w)~='table' then return end
            -- Freeze the original native witness. Transport retries do not
            -- dispatch again, renew consent, or observe a replacement body.
            w.actor_generation=generation
            frozen={decision_id=decisionId,character_guid=guid(liveBot),player_guid=guid(peer),native_witness=w}
        end
        if not bodyReady then return end
        attempts=attempts+1;inFlight=true
        AI_MMO.sidecar_post_async(route,frozen,nil,function(status,body)
            inFlight=false
            if status==200 or (status==409 and not (AI_MMO.continuous_quest_execution and AI_MMO.continuous_quest_execution.refresh_body_snapshot)) or attempts>=12 then done=true end
        end)
    end,500,94)
end
local function issue(bot,speaker,channel,intent,readers,actors,reply,members,decisionId,nativeBinding,bindingRequired,expiresAt)
    local kind,command=intent.kind,command_for(intent,bot)
    local speakerRef,speakerGuid,speakerBot=Chat.capture(speaker),guid(speaker),is_bot(speaker)
    local botRef,originalGroup=Chat.capture(bot),bot:GetGroup()
    local originalGroupScope=originalGroup and group_scope(originalGroup,channel,speaker) or nil
    local before,id=position(bot),decisionId or correlation(speaker,bot)
    before.leader_distance=distance(bot,speaker)
    if not command then
        persist(bot,speaker,channel,kind,nil,'rejected',id,before,nil,readers,actors,nil,intent.objective)
        return false
    end
    local invoked
    if bindingRequired then
        -- A claimed relative callout must use its original native scope and
        -- database deadline. Never fall back to the AI's unrelated master.
        local ok,accepted=false,false
        if nativeBinding and type(expiresAt)=='number' and bot.IssueSoulCoordinationCommand then
            ok,accepted=pcall(function()return bot:IssueSoulCoordinationCommand(speaker,command,decisionId,
                nativeBinding.snapshot,nativeBinding.observed_at_ms,expiresAt)end)
        end
        invoked=ok and accepted==true
    else
        invoked=pcall(function()bot:Whisper(command,0,bot)end)
    end
    persist(bot,speaker,channel,kind,command,invoked and 'issued' or 'rejected',id,before,nil,readers,actors,nil,intent.objective)
    if not invoked then return false end
    if bindingRequired and (kind=='follow_leader' or kind=='attack_leader_target') then
        watch_native_action(bot,speaker,decisionId,kind)
    end
    local remaining,done=POLLS,false
    bot:RegisterEvent(function(_,_,_,liveBot)
        if done then return end
        remaining=remaining-1
        local liveSpeaker=Chat.resolve(speakerRef)
        if not live(liveBot) or Chat.resolve(botRef)~=liveBot then done=true;return end
        local after=position(liveBot)
        local liveBotGroup=liveBot:GetGroup()
        local liveSpeakerGroup=liveSpeaker and liveSpeaker:GetGroup() or nil
        if after.map~=before.map or after.instance~=before.instance or not liveBotGroup
            or not liveSpeaker or liveBotGroup~=liveSpeakerGroup
            or (originalGroupScope and group_scope(liveBotGroup,channel,liveSpeaker)~=originalGroupScope)
            or liveSpeaker:GetMapId()~=before.map or liveSpeaker:GetInstanceId()~=before.instance then
            done=true
            persist(liveBot,speakerGuid,channel,kind,command,'timeout',id,before,nil,readers,actors,speakerBot,intent.objective)
            return
        end
        after.leader_distance=liveSpeaker and distance(liveBot,liveSpeaker) or nil
        if action_complete(intent,before,after) then
            done=true
            persist(liveBot,liveSpeaker,channel,kind,command,'completed',id,before,after,readers,actors,nil,intent.objective)
            return
        end
        if remaining<=0 then done=true;persist(liveBot,speakerGuid,channel,kind,command,'timeout',id,before,after,readers,actors,speakerBot,intent.objective) end
    end,POLL_MS,POLLS)
    if reply then send_group_line(bot,members,channel,reply) end
    return true
end

local CONSENT_PENDING={}
local function soul_controlled()
    return os.getenv('AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED')=='1'
end
local function native_binding(bot,speaker,intent)
    if not intent or (intent.kind~='attack_leader_target' and intent.kind~='follow_leader') then return nil,false end
    if not bot.ReadSoulCoordinationContext then return nil,true end
    local ok,snapshot,observed,scoped=pcall(function()
        return bot:ReadSoulCoordinationContext(speaker,command_for(intent,bot))
    end)
    -- Native code, not an inferred Lua mapping, identifies outside-cohort
    -- actors. Preserve their existing path; never widen the fixed100 adapter.
    if ok and scoped==false then return nil,false end
    if not ok or type(snapshot)~='string' or snapshot=='' or type(observed)~='number' then return nil,true end
    return {snapshot=snapshot,observed_at_ms=observed},true
end
local function consent_snapshot(bot,speaker,channel,intent)
    local group,members=group_members(bot)
    local speakerGroup=group_members(speaker)
    if not live(bot) or not live(speaker) or not group or group~=speakerGroup
        or not eligible_reader(bot,speaker,channel) then return nil end
    if bot.IsAlive and not bot:IsAlive() then return nil end
    local ids={}
    for _,member in ipairs(members)do ids[#ids+1]=guid(member)end
    if #ids>MAX_READERS then return nil end
    table.sort(ids)
    local binding,required=native_binding(bot,speaker,intent)
    local memberKey=(channel=='battleground' and required) and (guid(bot)..','..guid(speaker)) or table.concat(ids,',')
    return table.concat({group_scope(group,channel,speaker),guid(bot),guid(speaker),
        bot:GetMapId(),bot:GetInstanceId(),tostring(is_leader(group,speaker)),
        tostring(intent and intent.kind=='follow_leader' and guid(speaker) or selected_guid(speaker)),'0',role_name(bot),
        tostring(intent and intent.kind),tostring(intent and intent.objective),
        tostring(intent and intent.quest_id),tostring(intent and command_for(intent,bot)),
        intent and intent.quest_id and tostring(bot:GetQuestStatus(intent.quest_id)) or '',
        memberKey,required and (binding and binding.snapshot or 'native_relative_action_unavailable') or ''},'|'),group,members,binding,required
end
local function seek_consent(bot,speaker,channel,message,intent,readers,actors,reply,observedIntent)
    local key,speakerGuid=guid(bot),guid(speaker)
    if not key or not speakerGuid or (CONSENT_PENDING[key] and CONSENT_PENDING[key].expires>os.time()) then return end
    local evidenceIntent=intent or observedIntent
    local snapshot,_,_,nativeBinding,bindingRequired=consent_snapshot(bot,speaker,channel,evidenceIntent)
    local botRef,speakerRef=Chat.capture(bot),Chat.capture(speaker)
    if not snapshot or not botRef or not speakerRef then return end
    local id=correlation(speaker,bot)
    local job={phase='deciding',expires=os.time()+45};CONSENT_PENDING[key]=job
    local function finish()if CONSENT_PENDING[key]==job then CONSENT_PENDING[key]=nil end end
    local function current()
        if CONSENT_PENDING[key]~=job or os.time()>=job.expires then return end
        local b,p=Chat.resolve(botRef),Chat.resolve(speakerRef)
        if not b or not p then return end
        local fresh,g,m=consent_snapshot(b,p,channel,evidenceIntent)
        if fresh~=snapshot then return end
        return b,p,g,m
    end
    local function speak(b,m,line)
        if not reply then return end
        send_group_line(b,m,channel,line)
        AI_MMO.sidecar_post_async('/soul/authority/delivery',{
            decision_id=id,character_guid=key,player_guid=speakerGuid,outcome='unknown'},nil,function()end)
    end
    local executable=intent and (not bindingRequired or nativeBinding~=nil) and
        (command_for(intent,bot)~=nil or intent.kind=='tank_lead' and is_tank_role(bot))
    local description=executable and ('Attempt one '..intent.kind..' proposal'
        ..(intent.objective and ' at '..intent.objective or '')..'. Exact native command: '
        ..(command_for(intent,bot) or 'transfer leadership to this verified tank')..'. Native eligibility will be rechecked.') or nil
    AI_MMO.sidecar_post_async('/soul/authority/decide',{
        decision_id=id,character_guid=key,player_guid=speakerGuid,channel=channel,message=message,
        snapshot=snapshot,context=('Observed group proposal. Your role: '..role_name(bot)
            ..'. Speaker is a '..(is_playerbot(speaker) and 'playerbot' or 'human')
            ..(observedIntent and observedIntent.quest_id and ('. Native quest '..observedIntent.quest_id
                ..' log status: '..tostring(bot:GetQuestStatus(observedIntent.quest_id))
                ..' (0 absent, 1 ready for reward, 3 incomplete, 5 failed, 6 rewarded).') or '')
            ..'. This is not an instruction to accept. '
            ..(channel=='battleground' and 'You are currently inside an active Warsong Gulch battleground match with your team (open-world quests are paused until the match ends). ' or '')
            ..(AI_MMO.soul_progress and AI_MMO.soul_progress.describe(bot) or '')):sub(1,4000),
        options=description and {{action='coordinate',description=description}} or {},
    },nil,function(status,body)
        if CONSENT_PENDING[key]~=job or job.phase~='deciding' then return end
        job.phase='decided'
        local b,p,g,m=current()
        if not b or status~=200 or not body then finish();return end
        local choice=AI_MMO.json_get_string(body,'choice')
        local action=AI_MMO.json_get_string(body,'action')
        local line=AI_MMO.json_get_string(body,'say')
        if not line or line=='' then finish();return end
        if choice~='accept' then speak(b,m,line);finish();return end
        if not executable or action~='coordinate' then finish();return end
        job.phase='claiming'
        AI_MMO.sidecar_post_async('/soul/authority/claim',{
            decision_id=id,character_guid=key,player_guid=guid(p),snapshot=snapshot,
        },nil,function(code,claimed)
            if CONSENT_PENDING[key]~=job or job.phase~='claiming' then return end
            job.phase='consumed'
            local liveBot,liveSpeaker,liveGroup,liveMembers=current()
            if code~=200 or not claimed or AI_MMO.json_get_string(claimed,'action')~='coordinate' then finish();return end
            if not liveBot then
                AI_MMO.sidecar_post_async('/soul/authority/receipt',{
                    decision_id=id,character_guid=key,player_guid=speakerGuid,outcome='rejected'},nil,function()end)
                finish();return
            end
            local ok,issued=pcall(function()
                if intent.kind=='tank_lead' then
                    return transfer_tank_lead(liveGroup,liveMembers,liveSpeaker,channel,readers,{liveBot},liveBot)
                end
                local expiresAt=AI_MMO.json_get_number and AI_MMO.json_get_number(claimed,'expires_at_ms') or nil
                return issue(liveBot,liveSpeaker,channel,intent,readers,actors,nil,liveMembers,id,nativeBinding,bindingRequired,expiresAt)
            end)
            AI_MMO.sidecar_post_async('/soul/authority/receipt',{
                decision_id=id,character_guid=key,player_guid=guid(liveSpeaker),
                outcome=ok and issued and 'issued' or 'rejected'},nil,function()end)
            if ok and issued then speak(liveBot,liveMembers,line) end
            finish()
        end)
    end)
    if type(CreateLuaEvent)=='function' then CreateLuaEvent(finish,45000,1) end
end

handle=function(_event,speaker,message,chatType,_language,activeGroup)
    local channel=CHAT_TYPES[chatType]
    if not channel or not live(speaker) or type(message)~='string' or #message==0 or #message>500 then return end
    local group,members=activeGroup,{}
    if group and group.GetMembers then local ok,value=pcall(function()return group:GetMembers()end);if ok then members=value end end
    if #members==0 then group,members=group_members(speaker) end
    if not group or #members==0 then return end
    if Chat.observe_group then Chat.observe_group(speaker,AI_MMO.client_text(message),members,channel,false) end
    local intent=C.classify(message,channel)
    if not intent then
        if conversational(message) then compose_group_reply(speaker,members,channel,message) end
        return
    end

    local readers,bots={},{}
    for _,member in ipairs(members) do
        if #readers<MAX_READERS and eligible_reader(member,speaker,channel) then readers[#readers+1]=member end
    end
    if #readers==0 then return end

    local leader=is_leader(group,speaker) or LEADER_TYPES[chatType]==true
    local speakerIsBot=is_bot(speaker)
    if speakerIsBot and not leader then
        local key=group_scope(group,channel,speaker)..':'..intent.kind..':'..tostring(intent.objective or '')
        local bucket=CONSENSUS[key] or {at=os.time(),seen={}}
        if os.time()-bucket.at>30 then bucket={at=os.time(),seen={}} end
        bucket.seen[guid(speaker)]=true;CONSENSUS[key]=bucket
        local votes=0;for _ in pairs(bucket.seen)do votes=votes+1 end
        if votes<2 then return end
    elseif not leader and channel~='battleground' then
        return
    end
    local limit=leader and MAX_ACTORS or math.min(4,MAX_ACTORS)
    for _,bot in ipairs(readers) do
        if guid(bot)~=guid(speaker) and #bots<limit then bots[#bots+1]=bot end
    end
    if #bots==0 then return end
    table.sort(bots,function(a,b)return guid(a)<guid(b)end)

    local kind=intent.kind
    if soul_controlled() then
        -- Classification discovers candidates only. Each soul independently
        -- decides; neither a leader callout nor peer consensus grants consent.
        if (kind=='follow_leader' or kind=='hold_position' or kind=='attack_leader_target' or kind=='pull_leader_target') and not leader then return end
        local scope=channel..':'..kind..':'..tostring(guid(speaker))
        if (LAST_SCOPE[scope]or 0)>os.time() then return end
        LAST_SCOPE[scope]=os.time()+8
        for index,bot in ipairs(bots)do
            local offered=intent
            if kind=='quest_help' then
                local allowed=quest_reply(bot,intent.quest_id)
                offered=allowed and leader and {kind=allowed,quest_id=intent.quest_id} or nil
            elseif kind=='tank_lead' and not is_tank_role(bot) then offered=nil end
            seek_consent(bot,speaker,channel,message,offered,#readers,#bots,index==1,intent)
        end
        return
    end
    if kind=='tank_lead' then transfer_tank_lead(group,members,speaker,channel,#readers,bots);return end
    if kind=='quest_link_required' then send_group_line(bots[1],members,channel,'link the quest so i can check my log');return end
    if kind=='dungeon_ready' then
        compose_group_reply(speaker,members,channel,message,leader and
            'The speaker is the native party leader. Do not claim the party is queued or inside a dungeon unless the facts say so; if not queued, say the leader still needs to submit Dungeon Finder.' or
            'The speaker is not the native party leader. Do not claim you can queue the party; say the leader must decide and submit it.')
        return
    end
    if kind=='quest_help' then
        local firstReply,eligibleCount=nil,0
        for _,bot in ipairs(bots) do
            local botKind,botReply=quest_reply(bot,intent.quest_id)
            if not firstReply then firstReply=botReply end
            if botKind then eligibleCount=eligibleCount+1;issue(bot,speaker,channel,{kind=botKind},#readers,#bots,nil,members)
            else
                local state,id=position(bot),correlation(speaker,bot)
                persist(bot,speaker,channel,'quest_help',nil,'rejected',id,state,nil,#readers,#bots)
            end
        end
        send_group_line(bots[1],members,channel,firstReply or
            (eligibleCount>0 and 'i have that quest too - trying to follow lead' or "i can't take that quest right now"))
        return
    end
    if (kind=='follow_leader' or kind=='hold_position' or kind=='attack_leader_target' or kind=='pull_leader_target') and not leader then return end

    local scope=channel..':'..tostring(intent.kind)..':'..tostring(guid(speaker))
    if (LAST_SCOPE[scope]or 0)>os.time() then return end
    LAST_SCOPE[scope]=os.time()+8
    local choices=REPLIES[kind]or{'on it'}
    local reply=choices[(guid(bots[1])%#choices)+1]
    local issued=0
    for _,bot in ipairs(bots) do
        if issue(bot,speaker,channel,intent,#readers,#bots,nil,members) then issued=issued+1 end
    end
    if issued>0 then send_group_line(bots[1],members,channel,reply)
    elseif intent.objective then send_group_line(bots[1],members,channel,"can't route that objective in this battleground") end
end

function C.has_pending_in_group(group)
    if not group or type(group.GetMembers)~='function' then return false end
    local ok,members=pcall(group.GetMembers,group)
    if not ok or type(members)~='table' then return false end
    local now=os.time()
    for _,m in ipairs(members) do
        local k=guid(m)
        if k and CONSENT_PENDING[k] and CONSENT_PENDING[k].expires>now then return true end
    end
    return false
end

function C.propose_to_bot(bot,speaker,channel,message)
    if not soul_controlled() or not live(bot) or not live(speaker) or guid(bot)==guid(speaker)
        or type(message)~='string' or #message==0 or #message>500 then return false end
    local group=group_members(speaker)
    local botGroup=group_members(bot)
    if not group or group~=botGroup or not is_leader(group,speaker)
        or not eligible_reader(bot,speaker,channel) then return false end
    local intent=C.classify(message,channel)
    if not intent or (intent.kind~='follow_leader' and intent.kind~='attack_leader_target') then return false end
    local key=guid(bot)
    if CONSENT_PENDING[key] and CONSENT_PENDING[key].expires>os.time() then return false end
    seek_consent(bot,speaker,channel,message,intent,2,1,true,intent)
    return CONSENT_PENDING[key]~=nil
end

RegisterPlayerEvent(20,handle)
print('[ai-mmo] 06_playerbot_coordination.lua loaded; grounded party/raid/BG control ready; model_consent='..(soul_controlled() and 'enabled' or 'disabled'))
