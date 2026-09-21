"""Compile the actual spawn-selection fragment; this is not pathfinding proof."""
from pathlib import Path
import subprocess
import tempfile
root = Path(__file__).resolve().parents[1]
patch = (root / 'runtime/patches/mod-playerbots-owned-quest-spawn.patch').read_text()
fragment = '\n'.join(line[1:] for line in patch.splitlines() if line.startswith('+') and not line.startswith('+++'))
upgrade = (root / 'runtime/patches/mod-playerbots-owned-quest-nonkill.patch').read_text()
# Apply each real upgrade hunk to the extracted native fragment. Do not test a
# separately reimplemented selector that can drift from the installed code.
for hunk in upgrade.split('@@')[2::2]:
    lines = hunk.splitlines()[1:]
    before = '\n'.join(line[1:] for line in lines if line.startswith((' ', '-')))
    after = '\n'.join(line[1:] for line in lines if line.startswith((' ', '+')))
    assert before and before in fragment
    fragment = fragment.replace(before, after, 1)
source = r'''
#include <cassert>
#include <cmath>
#include <cstdint>
#include <map>
#include <string>
#include <vector>
using uint32=uint32_t;using int32=int32_t;
constexpr int QUEST_OBJECTIVES_COUNT=4;
struct Spawn{uint32 phaseMask=1,mapid=0;float posX=1,posY=1,posZ=90;};
std::vector<Spawn const*> spawns;
struct Bot;
struct WorldPosition{uint32 map=0;float x=0,y=0,z=0;
 WorldPosition()=default;WorldPosition(uint32 m,float a,float b,float c):map(m),x(a),y(b),z(c){}
 explicit WorldPosition(Bot*){}
 bool operator==(WorldPosition const& b)const{return map==b.map&&x==b.x&&y==b.y&&z==b.z;}
 auto getCreaturesNear(float radius,uint32 entry){assert(radius==1500&&entry==80);return spawns;}};
struct Status{uint32 CreatureOrGOCount[4]{};};
struct Bot{std::map<int,Status> status{{21,{}}};uint32 GetPhaseMask(){return 1;}
 auto const& getQuestStatusMap(){return status;}
 float GetDistance(WorldPosition const& p){return std::sqrt(p.x*p.x+p.y*p.y+p.z*p.z);}};
struct Quest{int RequiredNpcOrGo[4]{80};uint32 RequiredNpcOrGoCount[4]{8};};
struct Manager{Quest quest;Quest const* GetQuestTemplate(int){return &quest;}} manager;
auto* sObjectMgr=&manager;
struct Data{WorldPosition pos;std::string commitmentId="owned";int objectiveIdx=-1;uint32 lastReachPOI=9;};
struct AI{struct {bool idle=false;void ChangeToIdle(){idle=true;}}rpgInfo;};
bool select(Bot* bot,AI* botAI,Data& data){uint32 questId=21;
''' + fragment + r'''
return true;
}
int main(){
 Bot bot;AI ai;Data data;Spawn cave,surface;surface.posZ=152;
 spawns={&surface,&cave};assert(select(&bot,&ai,data));
 assert(data.pos.z==90&&data.objectiveIdx==0&&data.lastReachPOI==0);
 data={};cave.phaseMask=2;surface.phaseMask=2;assert(!select(&bot,&ai,data)&&ai.rpgInfo.idle);
 data={};data.commitmentId="";assert(select(&bot,&ai,data)&&data.pos==WorldPosition());
 data={};ai.rpgInfo.idle=false;bot.status[21].CreatureOrGOCount[0]=8;
 assert(select(&bot,&ai,data)&&!ai.rpgInfo.idle&&data.pos==WorldPosition());
 // A collection-only quest, or an object objective, is not an absent kill spawn.
 bot.status[21].CreatureOrGOCount[0]=0;manager.quest.RequiredNpcOrGo[0]=0;
 data={};assert(select(&bot,&ai,data)&&!ai.rpgInfo.idle&&data.pos==WorldPosition());
 manager.quest.RequiredNpcOrGo[0]=-80;
 data={};assert(select(&bot,&ai,data)&&!ai.rpgInfo.idle&&data.pos==WorldPosition());
 data={};data.pos=WorldPosition(0,1,1,91);assert(select(&bot,&ai,data)&&data.pos.z==91);
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-spawn-test-') as directory:
    path = Path(directory)
    (path / 'test.cpp').write_text(source)
    subprocess.run(['c++','-std=c++17','-Wall','-Wextra','-Werror',str(path/'test.cpp'),'-o',str(path/'test')],check=True)
    subprocess.run([str(path/'test')],check=True)
print('Owned quest spawn: native altitude, phase, credit and ownership checks PASS')
