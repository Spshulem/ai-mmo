"""Compile the actual native travel method against doubles; never moves live bots."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / 'runtime/patches/mod-playerbots-reagent-travel.patch').read_text()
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
using uint32=uint32_t;using uint64=uint64_t;
constexpr int UNIT_NPC_FLAG_VENDOR=1,SPELL_EFFECT_CREATE_ITEM=24,MAX_SPELL_REAGENTS=8,INTERACTION_DISTANCE=5,MINUTE=60,IN_MILLISECONDS=1000;
struct NewRpgInfo {struct DoQuest{};std::variant<int,DoQuest> data=0;};
struct Player {bool world=true,alive=true,combat=false,group=false,bg=false,queue=false,teleport=false,known=true;uint32 stock=0;
 bool IsInWorld(){return world;}bool IsAlive(){return alive;}bool IsInCombat(){return combat;}bool GetGroup(){return group;}
 bool InBattleground(){return bg;}bool InBattlegroundQueue(){return queue;}bool IsBeingTeleported(){return teleport;}
 bool HasSpell(uint32 id){return known&&id==2331;}uint32 GetItemCount(uint32 id,bool bank){assert(id==3371&&bank);return stock;}
 uint32 GetMapId(){return 571;}
} player;
struct AI {NewRpgInfo rpgInfo;} ai;
struct Position {uint32 map=571;uint32 GetMapId(){return map;}} position;
struct TravelTarget {explicit TravelTarget(AI*){}bool forced=false,active=true,hasPosition=true;uint32 expiry=0;int radius=0;
 bool isForced(){return forced;}bool isActive(){return active;}Position* getPosition(){return hasPosition?&position:nullptr;}
 void setRadius(int n){radius=n;}void setExpireIn(uint32 n){expiry=n;}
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
 void setNewTarget(TravelTarget* next,TravelTarget* previous){assert(previous==&old&&next->radius==5);old=*next;mutations++;}
};
''' + method + r'''
struct Event {std::string param;Player* owner;std::string getParam(){return param;}Player* getOwner(){return owner;}};
bool dispatch(Event event){Player* bot=&player;AI* botAI=&ai;
''' + dispatch + r'''
 return false; // Original non-reagent command still follows the original master gate.
}
int main(){
 ChooseTravelTargetAction action(&ai);
 auto deny=[&](){int before=mutations;assert(!action.SetReagentTarget(2331,3371)&&mutations==before);};
 for(bool* flag:{&player.combat,&player.group,&player.bg,&player.queue,&player.teleport}){*flag=true;deny();*flag=false;}
 for(bool* flag:{&player.world,&player.alive,&player.known}){*flag=false;deny();*flag=true;}
 ai.rpgInfo.data=NewRpgInfo::DoQuest{};deny();ai.rpgInfo.data=0;
 old.forced=true;deny();old.forced=false;
 manager.missing=true;deny();manager.missing=false;
 player.stock=1;deny();player.stock=0;
 spell.Reagent[0]=765;deny();spell.Reagent[0]=3371;
 spell.Reagent[1]=3371;deny();spell.Reagent[1]=0;
 spell.Effects[0].Effect=1;deny();spell.Effects[0].Effect=24;
 spell.Effects.push_back({});deny();spell.Effects.pop_back();
 found=false;deny();found=true;active=false;deny();active=true;
 hasPosition=false;deny();hasPosition=true;position.map=0;deny();position.map=571;
 Player stranger;
 assert(!dispatch({"reagent 2331 3371",&stranger}));
 for(auto text:{"reagent 0 3371","reagent -1 3371","reagent 2331","reagent 2331 3371 extra","reagent 4294967296 3371"})
   assert(!dispatch({text,&player}));
 assert(mutations==0);
 assert(dispatch({"reagent 2331 3371",&player}));
 assert(mutations==1&&old.forced&&old.expiry==300000);
 assert(!dispatch({"reagent 2331 3371",&player})&&mutations==1);
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-reagent-travel-') as directory:
    path = Path(directory)
    (path / 'test.cpp').write_text(source)
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-fsanitize=undefined,address',
                    str(path / 'test.cpp'), '-o', str(path / 'test')], check=True)
    subprocess.run([str(path / 'test')], check=True)
print('PASS native reagent travel: self-only dispatch, recipe/stock/protected-activity gates, vendor failures, same-map target and bounded intention')
