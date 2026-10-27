"""Compile the actual native travel method against doubles; never moves live bots."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / 'runtime/patches/mod-playerbots-reagent-travel.patch').read_text()
activity = (root / 'runtime/patches/mod-playerbots-reagent-activity.patch').read_text()
assert 'AiMmoReagentTravel::Selected(std::getenv("AI_MMO_REAGENT_ACTIVITY_GUID")' in activity
assert 'AiMmoQuestActivity::Selected' not in activity
start = patch.index('+bool ChooseTravelTargetAction::SetReagentTarget')
end = patch.index(' bool ChooseTravelTargetAction::Execute', start)
method = '\n'.join(line[1:] for line in patch[start:end].splitlines() if line.startswith('+'))
go = patch[patch.index('+++ b/src/Ai/Base/Actions/GoAction.cpp'):]
dispatch = '\n'.join(line[1:] for line in go.splitlines() if line.startswith('+') and not line.startswith('+++'))
source = r'''
#include <cassert>
#include <cstdint>
#include <sstream>
#include <string>
#include <variant>
#include <vector>
#include "AiMmoReagentTravel.h"
using uint32=uint32_t;using uint64=uint64_t;
uint32 getMSTime(){return 1000;}
constexpr int UNIT_NPC_FLAG_VENDOR=1,SPELL_EFFECT_CREATE_ITEM=24,MAX_SPELL_REAGENTS=8,INTERACTION_DISTANCE=5,MINUTE=60,IN_MILLISECONDS=1000;
struct NewRpgInfo {struct DoQuest{};std::variant<int,DoQuest> data=0;};
struct Player {bool world=true,alive=true,combat=false,group=false,bg=false,queue=false,teleport=false,known=true;uint32 stock=0;
 bool IsInWorld(){return world;}bool IsAlive(){return alive;}bool IsInCombat(){return combat;}bool GetGroup(){return group;}
 bool InBattleground(){return bg;}bool InBattlegroundQueue(){return queue;}bool IsBeingTeleported(){return teleport;}
 bool HasSpell(uint32 id){return known&&id==2331;}uint32 GetItemCount(uint32 id,bool bank){assert(id==3371&&bank);return stock;}
 uint32 GetMapId(){return 571;}
} player;
struct AI {NewRpgInfo rpgInfo;AiMmoReagentTravel::Lease reagentTravel;} ai;
struct Position {uint32 map=571;uint32 GetMapId(){return map;}} position;
struct TravelTarget {explicit TravelTarget(AI*){}bool forced=false,active=true,hasPosition=true;uint32 expiry=0;int radius=0;
 bool isForced(){return forced;}bool isActive(){return active;}Position* getPosition(){return hasPosition?&position:nullptr;}
 void setRadius(int n){radius=n;}void setExpireIn(uint32 n){expiry=n;}
 uint32 getEntry(){return 29909;}
} old(&ai);
struct Value {TravelTarget* Get(){return &old;}} value;
struct Context {template<class T>Value* GetValue(const char*){return &value;}} context;
struct Effect {int Effect=24,ItemType=2455;};
struct Spell {std::vector<Effect> Effects{{}};int Reagent[8]{3371};uint32 ReagentCount[8]{1};} spell;
struct Manager {bool missing=false;Spell* GetSpellInfo(uint32){return missing?nullptr:&spell;}} manager;
auto* sSpellMgr=&manager;
bool found=true,active=true,hasPosition=true;int selections=0,mutations=0;
class ChooseTravelTargetAction {
 Player* bot=&player;AI* botAI=&ai;Context* context=&::context;
public:
 explicit ChooseTravelTargetAction(AI*){}
 bool SetReagentTarget(uint32,uint32);
 bool SetNpcFlagTarget(TravelTarget* next,std::vector<int> flags,std::string name,std::vector<uint32> items){
   assert(flags==std::vector<int>{1}&&name.empty()&&items==std::vector<uint32>{3371});selections++;
   next->active=active;next->hasPosition=hasPosition;next->forced=true;return found;
 }
 // Native copyTarget calls setTarget, which resets the per-target radius.
 void setNewTarget(TravelTarget* next,TravelTarget* previous){assert(previous==&old);old=*next;old.radius=0;mutations++;}
};
''' + method + r'''
struct Event {std::string param;Player* owner;std::string getParam(){return param;}Player* getOwner(){return owner;}};
bool dispatch(Event event){Player* bot=&player;AI* botAI=&ai;
''' + dispatch + r'''
 return false; // Original non-reagent command still follows the original master gate.
}
int main(){
 assert(AiMmoReagentTravel::Selected("100050",100050));
 assert(!AiMmoReagentTravel::Selected("100050",100051));
 assert(!AiMmoReagentTravel::Selected(nullptr,100050));
 assert(!AiMmoReagentTravel::Selected("1",0x100000001ULL));
 for(auto text:{"","0","100050,100051"," 100050","100050 ","+100050","-100050","4294967296"})
   assert(!AiMmoReagentTravel::Selected(text,100050));
 assert(AiMmoReagentTravel::SelfCommand(true,true,"go reagent 2331 3371"));
 assert(!AiMmoReagentTravel::SelfCommand(false,true,"go reagent 2331 3371"));
 assert(!AiMmoReagentTravel::SelfCommand(true,false,"go reagent 2331 3371"));
 for(auto text:{"go travel vendor","go reagentx 2331 3371","logout","do buy vendor","",
   "go reagent 2331 3371;logout","go reagent 0 3371","go reagent 4294967296 3371","go reagent 2331"})
   assert(!AiMmoReagentTravel::SelfCommand(true,true,text));
 ChooseTravelTargetAction action(&ai);
 auto deny=[&](std::string_view reason="actor_ineligible"){int before=mutations;assert(!action.SetReagentTarget(2331,3371)&&mutations==before);assert(ai.reagentTravel.selectionResult==2&&ai.reagentTravel.selectionReason==reason);};
 for(bool* flag:{&player.combat,&player.group,&player.bg,&player.queue,&player.teleport}){*flag=true;deny();*flag=false;}
 for(bool* flag:{&player.world,&player.alive,&player.known}){*flag=false;deny();*flag=true;}
 ai.rpgInfo.data=NewRpgInfo::DoQuest{};deny();ai.rpgInfo.data=0;
 old.forced=true;deny("target_protected");old.forced=false;
 manager.missing=true;deny("spell_unavailable");manager.missing=false;
 player.stock=1;deny("no_shortage");player.stock=0;
 spell.Reagent[0]=765;deny("no_shortage");spell.Reagent[0]=3371;
 spell.Reagent[1]=3371;deny("duplicate_reagent");spell.Reagent[1]=0;
 spell.Effects[0].Effect=1;deny("unsupported_effect");spell.Effects[0].Effect=24;
 spell.Effects.push_back({});deny("unsupported_output");spell.Effects.pop_back();
 found=false;deny("vendor_not_found");found=true;active=false;deny("target_inactive");active=true;
 hasPosition=false;deny("position_unavailable");hasPosition=true;position.map=0;deny("cross_map");position.map=571;
 Player stranger;
 assert(!dispatch({"reagent 2331 3371",&stranger}));
 for(auto text:{"reagent 0 3371","reagent -1 3371","reagent 2331","reagent 2331 3371 extra","reagent 4294967296 3371"})
   assert(!dispatch({text,&player}));
 assert(mutations==0);
 assert(dispatch({"reagent 2331 3371",&player}));
 assert(ai.reagentTravel.selectionResult==1&&ai.reagentTravel.selectionMs==1000);
 assert(std::string_view(ai.reagentTravel.selectionReason)=="none");
 assert(mutations==1&&old.forced&&old.expiry==300000&&old.radius==INTERACTION_DISTANCE);
 assert(!dispatch({"reagent 2331 3371",&player})&&mutations==1);
 assert(ai.reagentTravel.Active(1001,true,29909,0));
 assert(!ai.reagentTravel.Active(301000,true,29909,0));
 assert(!ai.reagentTravel.Active(1001,true,29909,0)); // cannot resurrect after expiry
 AiMmoReagentTravel::Lease lease;
 assert(lease.ApproachRadius(50,1001,true,29909)==50);
 lease.Start(1000,2331,3371,1,29909);
 // The installed actor-owned vendor uses INTERACTION_DISTANCE, not RPG spacing.
 assert(lease.ApproachRadius(INTERACTION_DISTANCE,1001,true,29909)==2);
 assert(lease.ApproachRadius(50,1001,true,29909)==2);
 assert(lease.ApproachRadius(1,1001,true,29909)==1);
 assert(lease.ApproachRadius(0,1001,true,29909)==0);
 assert(lease.ApproachRadius(50,301000,true,29909)==50);
 assert(lease.ApproachRadius(50,1001,false,29909)==50);
 assert(lease.ApproachRadius(50,1001,true,123)==50);
 // Reading an approach radius never renews or mutates the lease.
 assert(lease.started==1000&&lease.valid);
 lease.valid=false;
 assert(!lease.Active(1,true,29909,0)); // no activity after restart
 for(int failure=0;failure<3;failure++){
   lease.Start(1000,2331,3371,1,29909);
   assert(!lease.Active(1001,failure!=0,failure==1?123:29909,failure==2?1:0));
   assert(!lease.Active(1002,true,29909,0));
 }
 lease.Start(0xfffffff0,2331,3371,1,29909);assert(lease.Active(10,true,29909,0));
 assert(lease.ApproachRadius(50,10,true,29909)==2);
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-reagent-travel-') as directory:
    path = Path(directory)
    (path / 'test.cpp').write_text(source)
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-fsanitize=undefined,address',
                    '-I', str(root / 'runtime/native'),
                    str(path / 'test.cpp'), '-o', str(path / 'test')], check=True)
    subprocess.run([str(path / 'test')], check=True)
print('PASS native reagent travel: self-only dispatch, recipe/stock/protected-activity gates, vendor failures, same-map target and bounded intention')
