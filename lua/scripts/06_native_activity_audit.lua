-- Read-only, bounded native samples. Counts are not objective/completion
-- receipts. Never logs identities, chat, inventory or human positions.
local A={limit=AI_MMO.chat_runtime.SCAN_WINDOW,cursor=0}
AI_MMO.native_activity_audit=A
local pvpMaps={[489]=true,[529]=true,[30]=true,[566]=true,[628]=true,
    [559]=true,[562]=true,[572]=true,[617]=true,[618]=true}
function A.sample(players)
    local c={sampled=0,souls=0,bots_uncached=0,humans=0,unknown=0,read_errors=0,
        dead=0,moving=0,combat=0,grouped=0,lfg=0,queued=0,in_pvp=0,
        ws_alliance=0,ws_horde=0,ws_instances=0,bracket_alliance=0,bracket_horde=0,
        truncated=#players>A.limit and 1 or 0}
    local instances={}
    local total=math.min(#players,AI_MMO.chat_runtime.MAX_PLAYERS)
    local sample=math.min(total,A.limit)
    for _=1,sample do
        A.cursor=A.cursor%total+1
        c.sampled=c.sampled+1
        local p=players[A.cursor]
        local kind=AI_MMO.chat_runtime.actor_kind(p)
        if kind=='human' then c.humans=c.humans+1
        elseif kind~='playerbot' then c.unknown=c.unknown+1
        else
            local ok,mapped=pcall(AI_MMO.cached_playerbot_soul,p)
            if not ok then c.read_errors=c.read_errors+1
            elseif type(mapped)~='number' or mapped<=0 then c.bots_uncached=c.bots_uncached+1
            else
                c.souls=c.souls+1
                local read,r=pcall(function()
                    assert(p:IsInWorld())
                    return {alive=p:IsAlive(),moving=p:IsMoving(),combat=p:IsInCombat(),
                        grouped=p:GetGroup()~=nil,lfg=p:IsUsingLfg(),queued=p:InBattlegroundQueue(),
                        map=p:GetMapId(),bg=p:GetBattlegroundId(),bgtype=p:GetBattlegroundTypeId(),
                        team=p:GetTeam(),level=p:GetLevel()}
                end)
                if not read then c.read_errors=c.read_errors+1
                else
                    if not r.alive then c.dead=c.dead+1 end
                    for _,key in ipairs({'moving','combat','grouped','lfg','queued'}) do
                        if r[key] then c[key]=c[key]+1 end
                    end
                    if pvpMaps[r.map] and r.bg>0 then c.in_pvp=c.in_pvp+1 end
                    local faction=r.team==0 and 'alliance' or r.team==1 and 'horde' or nil
                    if faction and r.level>=50 and r.level<=59 then c['bracket_'..faction]=c['bracket_'..faction]+1 end
                    if faction and r.map==489 and r.bgtype==2 and r.bg>0 then
                        c['ws_'..faction]=c['ws_'..faction]+1
                        instances[r.bg]=true
                    end
                end
            end
        end
    end
    for _ in pairs(instances) do c.ws_instances=c.ws_instances+1 end
    return c
end
function A.emit(c)
    local fields={}
    for key,value in pairs(c) do fields[#fields+1]=key..'='..tostring(value) end
    table.sort(fields)
    print('[ai-mmo] native_activity_sample '..table.concat(fields,' '))
end
CreateLuaEvent(function()
    local ok,result=pcall(function()return A.sample(GetPlayersInWorld() or {})end)
    if ok then A.emit(result) else print('[ai-mmo] native_activity_sample sample_failed=1') end
end,60000,0)
