"""Exercise the actual auction travel driver with native-shaped fixture bodies."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
fixture = r'''
#include <cassert>
#include <cmath>
#include <list>
#include <variant>
#include <vector>
#include "AiMmoAuctionTravel.h"
using uint32=unsigned;
namespace G3D { struct Vector3 { float x=100,y=0,z=0; }; }
constexpr int UNIT_NPC_FLAG_AUCTIONEER=128,GAMEOBJECT_TYPE_MAILBOX=19,REP_NEUTRAL=4,FORCED_MOVEMENT_NONE=0;
struct CreatureData {unsigned spawnId=9,id1=10,mapid=0,phaseMask=1;float posX=100,posY=0,posZ=0;};
struct GameObjectData {unsigned spawnId=19,id=20,mapid=0,phaseMask=1;float posX=80,posY=0,posZ=0;};
struct Template {unsigned npcflag=128,faction=1;};
struct GoTemplate {unsigned type=GAMEOBJECT_TYPE_MAILBOX;};
struct Manager {CreatureData spawn;Template info;GameObjectData boxSpawn;GoTemplate boxInfo;
 const CreatureData* GetCreatureData(unsigned id){return id==9?&spawn:nullptr;}
 const Template* GetCreatureTemplate(unsigned id){return id==10?&info:nullptr;}
 const GameObjectData* GetGameObjectData(unsigned id){return id==19?&boxSpawn:nullptr;}
 const GoTemplate* GetGameObjectTemplate(unsigned id){return id==20?&boxInfo:nullptr;}
} manager;
auto* sObjectMgr=&manager;
struct Factions {int value=1;int* LookupEntry(unsigned){return &value;}} sFactionTemplateStore;
struct Unit {static inline int reaction=REP_NEUTRAL;static int GetFactionReactionTo(const int*,const int*){return reaction;}};
struct Config {bool enabled=true;template<class T>T GetOption(const char*,bool){return enabled;}} config;
auto* sConfigMgr=&config;
struct Guid {unsigned value=55;unsigned GetCounter()const{return value;}};
struct Creature {unsigned spawn=9;unsigned GetSpawnId(){return spawn;}Guid GetGUID(){return {};}} npc;
struct GameObject {unsigned spawn=19;unsigned GetSpawnId(){return spawn;}Guid GetGUID(){return {77};}} mailbox;
struct Map {bool dungeon=false;bool IsDungeon(){return dungeon;}};
struct Epoch {uint64_t value=7;uint64_t Generation(){return value;}};
struct Motion {unsigned moves=0,clears=0;void Clear(){++clears;}
 void MovePoint(unsigned,float,float,float,int,float,float,bool path,bool force){assert(path&&!force);++moves;}};
struct Player {
 unsigned map=0,phase=1,instance=0;float x=0,y=0,z=0;bool moving=false,teleport=false,casting=false,flying=false,interact=true;
 Map area;Epoch soulChatAuthority;Motion motion;std::list<Creature*> nearby;std::list<GameObject*> nearbyBoxes;
 unsigned GetMapId(){return map;}unsigned GetPhaseMask(){return phase;}unsigned GetInstanceId(){return instance;}
 Map* GetMap(){return &area;}bool IsBeingTeleported(){return teleport;}bool IsNonMeleeSpellCast(bool){return casting;}
 bool IsFlying(){return flying;}int* GetFactionTemplateEntry(){return &sFactionTemplateStore.value;}
 float GetDistance(float a,float b,float c){return std::sqrt((x-a)*(x-a)+(y-b)*(y-b)+(z-c)*(z-c));}
 float GetPositionX(){return x;}float GetPositionY(){return y;}float GetPositionZ(){return z;}
 void GetCreatureListWithEntryInGrid(std::list<Creature*>& result,unsigned,float){result=nearby;}
 void GetGameObjectListWithEntryInGrid(std::list<GameObject*>& result,unsigned,float){result=nearbyBoxes;}
 Creature* GetNPCIfCanInteractWith(Guid,int){return interact?&npc:nullptr;}
 GameObject* GetGameObjectIfCanInteractWith(Guid,int){return interact?&mailbox:nullptr;}
 void StopMoving(){moving=false;}Motion* GetMotionMaster(){return &motion;}bool isMoving(){return moving;}
};
namespace NewRpgInfo {struct DoQuest {std::string commitmentId;};}
struct PlayerbotAI {Player p;AiMmoAuctionTravel::Lease auctionTravel;bool safe=true;
 struct {bool active=false;bool Active(){return active;}} instanceExit;
 struct {std::variant<int,NewRpgInfo::DoQuest> data;} rpgInfo;
 Player* GetBot(){return &p;}};
struct WorldPosition {explicit WorldPosition(Player*){}
 auto getCreaturesNear(float){return std::vector<const CreatureData*>{&manager.spawn};}
 auto getGameObjectsNear(float){return std::vector<const GameObjectData*>{&manager.boxSpawn};}};
namespace AiMmoInstanceExit {inline uint64_t Now(){return 100000;}inline bool Safe(PlayerbotAI* ai){return ai->safe;}
 inline bool ready=true;inline bool LoadReady(){return ready;}}
constexpr int PATHFIND_NORMAL=1,PATHFIND_SHORTCUT=2,PATHFIND_INCOMPLETE=4,PATHFIND_NOPATH=8,PATHFIND_NOT_USING_PATH=16,PATHFIND_FARFROMPOLY=192;
struct PathGenerator {static inline int type=PATHFIND_NORMAL;explicit PathGenerator(Player*){}
 bool CalculatePath(float,float,float,bool force){assert(!force);return true;}int GetPathType(){return type;}
 std::vector<int> GetPath(){return {1,2};}float getPathLength(){return 100;}G3D::Vector3 GetActualEndPosition(){return {};}};
#include "AiMmoAuctionTravelNative.h"
void start(PlayerbotAI& ai){ai.auctionTravel={"fixture","walking",9,0,1,0,7,400000,100000,0,0,0,0};}
int main(){
 using namespace AiMmoAuctionTravel;
 PlayerbotAI ai;assert(Find(&ai)==&manager.spawn);assert(!Drive(&ai));assert(ai.p.motion.moves==0);
 Unit::reaction=3;assert(!Find(&ai));Unit::reaction=4;
 ai.p.phase=2;assert(!Find(&ai));ai.p.phase=1;
 ai.rpgInfo.data=NewRpgInfo::DoQuest{"owned"};assert(!Find(&ai));ai.rpgInfo.data=0;
 config.enabled=false;assert(!Find(&ai));config.enabled=true;
 start(ai);assert(!Find(&ai));PathGenerator::type=PATHFIND_INCOMPLETE;
 assert(Drive(&ai));assert(ai.p.motion.moves==1);PathGenerator::type=PATHFIND_NORMAL;
 ai.p.x=100;assert(!Drive(&ai));assert(ai.auctionTravel.phase=="failed"); // Spawn coordinates are not arrival.
 ai=PlayerbotAI{};start(ai);ai.p.x=95;
 ai.p.nearby={&npc};npc.spawn=8;assert(Drive(&ai));assert(ai.auctionTravel.phase=="walking");npc.spawn=9;
 ai.p.interact=false;assert(Drive(&ai));assert(ai.auctionTravel.phase=="walking");ai.p.interact=true;
 assert(Drive(&ai));assert(ai.auctionTravel.phase=="arrived"&&ai.auctionTravel.arrivalGuid==55);
 auto moves=ai.p.motion.moves;assert(Drive(&ai));assert(ai.p.motion.moves==moves&&ai.auctionTravel.Active());
 Stop(&ai,"finished");assert(!Drive(&ai));
 for(int fault=0;fault<9;++fault){ai=PlayerbotAI{};start(ai);
  if(fault==0)ai.safe=false;
  if(fault==1)ai.p.map=1;
  if(fault==2)ai.p.phase=2;
  if(fault==3)ai.p.soulChatAuthority.value=8;
  if(fault==4)ai.auctionTravel.expires=99999;
  if(fault==5)ai.auctionTravel.progressAt=39999;
  if(fault==6)ai.rpgInfo.data=NewRpgInfo::DoQuest{"different_owner"};
  if(fault==7)PathGenerator::type=PATHFIND_NOPATH;
  if(fault==8)PathGenerator::type=PATHFIND_SHORTCUT;
  assert(!Drive(&ai));assert(ai.auctionTravel.phase=="failed");PathGenerator::type=PATHFIND_NORMAL;
 }
 ai=PlayerbotAI{};assert(FindMailbox(&ai)==&manager.boxSpawn);
 assert(MailboxSnapshot(&ai.p,&manager.boxSpawn)=="mailbox:7:0:1:19");
 ai.auctionTravel={"box-fixture","walking",19,0,1,0,7,400000,100000,0,0,0,0,"mailbox"};
 ai.p.x=76;ai.p.nearbyBoxes={&mailbox};
 assert(Drive(&ai));assert(ai.auctionTravel.phase=="arrived"&&ai.auctionTravel.arrivalGuid==77);
 Stop(&ai,"finished");assert(!Drive(&ai));
}
'''
with tempfile.TemporaryDirectory(prefix="ai-mmo-auction-travel-") as directory:
    temp = Path(directory)
    for name in ["Playerbots.h", "PathGenerator.h", "Config.h", "AiMmoInstanceExitNative.h"]:
        (temp / name).write_text("#pragma once\n")
    (temp / "AiMmoAuctionTravelNative.h").write_text((root / "runtime/native/AiMmoAuctionTravelNative.h").read_text())
    (temp / "test.cpp").write_text(fixture)
    exe = temp / "test"
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror", "-I", str(temp),
                    "-I", str(root / "runtime/native"), str(temp / "test.cpp"), "-o", str(exe)], check=True)
    subprocess.run([str(exe)], check=True)
print("Auction travel: owned scope, native path, exact live NPC, expiry and cancellation PASS")
