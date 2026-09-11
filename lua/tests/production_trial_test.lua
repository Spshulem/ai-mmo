local getenv,time,execute=os.getenv,os.time,os.execute
local trial='11111111-1111-4111-8111-111111111111'
local env,now,players,stock,marked,claims,casts,requests,timers,publishCallback,generation,craftAccepted
os.getenv=function(k)return env[k]end
os.time=function()return now end
os.execute=function(command)
    assert(command=='mkdir -m 700 /azerothcore/env/dist/logs/ai-mmo-production-'..trial..'.once 2>/dev/null')
    claims=claims+1;if marked then return nil end;marked=true;return true
end
function CreateLuaEvent(fn)timers[#timers+1]=fn end
function GetPlayersInWorld()return players end
local crafter={soul=7,ReadCraftRecipe=function()return {reagents={{item_id=3371,count=1}},output={item_id=2455,count=1}}end,
    GetItemCount=function()return stock end}
local moving=false
crafter.IsAlive=function()return true end;crafter.IsInCombat=function()return false end
crafter.IsMoving=function()return moving end;crafter.IsCasting=function()return false end
crafter.HasUnitState=function(_,state)assert(state==0x100);return false end;crafter.GetGroup=function()return nil end
local buyerStock,buyerRecipe
local buyer={soul=8,ReadCraftRecipe=function()return buyerRecipe end,GetItemCount=function()return buyerStock end}
local function reset()
    env={LIVING_WORLD_NATIVE_EVIDENCE_ENABLED='1',LIVING_WORLD_PRODUCTION_TRIAL_ID=trial,
        LIVING_WORLD_PRODUCTION_SOUL_ID='7',LIVING_WORLD_PRODUCTION_BUYER_SOUL_ID='8',
        LIVING_WORLD_PRODUCTION_SPELL_ID='2331',LIVING_WORLD_PRODUCTION_BUYER_SPELL_ID='999',LIVING_WORLD_PRODUCTION_DESIRED_COUNT='1',
        LIVING_WORLD_PRODUCTION_REAGENT_RESERVE='2',LIVING_WORLD_PRODUCTION_DEADLINE_UNIX='100'}
    now,players,stock,marked,claims,casts,requests,timers,generation,craftAccepted=20,{crafter,buyer},3,false,0,0,0,{},1,true
    publishCallback=nil
    moving=false
    buyerStock=0;buyerRecipe={spell_id=999,reagents={{item_id=2455,count=1}}}
    AI_MMO={native_sessions={ready=true,boot_id=trial,enrolled=function()return true end,confirmed=function()return true end,generation=function()return generation end},
        chat_runtime={actor_kind=function()return 'playerbot'end,capture=function(p)return p end,resolve=function(p)return p end},
        cached_playerbot_soul=function(p)return p.soul end,
        item_demand={publish=function(p,item,desired,callback)
            assert(p==buyer and item==2455 and desired==1);requests=requests+1;publishCallback=callback;return true
        end},
        craft_production={craft=function(p,spell,demand,version,reserves,callback)
            assert(p==crafter and spell==2331 and demand==trial and version==1 and reserves[3371]==2)
            casts=casts+1;if craftAccepted then callback('crafted_and_reconciled')end;return craftAccepted
        end}}
    assert(loadfile('lua/scripts/25_production_json.lua'))()
    assert(loadfile('lua/scripts/25_profession_readiness.lua'))()
end
local function load()assert(loadfile('lua/scripts/27_production_trial.lua'))();return AI_MMO.production_trial end
local function reply(remaining)
    publishCallback('{"demand_id":"'..trial..'","version":1,"remaining":'..(remaining or 1)..',"expires_ms":50000}')
end
reset();local t=load();t.tick();assert(requests==1 and casts==0);reply();reply();t.tick()
assert(casts==1 and claims==1 and t.outcome=='crafted_and_reconciled')
-- Module reload retains the disk claim, even though the Lua caller is new.
t=load();t.tick();reply();assert(casts==1 and t.outcome=='attempt_claim_unavailable')
reset();AI_MMO.native_sessions.status=function()return {cohort_size=2,targets=0,fresh_acknowledged=0}end
t=load();t.tick();assert(requests==0 and claims==0 and t.enabled)
AI_MMO.native_sessions.status=function()return {cohort_size=2,targets=2,fresh_acknowledged=1}end
t.tick();assert(requests==0 and claims==0 and t.enabled)
AI_MMO.native_sessions.status=function()return {cohort_size=2,targets=2,fresh_acknowledged=2}end
t.tick();assert(requests==1 and claims==0)
reset();env.LIVING_WORLD_PRODUCTION_TRIAL_ID='';assert(not load().enabled and #timers==0)
reset();env.LIVING_WORLD_PRODUCTION_BUYER_SOUL_ID='7';assert(not load().enabled)
reset();env.LIVING_WORLD_PRODUCTION_DEADLINE_UNIX='4000';assert(not load().enabled)
reset();t=load();stock=2;t.tick();assert(requests==0 and claims==0)
reset();t=load();players={crafter};t.tick();assert(requests==0)
reset();t=load();t.tick();reply(0);assert(casts==0 and claims==0 and t.outcome=='no_uncovered_demand')
reset();t=load();t.tick();generation=2;reply();assert(casts==0 and claims==0)
reset();t=load();t.tick();now=100;reply();assert(casts==0 and claims==0)
reset();t=load();t.tick();timers[#timers]();reply();assert(casts==0 and t.outcome=='demand_timeout')
reset();t=load();craftAccepted=false;t.tick();reply();assert(marked and t.outcome=='craft_preflight_rejected')
reset();env.LIVING_WORLD_PRODUCTION_BUYER_SPELL_ID='';assert(not load().enabled)
reset();t=load();buyerRecipe=nil;t.tick();assert(requests==0 and claims==0)
reset();t=load();buyerRecipe.reagents[1].item_id=1;t.tick();assert(requests==0 and claims==0)
reset();t=load();env.LIVING_WORLD_PRODUCTION_DESIRED_COUNT='2';t=load();t.tick();assert(requests==0 and claims==0)
reset();t=load();buyerStock=1;t.tick();assert(requests==0 and claims==0)
reset();t=load();t.tick();buyerStock=1;reply();assert(casts==0 and claims==0 and t.outcome=='buyer_recipe_need_changed')
reset();t=load();t.tick();buyerRecipe=nil;reply();assert(casts==0 and claims==0)
reset();t=load();moving=true;t.tick();assert(requests==0 and claims==0 and t.enabled)
moving=false;t.tick();assert(requests==1);moving=true;reply();assert(casts==0 and claims==0 and t.outcome=='crafter_busy_before_dispatch')
os.getenv,os.time,os.execute=getenv,time,execute
print('PASS: production trial uses observed buyer demand, bounded identities/deadline, reserves and restart-safe single attempt; doubles only')
