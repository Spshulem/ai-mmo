#!/usr/bin/env python3
"""Compile and exercise the actual native exit driver against a small fake world."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
fixture = r'''
#include <cassert>
#include <cmath>
#include <map>
#include <vector>
#include "AiMmoInstanceExit.h"
using uint32 = unsigned;
using uint64 = unsigned long long;
namespace G3D { struct Vector3 { float x=0,y=0,z=0; Vector3()=default; Vector3(float a,float b,float c):x(a),y(b),z(c){} }; }
struct AreaTrigger { unsigned entry=9,map=189;float x=100,y=0,z=0; };
struct AreaTriggerTeleport { unsigned target_mapId=0; };
struct MapEntry { bool dungeon=false; bool IsDungeon()const{return dungeon;} bool IsBattlegroundOrArena()const{return false;} };
struct Maps { MapEntry outside; MapEntry const* LookupEntry(unsigned) { return &outside; } } sMapStore;
struct Manager {
  AreaTrigger at;std::map<unsigned,AreaTriggerTeleport> portals{{9,{0}}};
  auto const& GetAllAreaTriggerTeleports(){return portals;}
  AreaTrigger const* GetAreaTrigger(unsigned id){return id==9?&at:nullptr;}
  AreaTriggerTeleport const* GetAreaTriggerTeleport(unsigned id){return id==9?&portals.at(id):nullptr;}
} manager;
auto* sObjectMgr=&manager;
constexpr int CMSG_AREATRIGGER=1,FORCED_MOVEMENT_NONE=0;
struct WorldPacket { explicit WorldPacket(int){} WorldPacket& operator<<(unsigned){return *this;}void rpos(int){} };
struct Motion { int moves=0,clears=0;void Clear(){++clears;}void MovePoint(unsigned,float,float,float,int,float,float,bool path,bool force){assert(path&&!force);++moves;} };
struct Session { bool accepted=true;int triggers=0;bool IsBot(){return true;}void HandleAreaTriggerOpcode(WorldPacket&){++triggers;} };
struct Epoch { uint64 value=7;uint64 Generation(){return value;} };
struct Player {
  void* duel=nullptr;struct { bool active=false;bool Active()const{return active;} } soulDuel;
  Session session; Motion motion; Epoch soulChatAuthority; MapEntry mapEntry{true};
  unsigned map=189,instance=321;float x=0,y=0,z=0;bool moving=false,combat=false,grouped=false,alive=true,teleport=false;
  Session* GetSession(){return &session;} bool IsInWorld(){return true;}bool IsAlive(){return alive;}
  bool IsInCombat(){return combat;}void* GetGroup(){return grouped?this:nullptr;}void* GetTradeData(){return nullptr;}
  bool IsInFlight(){return false;}bool InBattleground(){return false;}bool InBattlegroundQueue(){return false;}
  bool IsBeingTeleported(){return teleport;}bool IsNonMeleeSpellCast(bool){return false;}
  unsigned GetMapId(){return map;}unsigned GetInstanceId(){return instance;}MapEntry* GetMap(){return &mapEntry;}
  float GetDistance(float a,float b,float c){return std::sqrt((x-a)*(x-a)+(y-b)*(y-b)+(z-c)*(z-c));}
  bool IsInAreaTriggerRadius(AreaTrigger const* at){return map==at->map&&GetDistance(at->x,at->y,at->z)<2;}
  float GetPositionX(){return x;}float GetPositionY(){return y;}float GetPositionZ(){return z;}
  void StopMoving(){moving=false;}Motion* GetMotionMaster(){return &motion;}bool isMoving(){return moving;}
};
struct PlayerbotAI {
  Player p; AiMmoInstanceExit::Lease instanceExit;bool master=false;void* rendezvousTarget=nullptr;struct{bool valid=false;}reagentTravel;
  Player* GetBot(){return &p;}bool IsRealPlayer(){return false;}bool HasRealPlayerMaster(){return master;}
};
constexpr int PATHFIND_NORMAL=1,PATHFIND_SHORTCUT=2,PATHFIND_INCOMPLETE=4,PATHFIND_NOPATH=8,PATHFIND_NOT_USING_PATH=16,PATHFIND_FARFROMPOLY=192;
struct PathGenerator {
  static inline int type=PATHFIND_NORMAL;G3D::Vector3 endpoint;
  explicit PathGenerator(Player*){}bool CalculatePath(float x,float y,float z,bool force){assert(!force);endpoint={x,y,z};return true;}
  int GetPathType(){return type;}std::vector<int> GetPath(){return {1,2};}float getPathLength(){return 100;}
  G3D::Vector3 GetActualEndPosition(){return endpoint;}
};
struct UpdateTime { unsigned tick=200;unsigned GetLastUpdateTime(){return tick;}unsigned GetPercentile(int){return tick;} } sWorldUpdateTime;
#include "AiMmoInstanceExitNative.h"
void start(PlayerbotAI& ai) {
  ai.instanceExit={"fixture","walking",189,321,9,0,7,AiMmoInstanceExit::Now()+300000,AiMmoInstanceExit::Now(),0,0,0,0,0};
}
int main() {
  using namespace AiMmoInstanceExit;
  PlayerbotAI ai;
  assert(FindExit(&ai)==9);assert(!Drive(&ai));assert(ai.p.motion.moves==0);
  PathGenerator::type=PATHFIND_SHORTCUT;assert(FindExit(&ai)==0);PathGenerator::type=PATHFIND_NORMAL;
  PathGenerator::type=PATHFIND_INCOMPLETE;assert(FindExit(&ai)==9);PathGenerator::type=PATHFIND_NORMAL;
  start(ai);assert(Drive(&ai));assert(ai.p.motion.moves==1&&ai.p.session.triggers==0);
  ai.p.x=100;assert(Drive(&ai));assert(ai.p.session.triggers==1&&ai.instanceExit.phase=="crossing");
  assert(Drive(&ai));assert(ai.p.session.triggers==1); // Never replay the trigger.
  ai.p.map=0;ai.p.instance=0;assert(!Drive(&ai));assert(ai.instanceExit.phase=="completed");
  ai=PlayerbotAI{};start(ai);ai.p.map=0;ai.p.instance=0;assert(!Drive(&ai));assert(ai.instanceExit.phase=="failed");
  ai=PlayerbotAI{};start(ai);ai.p.grouped=true;assert(!Drive(&ai));assert(ai.instanceExit.phase=="failed");
  ai=PlayerbotAI{};start(ai);ai.master=true;assert(!Drive(&ai));assert(ai.instanceExit.phase=="failed");
  ai=PlayerbotAI{};start(ai);ai.p.combat=true;assert(!Drive(&ai));assert(ai.instanceExit.phase=="failed");
  ai=PlayerbotAI{};start(ai);ai.p.duel=&ai;assert(!Drive(&ai));assert(ai.instanceExit.phase=="failed");
  ai=PlayerbotAI{};start(ai);ai.p.soulDuel.active=true;assert(!Drive(&ai));assert(ai.instanceExit.phase=="failed");
  ai=PlayerbotAI{};start(ai);ai.p.soulChatAuthority.value=8;assert(!Drive(&ai));assert(ai.instanceExit.phase=="failed");
  ai=PlayerbotAI{};start(ai);ai.instanceExit.expires=Now()-1;assert(!Drive(&ai));assert(ai.instanceExit.phase=="failed");
  ai=PlayerbotAI{};start(ai);ai.instanceExit.progressAt=Now()-60001;assert(!Drive(&ai));assert(ai.instanceExit.phase=="failed");
  ai=PlayerbotAI{};start(ai);PathGenerator::type=PATHFIND_NOPATH;assert(!Drive(&ai));assert(ai.instanceExit.phase=="failed");
  return 0;
}
'''
with tempfile.TemporaryDirectory(prefix="ai-mmo-exit-test-") as directory:
    temp = Path(directory)
    for name in ["Playerbots.h", "PathGenerator.h", "UpdateTime.h"]:
        (temp / name).write_text("#pragma once\n")
    (temp / "test.cpp").write_text(fixture)
    executable = temp / "test"
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror", "-I", str(temp),
        "-I", str(root / "runtime/native"), str(temp / "test.cpp"), "-o", str(executable)], check=True)
    subprocess.run([str(executable)], check=True)
print("Native exit driver: path, proximity, one-shot crossing, arrival, scope and expiry PASS")
