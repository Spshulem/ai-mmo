"""Compile the trial's exact patch fragments; no realm or credentials required."""
from pathlib import Path
import os
import subprocess
import tempfile

patch = (Path(__file__).resolve().parents[1] /
         "runtime/patches/mod-playerbots-bot-party-leader.patch").read_text()
hunks = patch.split("@@")

def fragment(marker):
    block = next(block for block in hunks if marker in block)
    return "\n".join(line[1:] for line in block.splitlines()
                     if line.startswith(("+", " ")) and not line.startswith("+++"))

fallback = fragment("One operator-selected").split("    // One operator-selected")[1]
fallback = "    // One operator-selected" + fallback.split("bool PlayerbotAI::HasRealPlayerMaster")[0]
revalidate = fragment("Revalidate only").split("    // Revalidate only")[1]
revalidate = "    // Revalidate only" + revalidate.split("    Group* group")[0]
assign = fragment("the only synthetic").split("        Player* newMaster")[1]
assign = "        Player* newMaster" + assign.split("            if (!bot->InBattleground())")[0]

source = r'''
#include <cassert>
#include <cstdlib>
#include <string>
#include <vector>
using uint32 = unsigned;
constexpr int BOT_STATE_NON_COMBAT = 0;
struct AI { bool real=false; bool IsRealPlayer(){ return real; } };
struct Guid { unsigned id; unsigned GetCounter(){return id;} };
struct Player {
 unsigned id; AI* ai; bool world=true,alive=true,bg=false;
 bool IsInWorld(){return world;} bool IsAlive(){return alive;}
 bool InBattleground(){return bg;} Guid GetGUID(){return {id};}
};
#define GET_PLAYERBOT_AI(p) ((p) ? (p)->ai : nullptr)
struct GroupReference {
 Player* player; GroupReference* following=nullptr;
 Player* GetSource(){return player;} GroupReference* next(){return following;}
};
struct Group {
 int kind=0; unsigned count=2; GroupReference* first;
 bool isRaidGroup(){return kind==1;} bool isLFGGroup(){return kind==2;}
 bool isBGGroup(){return kind==3;} bool isBFGroup(){return kind==4;}
 unsigned GetMembersCount(){return count;} GroupReference* GetFirstMember(){return first;}
};
Player* select(Player* bot, Group* group, Player* groupLeader) {
 if (!group) return nullptr;
 AI* leaderBotAI=GET_PLAYERBOT_AI(groupLeader);
 if (!leaderBotAI || leaderBotAI->IsRealPlayer()) return groupLeader;
 for(auto* r=group->first;r;r=r->next()) {
  auto* p=r->player;
  if(p && p!=bot && p->world && (!p->ai || p->ai->real) && !bot->bg) return p;
 }
''' + fallback + r'''
struct Driver {
 Player* bot; Player* leader; Group* group; Player* master=nullptr;
 bool trialBotPartyMaster=false; int resets=0,unfollows=0;
 Player* FindNewMaster(){return select(bot,group,leader);}
 void SetMaster(Player* p){master=p;trialBotPartyMaster=false;}
 void ResetStrategies(){++resets;}
 void ChangeStrategy(const char*,int){++unfollows;}
 void update(){
''' + revalidate + r'''
 if (!group) return;
 auto* masterAI=GET_PLAYERBOT_AI(master);
 if (!master || (masterAI && !masterAI->real)) {
  auto* botAI=this;
''' + assign + r'''
  }
 }
 }
};
int main(int argc,char**) {
 AI synthetic,humanAI; humanAI.real=true;
 Player leader{7,&synthetic}, follower{8,&synthetic}, human{9,nullptr};
 GroupReference second{&follower},first{&leader,&second}; Group g{0,2,&first};
 if(argc>1){assert(select(&follower,&g,&leader)==nullptr);return 0;}
 assert(select(&follower,&g,&leader)==&leader);
 assert(select(&leader,&g,&leader)==nullptr);
 for(int k=1;k<=4;++k){g.kind=k;assert(!select(&follower,&g,&leader));}g.kind=0;
 for(unsigned n: {1u,6u,3u}){g.count=n;assert(!select(&follower,&g,&leader));}g.count=2;
 leader.alive=false;assert(!select(&follower,&g,&leader));leader.alive=true;
 leader.world=false;assert(!select(&follower,&g,&leader));leader.world=true;
 follower.world=false;assert(!select(&follower,&g,&leader));follower.world=true;
 follower.bg=true;assert(!select(&follower,&g,&leader));follower.bg=false;
 first.player=nullptr;assert(!select(&follower,&g,&leader));first.player=&leader;
 GroupReference third{&human};second.following=&third;g.count=3;
 assert(select(&follower,&g,&leader)==&human);second.following=nullptr;g.count=2;
 Driver d{&follower,&leader,&g};d.update();assert(d.master==&leader && d.resets==1);
 for(int i=0;i<100;++i)d.update();assert(d.resets==1);
 leader.alive=false;d.update();assert(!d.master && d.resets==2 && d.unfollows==1);
 leader.alive=true;d.update();assert(d.master==&leader && d.resets==3);
 d.group=nullptr;d.update();assert(!d.master && d.resets==4);
 d.group=&g;d.SetMaster(&human);d.update();assert(d.master==&human && d.resets==4);
 d.SetMaster(&leader);assert(!d.trialBotPartyMaster);
}
'''
with tempfile.TemporaryDirectory(prefix="aimmo-party-leader-") as directory:
    root = Path(directory)
    (root / "test.cpp").write_text(source)
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror",
                    str(root / "test.cpp"), "-o", str(root / "test")], check=True)
    for value in (None, "", "007", "8", "invalid", "7"):
        env = dict(os.environ)
        env.pop("AI_MMO_BOT_PARTY_LEADER_GUID", None)
        if value is not None:
            env["AI_MMO_BOT_PARTY_LEADER_GUID"] = value
        subprocess.run([str(root / "test")] + ([] if value == "7" else ["off"]),
                       env=env, check=True)
print("Bot-only party leader policy and lifecycle regression: PASS")
