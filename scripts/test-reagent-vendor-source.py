"""Exercise the actual spawn-based selector without a running realm."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / 'runtime/patches/mod-playerbots-reagent-vendor-source.patch').read_text()
start = patch.index('+// Actor-owned')
end = patch.index(' bool ChooseTravelTargetAction::SetReagentTarget', start)
helper = '\n'.join(line[1:] for line in patch[start:end].splitlines() if line.startswith('+'))
source = r'''
#include <cassert>
#include <cmath>
#include <memory>
#include <vector>
using uint32=unsigned;
using int32=int;
constexpr int INTERACTION_DISTANCE=5,UNIT_NPC_FLAG_VENDOR=128,REP_NEUTRAL=4;
struct CreatureData {uint32 id1,mapid;float posX,posY=0,posZ=0,orientation=0;};
std::vector<CreatureData const*> spawns;
struct Player {uint32 GetMapId(){return 571;}int GetFactionTemplateEntry(){return 1;}};
struct WorldPosition {
 uint32 map;float x;
 explicit WorldPosition(Player*):map(571),x(0){}
 WorldPosition(uint32 m,float a,float,float,float):map(m),x(a){}
 std::vector<CreatureData const*> getCreaturesNear(float r){assert(r==5000);return spawns;}
 float distance(WorldPosition* p){return std::abs(x-p->x);}
};
struct RpgTravelDestination {
 uint32 entry;WorldPosition* point=nullptr;
 RpgTravelDestination(uint32 e,int a,int b):entry(e){assert(a==5&&b==5);}
 void addPoint(WorldPosition* p){point=p;}
 virtual int32 getEntry(){return 0;} // Pinned native RPG base behavior.
 virtual ~RpgTravelDestination()=default;
};
struct Info {int npcflag=128;uint32 faction=4;};
struct Offer {uint32 item;};
struct Stock {std::vector<Offer const*> m_items;};
Info info;Offer vial{3371},herb{765};Stock stock{{&vial}};
bool hasInfo=true,hasStock=true,hasFaction=true;
struct ObjectMgr {
 Info* GetCreatureTemplate(uint32){return hasInfo?&info:nullptr;}
 Stock* GetNpcVendorItemList(uint32){return hasStock?&stock:nullptr;}
} manager;
auto* sObjectMgr=&manager;
struct Factions {uint32 const* LookupEntry(uint32){return hasFaction?&info.faction:nullptr;}} sFactionTemplateStore;
struct Unit {static int GetFactionReactionTo(int,uint32 const* f){return *f;}};
''' + helper + r'''
int main(){
 Player bot;CreatureData far{1,571,4000},near{2,571,100},otherMap{3,0,1},outside{4,571,6000};
 spawns={&far,&otherMap,&near,&outside};
 auto a=SelectAiMmoReagentVendor(&bot,3371);assert(a&&a->destination.entry==2);
 assert(a->destination.point==&a->point);
 RpgTravelDestination* native=&a->destination;assert(native->getEntry()==2);
 auto b=SelectAiMmoReagentVendor(&bot,3371);assert(b&&a!=b&&a->destination.point!=b->destination.point);
 // A different bot's destination remains valid after the first is released.
 a.reset();assert(b->point.x==100&&b->destination.point==&b->point);
 spawns={&outside,&otherMap};assert(!SelectAiMmoReagentVendor(&bot,3371));
 spawns={nullptr,&near};
 hasInfo=false;assert(!SelectAiMmoReagentVendor(&bot,3371));hasInfo=true;
 info.npcflag=0;assert(!SelectAiMmoReagentVendor(&bot,3371));info.npcflag=128;
 hasFaction=false;assert(!SelectAiMmoReagentVendor(&bot,3371));hasFaction=true;
 info.faction=3;assert(!SelectAiMmoReagentVendor(&bot,3371));info.faction=4;
 hasStock=false;assert(!SelectAiMmoReagentVendor(&bot,3371));hasStock=true;
 stock.m_items={nullptr,&herb};assert(!SelectAiMmoReagentVendor(&bot,3371));
 stock.m_items={nullptr,&vial};assert(SelectAiMmoReagentVendor(&bot,3371));
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-vendor-selector-') as directory:
    path = Path(directory)
    (path / 'test.cpp').write_text(source)
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-fsanitize=address,undefined',
                    str(path / 'test.cpp'), '-o', str(path / 'test')], check=True)
    subprocess.run([str(path / 'test')], check=True)
print('PASS native vendor selector: nearest same-map friendly stock, bounds, missing evidence and per-actor ownership')
