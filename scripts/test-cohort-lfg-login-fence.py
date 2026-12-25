"""Compile the combined party/LFG/cohort login-preservation policy against real native headers."""
from pathlib import Path
import subprocess
import tempfile

repo_root = Path(__file__).resolve().parents[1]
native_dir = repo_root / "runtime/native"
patch = repo_root / "runtime/patches/mod-playerbots-preserve-party-login.patch"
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
#include "AiMmoDungeonAuthority.h"
#include <vector>
#include <cassert>
using uint32 = unsigned;
using uint64 = unsigned long long;
struct Config { bool enabled=true; template<class T> T GetOption(const char*,bool){return enabled;} } cfg;
auto sConfigMgr=&cfg;
struct Guid { uint32 v; operator uint32() const { return v; } uint64 GetCounter() const { return v; } };
struct Cache { uint32 GetCharacterAccountIdByGuid(Guid guid){return guid.v;} } cache;
auto sCharacterCache=&cache;
struct BotConfig { bool IsInRandomAccountList(uint32 account){return (account>=100 && account<=104) || account==1 || account==2;} } sPlayerbotAIConfig;
namespace lfg { enum State { NONE,QUEUED,PROPOSAL,LFG_STATE_DUNGEON,LFG_STATE_FINISHED_DUNGEON }; }
struct Lfg { uint32 dungeon=7; lfg::State state=lfg::LFG_STATE_DUNGEON;
 uint32 GetDungeon(uint32){return dungeon;} lfg::State GetState(uint32){return state;} } manager;
auto sLFGMgr=&manager;
namespace AiMmoContinuousDuel {
 uint64_t nowMs=1000;
 uint64_t Now(){return nowMs;}
 bool Selected(uint32_t guid){return guid>=100 && guid<=104;}
}
namespace AiMmoDungeonAuthority {
 bool enabled=true;
 std::string boot="11111111-1111-4111-8111-111111111111";
 bool NativeDungeonEnabled(){return enabled;}
 std::string NativeBoot(){return boot;}
}
struct Bot {
 AiMmoSoulAuthority::Ledger soulChatAuthority;
 AiMmoDungeonAuthority::Ledger soulDungeon;
};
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
 // Persisted prior-boot LFG group containing a fixed-cohort member (idle soulDungeon) is fenced.
 assert(!validate(false,&bot,&g,{{{100}},{{1}}}));
 assert(!validate(false,&bot,&g,{{{1}},{{100}},{{2}}}));
 // Disabled native dungeon authority leaves LFG group intact.
 AiMmoDungeonAuthority::enabled=false;
 assert(validate(false,&bot,&g,{{{100}},{{1}}}));
 AiMmoDungeonAuthority::enabled=true;
 // Admitted current-boot native dungeon authority keeps LFG group intact until expiry.
 AiMmoDungeonAuthority::Request req;
 req.run="22222222-2222-4222-8222-222222222222";
 req.dispatch="33333333-3333-4333-8333-333333333333";
 req.boot=AiMmoDungeonAuthority::boot;
 req.body=100; req.dungeon=6; req.map=36; req.team=0; req.expires=5000;
 req.roster={{
  {100,2,bot.soulChatAuthority.Generation(),"44444444-4444-4444-8444-444444444440"},
  {101,4,1,"44444444-4444-4444-8444-444444444441"},
  {102,8,1,"44444444-4444-4444-8444-444444444442"},
  {103,8,1,"44444444-4444-4444-8444-444444444443"},
  {104,8,1,"44444444-4444-4444-8444-444444444444"}
 }};
 assert(bot.soulDungeon.Admit(req,1000,100,bot.soulChatAuthority.Generation(),AiMmoDungeonAuthority::boot,true,AiMmoContinuousDuel::Selected));
 assert(validate(false,&bot,&g,{{{100}},{{101}},{{102}},{{103}},{{104}}}));
 // Expired or mismatched boot fences again.
 AiMmoContinuousDuel::nowMs=5000;
 assert(!validate(false,&bot,&g,{{{100}},{{101}}}));
 // Preexisting human/master authorization remains untouched.
 assert(validate(true,&bot,&g,{{{100}},{{99}}}));
}
'''
with tempfile.TemporaryDirectory(prefix="aimmo-cohort-lfg-fence-") as directory:
    root = Path(directory)
    (root / "test.cpp").write_text(source)
    subprocess.run([
        "c++", "-std=c++17", "-Wall", "-Wextra", "-Werror",
        "-I", str(native_dir),
        str(root / "test.cpp"), "-o", str(root / "test")
    ], check=True)
    subprocess.run([str(root / "test")], check=True)
print("Cohort LFG login fence policy regression: PASS")
