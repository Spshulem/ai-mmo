"""Compile the production targeting fragment with bounded synthetic native state."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / "runtime/patches/mod-playerbots-owned-quest-target.patch").read_text()
fragment = "\n".join(line[1:] for line in patch.splitlines()
                     if line.startswith("+") and not line.startswith("+++"))
source = r'''
#include <cassert>
#include <cstdint>
#include <map>
#include <string>
#include <variant>
using uint32=uint32_t;
constexpr int QUEST_OBJECTIVES_COUNT=4, QUEST_STATUS_INCOMPLETE=3;
namespace NewRpgInfo {struct DoQuest {std::string commitmentId="owned"; int questId=21;};}
struct Quest {int RequiredNpcOrGo[4]{80}; uint32 RequiredNpcOrGoCount[4]{8};};
struct Status {uint32 CreatureOrGOCount[4]{};};
struct Unit {bool creature=true; uint32 entry=80; Unit* ToCreature(){return creature?this:nullptr;} uint32 GetEntry(){return entry;}};
struct Bot {bool xp=false; int state=3; std::map<int,Status> statuses{{21,{}}};
 bool isHonorOrXPTarget(Unit*){return xp;} int GetQuestStatus(int){return state;} auto const& getQuestStatusMap(){return statuses;}};
struct AI {struct {std::variant<int,NewRpgInfo::DoQuest> data{NewRpgInfo::DoQuest{}};} rpgInfo;
 struct {bool revoked=false; bool Revoked(std::string const&){return revoked;}} questControl;};
struct Manager {Quest quest; bool exists=true; Quest const* GetQuestTemplate(int){return exists?&quest:nullptr;}} manager;
auto* sObjectMgr=&manager;
bool permitted(Bot* bot,AI* botAI,Unit* unit){
''' + fragment + r'''
 return false;
 return true;
}
int main(){
 Bot bot; AI ai; Unit unit;
 assert(permitted(&bot,&ai,&unit)); // Grey but still needed for the owned quest.
 bot.statuses[21].CreatureOrGOCount[0]=8;assert(!permitted(&bot,&ai,&unit));
 bot.statuses[21].CreatureOrGOCount[0]=0;
 unit.entry=81;assert(!permitted(&bot,&ai,&unit));unit.entry=80;
 unit.creature=false;assert(!permitted(&bot,&ai,&unit));unit.creature=true;
 ai.questControl.revoked=true;assert(!permitted(&bot,&ai,&unit));ai.questControl.revoked=false;
 bot.state=1;assert(!permitted(&bot,&ai,&unit));bot.state=3;
 manager.exists=false;assert(!permitted(&bot,&ai,&unit));manager.exists=true;
 bot.statuses.clear();assert(!permitted(&bot,&ai,&unit));bot.statuses[21]={};
 std::get<NewRpgInfo::DoQuest>(ai.rpgInfo.data).commitmentId="";assert(!permitted(&bot,&ai,&unit));
 ai.rpgInfo.data=0;assert(!permitted(&bot,&ai,&unit));
 bot.xp=true;assert(permitted(&bot,&ai,&unit)); // Native XP selection unchanged.
}
'''
with tempfile.TemporaryDirectory(prefix="aimmo-owned-target-") as directory:
    path = Path(directory)
    (path / "test.cpp").write_text(source)
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror",
                    "-fsanitize=undefined,address", str(path / "test.cpp"), "-o", str(path / "test")], check=True)
    subprocess.run([str(path / "test")], check=True)
print("Owned quest target checks passed; native build and gameplay remain separate gates.")
