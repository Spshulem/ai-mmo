"""Execute the production collection-routing block against native-shaped data."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / 'runtime/patches/mod-playerbots-owned-quest-collection-route.patch').read_text()
added = '\n'.join(line[1:] for line in patch.splitlines() if line.startswith('+') and not line.startswith('+++'))
block = added[added.index('    // Owned collection'):]
with tempfile.TemporaryDirectory(prefix='ai-mmo-collection-patch-') as temporary:
    target = Path(temporary) / 'src/Ai/World/Rpg/Action/NewRpgAction.cpp'
    target.parent.mkdir(parents=True)
    target.write_text(block + '\n    // An attributed kill objective needs a real spawn altitude. Projecting a\n')
    subprocess.run(['git', 'apply', str(root / 'runtime/patches/mod-playerbots-owned-quest-creature-collection-route.patch')],
                   cwd=temporary, check=True)
    block = target.read_text().split('    // An attributed kill objective')[0]
source = r'''
#include "AiMmoOwnedQuestTarget.h"
#include <cassert>
#include <cmath>
#include <map>
#include <string>
#include <vector>
using uint32=uint32_t;
struct Drop {uint32 itemid,reference;};
struct Loot {std::vector<Drop const*> Entries;};
Drop first{100,0},second{101,0},other{102,0},reference{100,77};
Loot firstLoot{{&first}},secondLoot{{&second}},otherLoot{{&other}},referenceLoot{{&reference}};
struct Spawn {uint32 id,mapid,phaseMask;float posX,posY,posZ;uint32 id1=1;};
std::vector<Spawn const*> spawns,creatures;
struct Bot;
struct WorldPosition {
 uint32 map=0;float x=0,y=0,z=0;bool valid=false;
 WorldPosition()=default; explicit WorldPosition(Bot*){}
 WorldPosition(uint32 m,float a,float b,float c):map(m),x(a),y(b),z(c),valid(true){}
 bool operator==(WorldPosition const& b)const{return valid==b.valid;}
 auto getGameObjectsNear(float radius){assert(radius==1500);return spawns;}
 auto getCreaturesNear(float radius){assert(radius==1500);return creatures;}
};
struct Quest {int RequiredNpcOrGo[4]{};uint32 RequiredItemId[6]{100,101},RequiredItemCount[6]{1,1};} quest;
struct Status {uint32 ItemCount[6]{};};
struct Bot {
 std::map<uint32,Status> statuses{{5,{}}};
 auto& getQuestStatusMap(){return statuses;} uint32 GetMapId(){return 1;}uint32 GetPhaseMask(){return 1;}
 float GetDistance(WorldPosition p){return std::sqrt(p.x*p.x+p.y*p.y+p.z*p.z);}
} actor;
struct Manager {Quest const* GetQuestTemplate(uint32 id){assert(id==5);return &quest;}} manager;
auto* sObjectMgr=&manager;
enum class HighGuid {GameObject,Unit};
struct ObjectGuid {template<HighGuid>static uint32 Create(uint32 entry,uint32 counter){assert(counter==1);return entry;}};
constexpr int LOOT_CORPSE=1;
struct DropMapValue {
 static Loot const* GetLootTemplate(uint32 entry,int kind){assert(kind==LOOT_CORPSE);
  return entry==1?&firstLoot:entry==2?&secondLoot:entry==3?&otherLoot:entry==4?&referenceLoot:nullptr;}
};
struct Data {WorldPosition pos;std::string commitmentId="approved";int objectiveIdx=-1;uint32 lastReachPOI=9;};
Data run(Data data={}) {auto* bot=&actor;uint32 questId=5;
BLOCK
return data;}
int main(){
 Spawn cave{1,1,1,30,0,-20},far{1,1,1,1600,0,0},wrongPhase{1,1,2,1,0,0},wrongMap{1,2,1,1,0,0};
 Spawn unrelated{3,1,1,1,0,0},ref{4,1,1,1,0,0},missing{5,1,1,1,0,0},next{2,1,1,50,0,-10};
 spawns={&wrongPhase,&wrongMap,&unrelated,&ref,&missing,&far,&cave,&next};
 auto a=run();assert(a.pos.valid&&a.pos.z==-20&&a.pos.x==30&&a.objectiveIdx==4&&a.lastReachPOI==0);
 actor.statuses[5].ItemCount[0]=1;a=run();assert(a.objectiveIdx==5&&a.pos.z==-10);
 actor.statuses[5].ItemCount[1]=1;assert(!run().pos.valid); // Completed objectives grant no route.
 actor.statuses[5]={};Data unowned;unowned.commitmentId="";assert(!run(unowned).pos.valid);
 Data existing;existing.pos=WorldPosition(1,7,8,9);assert(run(existing).pos.x==7);
 spawns={nullptr,&far,&wrongPhase,&wrongMap,&unrelated,&ref,&missing};assert(!run().pos.valid);
 creatures={nullptr,&far,&wrongPhase,&wrongMap};assert(!run().pos.valid);
 Spawn creatureCave{99,1,1,20,0,-15,1},creatureNext{99,1,1,45,0,-5,2};
 Spawn creatureOther{99,1,1,1,0,0,3},creatureReference{99,1,1,1,0,0,4};
 creatures={&creatureOther,&creatureReference,&creatureCave,&creatureNext};
 a=run();assert(a.pos.x==20&&a.pos.z==-15&&a.objectiveIdx==4&&a.lastReachPOI==0);
 spawns={&cave};a=run();assert(a.pos.x==20); // Nearer creature wins over a gameobject.
 Spawn nearObject{1,1,1,10,0,-2};spawns={&nearObject};a=run();assert(a.pos.x==10);
 actor.statuses[5].ItemCount[0]=1;a=run();assert(a.objectiveIdx==5&&a.pos.z==-5);
 actor.statuses[5].ItemCount[1]=1;assert(!run().pos.valid);
 actor.statuses[5]={};assert(!run(unowned).pos.valid);assert(run(existing).pos.x==7);
}
'''.replace('BLOCK', block)
with tempfile.TemporaryDirectory(prefix='ai-mmo-collection-route-') as temporary:
    directory = Path(temporary)
    (directory / 'test.cpp').write_text(source)
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-I', str(root / 'runtime/native'),
                    str(directory / 'test.cpp'), '-o', str(directory / 'test')], check=True)
    subprocess.run([str(directory / 'test')], check=True)
print('PASS: collection routing retains native altitude, phase, map and exact unfinished item scope')
