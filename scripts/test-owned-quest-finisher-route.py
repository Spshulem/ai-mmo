"""Execute the production native finisher selection against native-shaped facts."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / 'runtime/patches/mod-playerbots-owned-quest-finisher-route.patch').read_text()
added = '\n'.join(line[1:] for line in patch.splitlines() if line.startswith('+') and not line.startswith('+++'))
block = added[added.index('    // Owned reward routes'):added.index('    // Spawn knowledge')]
source = r'''
#include <cassert>
#include <cmath>
#include <cstdint>
#include <map>
#include <string>
#include <vector>
using uint32=uint32_t;
struct Spawn {uint32 id1,id,mapid,phaseMask;float posX,posY,posZ;};
std::vector<Spawn const*> creatures,objects;
struct Bot;
struct WorldPosition {
 uint32 map=0;float x=0,y=0,z=0;bool valid=false;
 WorldPosition()=default;explicit WorldPosition(Bot*){}
 WorldPosition(uint32 m,float a,float b,float c):map(m),x(a),y(b),z(c),valid(true){}
 bool operator!=(WorldPosition const& other)const{return valid!=other.valid;}
 auto getCreaturesNear(float radius){assert(radius==1500);return creatures;}
 auto getGameObjectsNear(float radius){assert(radius==1500);return objects;}
};
struct Bot {uint32 GetMapId(){return 1;}uint32 GetPhaseMask(){return 1;}
 int GetFactionTemplateEntry(){return 0;}
 float GetDistance(WorldPosition p){return std::sqrt(p.x*p.x+p.y*p.y+p.z*p.z);}} actor;
struct Info {int faction=0;};
struct Manager {
 std::multimap<uint32,uint32> creatureRelations{{1,45},{2,99},{3,45},{4,45}},objectRelations{{10,45},{11,99}};
 std::map<uint32,Info> infos{{1,{0}},{2,{0}},{3,{-1}},{4,{0}}};
 Info const* GetCreatureTemplate(uint32 id){auto i=infos.find(id);return i==infos.end()?nullptr:&i->second;}
 auto GetCreatureQuestInvolvedRelationBounds(uint32 id){return creatureRelations.equal_range(id);}
 auto GetGOQuestInvolvedRelationBounds(uint32 id){return objectRelations.equal_range(id);}
} manager;
auto* sObjectMgr=&manager;
struct Factions {int const* LookupEntry(int value){static int faction;faction=value;return &faction;}} sFactionTemplateStore;
constexpr int REP_NEUTRAL=0;
struct Unit {static int GetFactionReactionTo(int,int const* faction){return *faction;}};
bool allowed=true;
bool SoulQuestRewardAllowed(uint32 id){assert(id==45);return allowed;}
struct Data {int objectiveIdx=0;std::string commitmentId="approved";};
WorldPosition run(Data data={}){auto* bot=&actor;uint32 questId=45;
BLOCK
return nativeRewardPosition;}
int main(){
 Spawn cave{1,0,1,1,30,0,-25},upperFloor{4,0,1,1,40,0,80},wrongQuest{2,0,1,1,1,0,0};
 Spawn hostile{3,0,1,1,2,0,0},missing{999,0,1,1,1,0,0},phase{1,0,1,2,1,0,0},map{1,0,2,1,1,0,0};
 Spawn far{1,0,1,1,1501,0,0},object{0,10,1,1,10,0,-10},otherObject{0,11,1,1,1,0,0};
 creatures={nullptr,&phase,&map,&wrongQuest,&hostile,&missing,&far,&upperFloor,&cave};
 auto p=run();assert(p.valid&&p.z==-25&&p.x==30); // Not roof-projected or random POI.
 objects={nullptr,&otherObject,&object};p=run();assert(p.valid&&p.z==-10&&p.x==10);
 allowed=false;assert(!run().valid);allowed=true;
 Data unowned;unowned.commitmentId="";assert(!run(unowned).valid);
 Data travelling;travelling.objectiveIdx=-1;assert(!run(travelling).valid); // Keep committed route.
 creatures={&wrongQuest,&hostile,&missing,&phase,&map,&far};objects={&otherObject};assert(!run().valid);
 // Relation identity, not coincident NPC/object entry numbers, selects the finisher.
 creatures={&cave};objects.clear();manager.creatureRelations.clear();assert(!run().valid);
}
'''.replace('BLOCK', block)
with tempfile.TemporaryDirectory(prefix='ai-mmo-finisher-route-') as temporary:
    directory = Path(temporary)
    (directory / 'test.cpp').write_text(source)
    subprocess.run(['c++','-std=c++17','-Wall','-Wextra','-Werror',str(directory/'test.cpp'),'-o',str(directory/'test')],check=True)
    subprocess.run([str(directory/'test')],check=True)
assert 'if (nativeRewardPosition != WorldPosition())' in patch
assert 'data.pos = nativeRewardPosition;' in patch
assert 'GetQuestPOIPosAndObjectiveIdx(questId, poiInfo, true)' in patch
print('PASS: exact quest finishers preserve altitude, phase, map, faction, scope and existing routes')
