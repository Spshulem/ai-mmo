"""Compile the actual patch fragments; synthetic counters, not gameplay proof."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / "runtime/patches/mod-playerbots-quest-progress-window.patch").read_text()

def fragment(marker):
    block = next(part for part in patch.split("@@") if marker in part)
    return "\n".join(line[1:] for line in block.splitlines()
                     if line.startswith(("+", " ")) and not line.startswith("+++"))

arrival = fragment("Historical credit") + "\n    }"
check = fragment("hasProgression")
source = r'''
#include <cassert>
#include <cstdint>
#include <map>
using uint32=uint32_t; using int32=int32_t;
constexpr int QUEST_OBJECTIVES_COUNT=4, QUEST_ITEM_OBJECTIVES_COUNT=6;
struct Status { uint32 CreatureOrGOCount[4]{}, ItemCount[6]{}; };
struct Quest { uint32 RequiredNpcOrGoCount[4]{1,1,1,1}, RequiredItemCount[6]{1,1,1,1,1,1}; };
struct Bot { std::map<int,Status> statuses{{1,{}}}; auto const& getQuestStatusMap(){return statuses;} };
struct Data { uint32 lastReachPOI=0,creditAtArrival=0; int32 objectiveIdx=0; };
uint32 getMSTime(){return 100;}
bool arrive(Data& data,Bot* bot,int questId){
''' + arrival + r'''
return false;
}
bool progressed(Data& data,Status const& q_status,Quest const* quest){
bool hasProgression=false; int32 currentObjective=data.objectiveIdx;
''' + check + r'''
return hasProgression;
}
int main(){
 Bot bot; Quest quest; auto& s=bot.statuses.at(1);
 for(int objective=0;objective<10;++objective){
   auto& count=objective<4?s.CreatureOrGOCount[objective]:s.ItemCount[objective-4];
   Data d; d.objectiveIdx=objective; count=2;
   assert(arrive(d,&bot,1)); assert(d.creditAtArrival==2);
   assert(!progressed(d,s,&quest)); // Existing credit is not new work.
   count=3; assert(progressed(d,s,&quest));
   d.lastReachPOI=0; assert(arrive(d,&bot,1));
   assert(d.creditAtArrival==3 && !progressed(d,s,&quest)); // Revisit resets.
   count=1; assert(!progressed(d,s,&quest)); // Loss is not progress.
   count=0; d.lastReachPOI=0; arrive(d,&bot,1);
   assert(!progressed(d,s,&quest)); count=1; assert(progressed(d,s,&quest));
 }
 for(int invalid:{-1,10,100}){Data d;d.objectiveIdx=invalid;arrive(d,&bot,1);assert(!progressed(d,s,&quest));}
}
'''
with tempfile.TemporaryDirectory(prefix="aimmo-quest-progress-") as directory:
    path = Path(directory)
    (path / "test.cpp").write_text(source)
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror",
                    "-fsanitize=undefined,address", str(path / "test.cpp"), "-o", str(path / "test")], check=True)
    subprocess.run([str(path / "test")], check=True)
print("Native quest progress window: existing credit, increases, decreases, revisits and index bounds PASS")
