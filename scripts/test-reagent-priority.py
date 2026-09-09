"""Compile the installed multiplier body with native doubles; no live actions."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / 'runtime/patches/mod-playerbots-reagent-priority.patch').read_text()
added = '\n'.join(line[1:] for line in patch.splitlines()
                  if line.startswith('+') and not line.startswith('+++'))
body = added[added.index('class AiMmoReagentTravelPriority'):]
source = r'''
#include <cassert>
#include <cstdlib>
#include <string>
#include <variant>
#include <vector>
#include "AiMmoReagentTravel.h"
using uint32 = uint32_t;
uint32 now = 1001;
uint32 getMSTime() { return now; }
constexpr int TRAVEL_ACTIVITY = 1;
struct NewRpgInfo { struct DoQuest {}; std::variant<int, DoQuest> data=0; };
struct Guid { uint32 value=7; uint32 GetCounter() { return value; } };
struct Player {
 Guid guid; bool alive=true,combat=false,group=false,bg=false,queue=false,spell=true,overworld=true; uint32 stock=0;
 Guid GetGUID(){return guid;} bool IsAlive(){return alive;} bool IsInCombat(){return combat;}
 bool GetGroup(){return group;} bool InBattleground(){return bg;} bool InBattlegroundQueue(){return queue;}
 bool HasSpell(uint32 id){assert(id==2331);return spell;}
 uint32 GetItemCount(uint32 id,bool bank){assert(id==3371 && bank);return stock;}
};
struct WorldPosition {Player* p; explicit WorldPosition(Player* actor):p(actor){} bool isOverworld(){return p->overworld;} };
struct TravelTarget {bool forced=true; uint32 entry=10;bool isForced(){return forced;}uint32 getEntry(){return entry;} };
struct Value {TravelTarget* target;TravelTarget* Get(){return target;} };
struct Context { Value value;template<class T> Value* GetValue(char const*){return &value;} };
struct PlayerbotAI {
 Player player; TravelTarget target; Context context{{&target}}; NewRpgInfo rpgInfo;
 AiMmoReagentTravel::Lease reagentTravel;bool master=false,activity=true;
 Context* GetAiObjectContext(){return &context;} bool HasRealPlayerMaster(){return master;}
 bool AllowActivity(int type){assert(type==TRAVEL_ACTIVITY);return activity;}
};
struct WorldTime {uint32 tick=100;uint32 GetMaxUpdateTimeOfCurrentTable(){return tick;} } sWorldUpdateTime;
struct Action {std::string name="move to travel target";std::string getName(){return name;} };
struct Multiplier {PlayerbotAI* botAI;Player* bot;
 Multiplier(PlayerbotAI* ai,std::string):botAI(ai),bot(&ai->player){} virtual ~Multiplier()=default;
 virtual float GetValue(Action*){return 1;}
};
struct TravelStrategy {PlayerbotAI* botAI;void InitMultipliers(std::vector<Multiplier*>&);};
''' + body + r'''
int main(){
 setenv("AI_MMO_REAGENT_ACTIVITY_GUID","7",1);
 PlayerbotAI ai;Action action;AiMmoReagentTravelPriority multiplier(&ai);
 auto start=[&](){ai.reagentTravel.Start(1000,2331,3371,1,10);};
 assert(multiplier.GetValue(&action)==1);start();
 assert(multiplier.GetValue(&action)==5); // movement 1*5 outranks wandering 3, not target selection 6 or status 11
 assert(multiplier.GetValue(nullptr)==1);
 action.name="flee";assert(multiplier.GetValue(&action)==1);action.name="move to travel target";
 for(bool* flag:{&ai.player.combat,&ai.player.group,&ai.player.bg,&ai.player.queue,&ai.master}){
   *flag=true;assert(multiplier.GetValue(&action)==1);*flag=false;start();
 }
 for(bool* flag:{&ai.player.alive,&ai.player.spell,&ai.player.overworld,&ai.target.forced,&ai.activity}){
   *flag=false;assert(multiplier.GetValue(&action)==1);*flag=true;start();
 }
 ai.rpgInfo.data=NewRpgInfo::DoQuest{};assert(multiplier.GetValue(&action)==1);ai.rpgInfo.data=0;
 ai.context.value.target=nullptr;assert(multiplier.GetValue(&action)==1);ai.context.value.target=&ai.target;
 ai.target.entry=11;assert(multiplier.GetValue(&action)==1);ai.target.entry=10;start();
 ai.player.stock=1;assert(multiplier.GetValue(&action)==1);ai.player.stock=0;start();
 now=301000;assert(multiplier.GetValue(&action)==1);now=1001;
 assert(multiplier.GetValue(&action)==1); // no resurrection after expiry
 start();sWorldUpdateTime.tick=201;assert(multiplier.GetValue(&action)==1);
 sWorldUpdateTime.tick=200;assert(multiplier.GetValue(&action)==5);
 ai.player.guid.value=8;assert(multiplier.GetValue(&action)==1);ai.player.guid.value=7;
 unsetenv("AI_MMO_REAGENT_ACTIVITY_GUID");assert(multiplier.GetValue(&action)==1);
 std::vector<Multiplier*> values;TravelStrategy strategy{&ai};strategy.InitMultipliers(values);
 assert(values.size()==1);for(auto* value:values)delete value;
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-reagent-priority-') as directory:
    cpp = Path(directory) / 'priority.cpp'
    binary = Path(directory) / 'priority'
    cpp.write_text(source)
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror',
                    '-I', str(root / 'runtime/native'), str(cpp), '-o', str(binary)], check=True)
    subprocess.run([str(binary)], check=True)
print('PASS reagent movement priority: selected lease, expiry, protected work, load and native fallback')
