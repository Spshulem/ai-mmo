local getenv,time=os.getenv,os.time
local env,now,timer,calls,eligible,callback={},1000,nil,0,false,nil
os.getenv=function(k)return env[k]end;os.time=function()return now end
function CreateLuaEvent(fn,delay,repeats)assert(delay==5000 and repeats==0);timer=fn end
local bot={soul=7,GetCreaturesInRange=function()return {{},{}}end}
function GetPlayersInWorld()return {{soul=8},bot}end
local function load()
    timer=nil;calls=0;callback=nil
    AI_MMO={native_sessions={ready=true,enrolled=function(id)return id==7 end,confirmed=function()return true end},
        chat_runtime={MAX_PLAYERS=3200,SCAN_WINDOW=1200,actor_kind=function()return 'playerbot'end},cached_playerbot_soul=function(p)return p.soul end,
        craft_training={train=function(p,npc,spell,cap,reserve,cb)
            assert(p==bot and spell==2330 and cap==100 and reserve==50);calls=calls+1
            if eligible then callback=cb;return true end;return false
        end}}
    assert(loadfile('lua/scripts/21_training_trial.lua'))()
end
load();assert(not timer)
env={LIVING_WORLD_NATIVE_EVIDENCE_ENABLED='1',LIVING_WORLD_TRAINING_TRIAL_ID='11111111-1111-4111-8111-111111111111',
    LIVING_WORLD_TRAINING_SOUL_ID='7',LIVING_WORLD_TRAINING_SPELL_ID='2330',LIVING_WORLD_TRAINING_MAX_COST='100',
    LIVING_WORLD_TRAINING_RESERVE_GOLD='50',LIVING_WORLD_TRAINING_DEADLINE_UNIX='1100'}
load();timer();assert(calls==2 and AI_MMO.training_trial.enabled)
eligible=true;timer();assert(calls==3 and not AI_MMO.training_trial.enabled)
timer();assert(calls==3);callback('learned_and_paid');assert(AI_MMO.training_trial.outcome=='learned_and_paid')
eligible=false;load();now=1100;timer();assert(calls==0 and AI_MMO.training_trial.outcome=='expired_without_attempt')
load();assert(not timer,'restart cannot extend an absolute expired deadline')
now=1000;load();AI_MMO.craft_training.used=true;timer();assert(calls==0)
load();AI_MMO.native_sessions.enrolled=function()return false end;timer();assert(calls==0 and not AI_MMO.training_trial.enabled)
load();AI_MMO.native_sessions.confirmed=function()return false end;timer();assert(calls==0)
load();AI_MMO.craft_training.train=function()error('native failure')end;timer();assert(not AI_MMO.training_trial.enabled)
for _,value in ipairs({'','-1','4700','1000','nan'}) do
    env.LIVING_WORLD_TRAINING_DEADLINE_UNIX=value;load();assert(not timer)
end
os.getenv,os.time=getenv,time
print('PASS training trial: explicit learner, no grants/travel, one attempt, expired restart, enrollment/session checks and native failure')
