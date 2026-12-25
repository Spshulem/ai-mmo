"""Compile the exact login-preservation patch body against policy fixtures."""
from pathlib import Path
import subprocess
import tempfile

patch = Path(__file__).resolve().parents[1] / "runtime/patches/mod-playerbots-preserve-party-login.patch"
body = "\n".join(line[1:] for line in patch.read_text().splitlines()
                 if line.startswith("+") and not line.startswith("+++") and not line.startswith("+#include"))
upgrade = patch.with_name("mod-playerbots-preserve-lfg-login.patch").read_text()
# Compile the exact replacement condition with the original membership checks.
condition = "\n".join(line[1:] for line in upgrade.splitlines()
                      if line.startswith("+") and not line.startswith("+++")
                      and not line.startswith("+#include") and not line[1:].lstrip().startswith("//"))
old_condition = "            && !group->isRaidGroup() && !group->isLFGGroup()"
assert body.count(old_condition) == 1
body = body.replace(old_condition, condition)
source = r'''
#include <vector>
#include <cassert>
using uint32 = unsigned;
struct Config { bool enabled=false; template<class T> T GetOption(const char*,bool){return enabled;} } cfg;
auto sConfigMgr=&cfg;
struct Cache { uint32 GetCharacterAccountIdByGuid(uint32 guid){return guid;} } cache;
auto sCharacterCache=&cache;
struct BotConfig { bool IsInRandomAccountList(uint32 account){return account==1 || account==2;} } sPlayerbotAIConfig;
namespace lfg { enum State { NONE,QUEUED,PROPOSAL,LFG_STATE_DUNGEON,LFG_STATE_FINISHED_DUNGEON }; }
struct Lfg { uint32 dungeon=0; lfg::State state=lfg::NONE;
 uint32 GetDungeon(uint32){return dungeon;} lfg::State GetState(uint32){return state;} } manager;
auto sLFGMgr=&manager;
struct Group {
 int kind=0;
 uint32 GetGUID(){return 1;}
 bool isRaidGroup(){return kind==1;} bool isLFGGroup(){return kind==2;}
 bool isBGGroup(){return kind==3;} bool isBFGroup(){return kind==4;}
};
struct Slot { uint32 guid; };
bool validate(bool groupValid,Group* group,const std::vector<Slot>& slots) {
''' + body + r'''
 return groupValid;
}
int main(){
 Group g;
 assert(!validate(false,&g,{{1},{2}}));
 cfg.enabled=true;
 assert(validate(false,&g,{{1},{2}}));
 assert(!validate(false,&g,{{1}}));
 assert(!validate(false,&g,{{1},{2},{1},{2},{1},{2}}));
 assert(!validate(false,&g,{{1},{99}}));
 assert(!validate(false,&g,{{1},{0}}));
 for(int kind=1;kind<=4;kind++){g.kind=kind;assert(!validate(false,&g,{{1},{2}}));}
 g.kind=2;manager.dungeon=7;
 for(auto state:{lfg::NONE,lfg::QUEUED,lfg::PROPOSAL}) {
   manager.state=state;assert(!validate(false,&g,{{1},{2},{1},{2},{1}}));
 }
 for(auto state:{lfg::LFG_STATE_DUNGEON,lfg::LFG_STATE_FINISHED_DUNGEON}) {
   manager.state=state;
   assert(validate(false,&g,{{1},{2},{1},{2},{1}})); // existing members, no online master
   assert(validate(false,&g,{{1},{2}}));
   assert(!validate(false,&g,{{1}}));
   assert(!validate(false,&g,{{1},{2},{1},{2},{1},{2}}));
   assert(!validate(false,&g,{{1},{99}}));
   assert(!validate(false,&g,{{1},{0}}));
   manager.dungeon=0;assert(!validate(false,&g,{{1},{2}}));manager.dungeon=7;
   cfg.enabled=false;assert(!validate(false,&g,{{1},{2}}));cfg.enabled=true;
 }
 assert(validate(true,&g,{{1},{99}})); // leave preexisting native authorization unchanged
}
'''
with tempfile.TemporaryDirectory(prefix="aimmo-party-policy-") as directory:
    root=Path(directory)
    (root/"test.cpp").write_text(source)
    subprocess.run(["c++","-std=c++17","-Wall","-Wextra","-Werror",str(root/"test.cpp"),"-o",str(root/"test")],check=True)
    subprocess.run([str(root/"test")],check=True)
print("Persistent party login policy regression: PASS")
