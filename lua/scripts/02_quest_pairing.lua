-- Read-only candidate evidence, NOT authorization to invite or control a bot.
-- No timers, HTTP/model calls or group/character mutations. Future execution
-- must separately prove native ownership and record invite/follow receipts.
AI_MMO.quest_pairing = {}
local P,Chat=AI_MMO.quest_pairing,AI_MMO.chat_runtime
local function eligible(p)
    if Chat.actor_kind(p)~='playerbot' then return false end
    local soul=AI_MMO.cached_playerbot_soul(p)
    return type(soul)=='number' and soul>0
        and p:IsInWorld() and p:IsAlive() and not p:IsInCombat()
        and not p:GetGroup() and not p:GetGroupInvite()
        and not p:InBattleground() and not p:InBattlegroundQueue()
        and not p:IsUsingLfg() and not p:GetMap():IsDungeon()
end
function P.rendezvous_compatible(a,b)
    return a:GetTeam()==b:GetTeam() and a:GetMapId()==b:GetMapId()
        and a:GetInstanceId()==b:GetInstanceId() and a:GetPhaseMask()==b:GetPhaseMask()
end
function P.inspect(a,b,options)
    local remote=options and options.rendezvous==true
    local ok,result=pcall(function()
        -- Match invitation direction to the native bot-party leader opt-in.
        -- A reversed pair would form a group the follow adapter cannot lead.
        local leader=os.getenv('AI_MMO_BOT_PARTY_LEADER_GUID') or ''
        if leader~='' and (not leader:match('^[1-9]%d*$') or leader~=tostring(a:GetGUIDLow())) then return nil end
        -- Do not consume a one-shot activity trial with an unselected partner.
        local activity=os.getenv('AI_MMO_QUEST_ACTIVITY_GUIDS') or ''
        if activity~='' then
            local first,second=activity:match('^([1-9]%d*),([1-9]%d*)$')
            if not first or #first>10 or #second>10 or tonumber(first)>4294967295 or tonumber(second)>4294967295
                or first==second then return nil end
            local x,y=tostring(a:GetGUIDLow()),tostring(b:GetGUIDLow())
            if not ((x==first and y==second) or (x==second and y==first)) then return nil end
        end
        if not eligible(a) or not eligible(b) or a:GetGUIDLow()==b:GetGUIDLow()
            or (remote and (os.getenv('LIVING_WORLD_QUEST_RENDEZVOUS_ENABLED')~='1'
                or os.getenv('AC_AI_PLAYERBOT_SUMMON_WHEN_GROUP')~='0'
                or os.getenv('LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED')~='1' or not P.rendezvous_compatible(a,b)))
            or (not remote and not Chat.near(a,b,60)) or math.abs(a:GetLevel()-b:GetLevel())>3 then return nil end
        local quests={}
        -- WotLK's 25 quest slots are zero-indexed; never call slot 25.
        for slot=0,24 do
            local id=a:GetQuestSlotQuestId(slot)
            if id and id>0 and a:GetQuestStatus(id)==3 and not a:GetQuestRewardStatus(id) then quests[id]=true end
        end
        for slot=0,24 do
            local id=b:GetQuestSlotQuestId(slot)
            if quests[id] and b:GetQuestStatus(id)==3 and not b:GetQuestRewardStatus(id) then
                local F=AI_MMO.quest_focus_catalog
                if os.getenv('LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED')~='1' or (F and F.supported(id)) then
                    if not remote or F.onMap(id,a:GetMapId()) then
                        return {a=Chat.capture(a),b=Chat.capture(b),quest_id=id,expires_at=os.time()+15,rendezvous=remote or nil}
                    end
                end
            end
        end
    end)
    if ok then return result end -- missing APIs or stale handles fail closed
end
function P.revalidate(candidate)
    if not candidate or os.time()>candidate.expires_at then return nil end
    local a,b=Chat.resolve(candidate.a),Chat.resolve(candidate.b)
    if not a or not b then return nil end
    local fresh=P.inspect(a,b,{rendezvous=candidate.rendezvous})
    if fresh and fresh.quest_id==candidate.quest_id then return fresh end
end
