"""Compile the exact delegated-leader policy block from the runtime patch."""

from pathlib import Path
import subprocess
import tempfile


patch = (Path(__file__).resolve().parents[1] /
         "runtime/patches/mod-playerbots-delegated-dungeon-leader.patch").read_text()
start = patch.index("+    // A real player can deliberately hand native party leadership")
end = patch.index("+    bool IsRandomBot", start)
policy = "\n".join(line[1:] for line in patch[start:end].splitlines()
                   if line.startswith("+"))
# Compile the installed policy, including the exact ordered upgrade hunks. The
# include hunk belongs outside the policy block; every other hunk must match.
for patch_name in (
    "mod-playerbots-lfg-tank-anchor.patch",
    "mod-playerbots-lfg-tank-movement.patch",
    "mod-playerbots-lfg-masterless-tank-movement.patch",
):
    upgrade = (Path(__file__).resolve().parents[1] /
               f"runtime/patches/{patch_name}").read_text()
    for hunk in upgrade.split("@@")[2::2]:
        lines = hunk.splitlines()[1:]
        old = "\n".join(line[1:] for line in lines if line.startswith((" ", "-")))
        new = "\n".join(line[1:] for line in lines if line.startswith((" ", "+")))
        if '#include' in old:
            continue
        assert old and policy.count(old) == 1, f"{patch_name} drifted from delegated policy"
        policy = policy.replace(old, new, 1)

source = r'''
#include <cassert>
#include <vector>
#include <cstdlib>
#include <string>
#include "AiMmoDungeonFormation.h"
using uint32 = unsigned;
constexpr int BOT_STATE_NON_COMBAT = 0;
struct PlayerbotAI { bool real=false; bool IsRealPlayer(){return real;} bool HasRealPlayerMaster(){return false;} };
struct Map { bool dungeon=true; bool IsDungeon(){return dungeon;} };
struct Guid { unsigned id; unsigned GetCounter(){return id;} };
struct Player {
 unsigned id,map=1,instance=7; PlayerbotAI* ai=nullptr; Map* worldMap=nullptr;
 bool world=true,alive=true,bg=false,random=true,tankRole=false;
 bool IsInWorld(){return world;} bool IsAlive(){return alive;}
 bool InBattleground(){return bg;} unsigned GetMapId(){return map;}
 unsigned GetInstanceId(){return instance;} Map* GetMap(){return worldMap;}
 Guid GetGUID(){return {id};}
 unsigned GetPhaseMask(){return 1;}
};
#define GET_PLAYERBOT_AI(p) ((p) ? (p)->ai : nullptr)
struct GroupReference {
 Player* player; GroupReference* following=nullptr;
 Player* GetSource(){return player;} GroupReference* next(){return following;}
};
struct Group {
 Player* leader; GroupReference* first; unsigned count=5; int kind=0;
 bool isRaidGroup(){return kind==1;} bool isBGGroup(){return kind==2;}
 bool isBFGroup(){return kind==3;} unsigned GetMembersCount(){return count;}
 bool isLFGGroup(){return kind==4;}
 Guid GetLeaderGUID(){return leader->GetGUID();}
 GroupReference* GetFirstMember(){return first;}
};
Player* located[64]{};
namespace ObjectAccessor { Player* FindPlayer(Guid guid){return located[guid.id];} }
struct RandomMgr { bool IsRandomBot(Player* p){return p && p->random;} } sRandomPlayerbotMgr;
struct Driver {
 Player* bot; Player* master; Group* group; bool delegatedBotPartyMaster=false;
 int resets=0,follows=0,unfollows=0,grinds=0,ordinary=0; bool grind=false;
 void SetMaster(Player* p){master=p;delegatedBotPartyMaster=false;}
 void ResetStrategies(){++resets;}
 bool IsTank(Player* p){return p->tankRole;}
 bool HasStrategy(const char* value,int){return std::string(value)=="grind"&&grind;}
 void ChangeStrategy(const char* value,int){
  if(std::string(value)=="+grind"){++grinds;grind=true;}
  else value[0]=='+'?++follows:++unfollows;
 }
 void update(){
''' + policy + r'''
 bool IsRandomBot=false;(void)IsRandomBot;++ordinary;
 }
};
int main(){
 PlayerbotAI humanAI{true},botAI{false};Map dungeon{true},world{false};
 Player human{1,1,7,&humanAI,&dungeon},tank{2,1,7,&botAI,&dungeon};
 Player heal{3,1,7,&botAI,&dungeon},dps1{4,1,7,&botAI,&dungeon},dps2{5,1,7,&botAI,&dungeon};
 located[1]=&human;located[2]=&tank;located[3]=&heal;located[4]=&dps1;located[5]=&dps2;
 GroupReference r5{&dps2},r4{&dps1,&r5},r3{&heal,&r4},r2{&tank,&r3},r1{&human,&r2};
 Group group{&tank,&r1};
 Driver follower{&heal,&human,&group};follower.update();
 assert(follower.master==&tank&&follower.delegatedBotPartyMaster&&follower.follows==1&&follower.ordinary==0);
 follower.update();assert(follower.resets==1&&follower.follows==1);
 Driver leader{&tank,&human,&group};leader.update();
 assert(!leader.master&&!leader.delegatedBotPartyMaster&&leader.unfollows==1&&leader.ordinary==0);
 dps2.instance=8;follower.update();
 assert(!follower.master&&!follower.delegatedBotPartyMaster&&follower.unfollows==1&&follower.ordinary==1);
 dps2.instance=7;tank.worldMap=&world;follower.bot=&tank;follower.master=&human;follower.update();
 assert(follower.master==&human&&follower.ordinary==2);
 tank.worldMap=&dungeon;group.kind=1;follower.update();assert(follower.ordinary==3);
 group.kind=0;human.ai=&botAI;follower.update();assert(follower.ordinary==4);
 // A bot-only LFG tank anchors the party even when the formal leader is DPS.
 group.kind=4;group.leader=&dps1;tank.tankRole=true;
 setenv("AI_MMO_ALLOW_BOT_ONLY_LFG","1",1);
 Driver botFollower{&heal,nullptr,&group};botFollower.update();
 assert(botFollower.master==&tank&&botFollower.delegatedBotPartyMaster);
 Driver botTank{&tank,&dps1,&group};botTank.update();
 assert(!botTank.master&&botTank.unfollows==1&&botTank.grinds==1&&botTank.ordinary==0);
// A selected tank that was already masterless must acquire grind as well.
Driver masterlessTank{&tank,nullptr,&group};masterlessTank.update();
assert(!masterlessTank.master&&masterlessTank.unfollows==0&&masterlessTank.grinds==1);
masterlessTank.update();assert(masterlessTank.grinds==1);
 assert(group.leader==&dps1); // Movement anchor never takes native group ownership.
 dps2.instance=8;botFollower.update();assert(!botFollower.master);dps2.instance=7;
 unsetenv("AI_MMO_ALLOW_BOT_ONLY_LFG");botFollower.update();assert(!botFollower.master);
}
'''

with tempfile.TemporaryDirectory(prefix="aimmo-delegated-leader-") as directory:
    root = Path(directory)
    (root / "test.cpp").write_text(source)
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror",
                    "-I", str(Path(__file__).resolve().parents[1] / "runtime/native"),
                    str(root / "test.cpp"), "-o", str(root / "test")], check=True)
    subprocess.run([str(root / "test")], check=True)

print("Delegated dungeon leader policy regression: PASS")
