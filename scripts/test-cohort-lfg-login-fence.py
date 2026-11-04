"""Compile the combined party/LFG/cohort login-preservation policy against fixtures."""
from pathlib import Path
import subprocess
import tempfile

patch = Path(__file__).resolve().parents[1] / "runtime/patches/mod-playerbots-preserve-party-login.patch"
body = "\n".join(line[1:] for line in patch.read_text().splitlines()
                 if line.startswith("+") and not line.startswith("+++") and not line.startswith("+#include"))
upgrade = patch.with_name("mod-playerbots-preserve-lfg-login.patch").read_text()
condition = "\n".join(line[1:] for line in upgrade.splitlines()
                      if line.startswith("+") and not line.startswith("+++")
                      and not line.startswith("+#include") and not line[1:].lstrip().startswith("//"))
old_condition = "            && !group->isRaidGroup() && !group->isLFGGroup()"
assert body.count(old_condition) == 1
body = body.replace(old_condition, condition)

fence = patch.with_name("mod-playerbots-cohort-lfg-login-fence.patch").read_text()
fence_body = "\n".join(line[1:] for line in fence.splitlines()
                       if line.startswith("+") and not line.startswith("+++")
                       and not line.startswith("+#include") and not line[1:].lstrip().startswith("//"))
anchor = "            groupValid = allRandomAccounts;"
assert body.count(anchor) == 1
body = body.replace(anchor, fence_body + "\n" + anchor)

source = r'''
#include <vector>
#include <cassert>
using uint32 = unsigned;
using uint64 = unsigned long long;
struct Config { bool enabled=true; template<class T> T GetOption(const char*,bool){return enabled;} } cfg;
auto sConfigMgr=&cfg;
struct Guid { uint32 v; operator uint32() const { return v; } uint64 GetCounter() const { return v; } };
struct Cache { uint32 GetCharacterAccountIdByGuid(Guid guid){return guid.v;} } cache;
auto sCharacterCache=&cache;
struct BotConfig { bool IsInRandomAccountList(uint32 account){return account==1 || account==2 || account==100;} } sPlayerbotAIConfig;
namespace lfg { enum State { NONE,QUEUED,PROPOSAL,LFG_STATE_DUNGEON,LFG_STATE_FINISHED_DUNGEON }; }
struct Lfg { uint32 dungeon=7; lfg::State state=lfg::LFG_STATE_DUNGEON;
 uint32 GetDungeon(uint32){return dungeon;} lfg::State GetState(uint32){return state;} } manager;
auto sLFGMgr=&manager;
namespace AiMmoDungeonAuthority { bool enabled=true; bool NativeDungeonEnabled(){return enabled;} }
namespace AiMmoContinuousDuel { bool Selected(uint64 guid){return guid==100;} }
struct SoulDungeon { bool active=false; bool Active() const { return active; } };
struct Bot { SoulDungeon soulDungeon; };
struct Group {
 int kind=0;
 uint32 GetGUID(){return 1;}
 bool isRaidGroup(){return kind==1;} bool isLFGGroup(){return kind==2;}
 bool isBGGroup(){return kind==3;} bool isBFGroup(){return kind==4;}
};
struct Slot { Guid guid; };
bool validate(bool groupValid,Bot* bot,Group* group,const std::vector<Slot>& slots) {
''' + body + r'''
 return groupValid;
}
int main(){
 Bot bot; Group g;
 // Ordinary party with cohort member stays preserved for follow/social callouts.
 g.kind=0;
 assert(validate(false,&bot,&g,{{{100}},{{1}}}));
 // Persisted LFG group with outside-cohort random bots stays preserved.
 g.kind=2;
 assert(validate(false,&bot,&g,{{{1}},{{2}}}));
 // Persisted prior-boot LFG group containing a fixed-cohort member (inactive lease) is fenced.
 assert(!validate(false,&bot,&g,{{{100}},{{1}}}));
 assert(!validate(false,&bot,&g,{{{1}},{{100}},{{2}}}));
 // Active dungeon lease or disabled native dungeon authority leaves LFG group intact.
 bot.soulDungeon.active=true;
 assert(validate(false,&bot,&g,{{{100}},{{1}}}));
 bot.soulDungeon.active=false;
 AiMmoDungeonAuthority::enabled=false;
 assert(validate(false,&bot,&g,{{{100}},{{1}}}));
 AiMmoDungeonAuthority::enabled=true;
 // Preexisting human/master authorization remains untouched.
 assert(validate(true,&bot,&g,{{{100}},{{99}}}));
}
'''
with tempfile.TemporaryDirectory(prefix="aimmo-cohort-lfg-fence-") as directory:
    root = Path(directory)
    (root / "test.cpp").write_text(source)
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror", str(root / "test.cpp"), "-o", str(root / "test")], check=True)
    subprocess.run([str(root / "test")], check=True)
print("Cohort LFG login fence policy regression: PASS")
