"""Compile and execute the production leased-combat block with native-shaped facts."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / "runtime/patches/mod-playerbots-owned-quest-combat-motor.patch").read_text()
block = "\n".join(line[1:] for line in patch.splitlines()
                  if line.startswith("+") and not line.startswith("+++"))
source = r'''
#include "AiMmoOwnedQuestTarget.h"
#include <cassert>
#include <map>
#include <string>
#include <vector>
using uint32=uint32_t;
constexpr int BOT_STATE_NON_COMBAT=0,GRIND_ACTIVITY=1,LOOT_CORPSE=2;
struct Event {};
struct Quest {int RequiredNpcOrGo[4]{80};uint32 RequiredNpcOrGoCount[4]{2};
 uint32 RequiredItemId[6]{100},RequiredItemCount[6]{1};} quest;
struct Status {uint32 CreatureOrGOCount[4]{},ItemCount[6]{};};
struct Drop {uint32 itemid,reference;};
struct Loot {std::vector<Drop const*> Entries;};
Drop drop{100,0};Loot loot{{&drop}};
struct Unit {uint32 entry=80;bool creature=true;
 Unit* ToCreature(){return creature?this:nullptr;}uint32 GetEntry(){return entry;}int GetGUID(){return 1;}} unit;
namespace DropMapValue {auto GetLootTemplate(int,int){return &loot;}}
struct Manager {auto GetQuestTemplate(uint32){return &quest;}} manager;
auto* sObjectMgr=&manager;
struct Bot {bool alive=true,combat=false,casting=false;std::map<uint32,Status> statuses{{45,{}}};
 bool IsAlive(){return alive;}bool IsInCombat(){return combat;}
 bool IsNonMeleeSpellCast(bool){return casting;}auto& getQuestStatusMap(){return statuses;}} body;
struct AI {bool grind=false,ready=true,success=true;int dispatched=0;
 bool HasStrategy(std::string s,int){assert(s=="grind");return grind;}
 bool AllowActivity(int a){assert(a==GRIND_ACTIVITY);return ready;}
 bool DoSpecificAction(std::string s,Event,bool silent){assert(s=="attack anything"&&silent);++dispatched;return success;}} ai;
struct Data {uint32 questId=45;std::string commitmentId="exact-owner";} data;
auto* bot=&body;auto* botAI=&ai;Unit* selected=&unit;bool leased=true;
bool SoulQuestRewardAllowed(uint32 q){assert(q==data.questId);return leased;}
#define AI_VALUE(type,name) selected
bool run(){uint32 questId=data.questId;
__BLOCK__
return false;}
void reset(){body=Bot{};ai=AI{};data=Data{};unit=Unit{};selected=&unit;leased=true;}
int main(){
 reset();assert(run()&&ai.dispatched==1); // Missing general grind no longer stalls exact quest.
 reset();ai.grind=true;assert(!run()&&ai.dispatched==0); // Do not duplicate ordinary native strategy.
 reset();data.commitmentId.clear();assert(!run()&&ai.dispatched==0);
 reset();leased=false;assert(!run()&&ai.dispatched==0); // Expired, revoked or wrong owner.
 reset();ai.ready=false;assert(!run()&&ai.dispatched==0); // Load/activity gate retained.
 reset();body.combat=true;assert(!run()&&ai.dispatched==0); // Existing combat reactions own combat.
 reset();body.alive=false;assert(!run()&&ai.dispatched==0);
 reset();body.casting=true;assert(!run()&&ai.dispatched==0);
 reset();selected=nullptr;assert(!run()&&ai.dispatched==0);
 reset();unit.creature=false;assert(!run()&&ai.dispatched==0); // Never attack player or object.
 reset();unit.entry=99;assert(run()&&ai.dispatched==1); // Exact unfinished collection source.
 reset();unit.entry=99;body.statuses[45].ItemCount[0]=1;assert(!run()&&ai.dispatched==0);
 reset();unit.entry=99;body.statuses[45].ItemCount[0]=1;body.statuses[45].CreatureOrGOCount[0]=2;
 assert(!run()&&ai.dispatched==0); // Completed/unrelated targets do not widen scope.
 reset();data.questId=9283;assert(!run()&&ai.dispatched==0); // Native healing rescue is not a kill.
 reset();ai.success=false;assert(!run()&&ai.dispatched==1); // Native rejection is not success.
}
'''.replace("__BLOCK__", block)
with tempfile.TemporaryDirectory(prefix="ai-mmo-quest-combat-") as directory:
    fixture = Path(directory)
    cpp = fixture / "motor.cpp"
    cpp.write_text(source)
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror", "-I",
                    str(root / "runtime/native"), str(cpp), "-o", str(fixture / "motor")], check=True)
    subprocess.run([str(fixture / "motor")], check=True)
print("Exact leased quest combat without general grinding PASS")
