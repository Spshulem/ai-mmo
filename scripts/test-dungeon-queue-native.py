"""Compile the installed queue helper against a native-shaped packet fixture."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
stub = r'''
#pragma once
#include "AiMmoContinuousDuel.h"
#include "AiMmoDungeonAuthority.h"
#include <map>
#include <memory>
#include <variant>
#include <vector>
using uint32=uint32_t; using uint8=uint8_t;
constexpr unsigned CMSG_LFG_JOIN=54;
struct WorldPacket {
 unsigned opcode; std::vector<uint8> bytes;
 explicit WorldPacket(unsigned opcode):opcode(opcode){}
 template<class T> WorldPacket& operator<<(T value) {
  for(unsigned i=0;i<sizeof(T);++i){bytes.push_back(uint8(uint64_t(value)>>(8*i)));}return *this;
 }
 WorldPacket& operator<<(std::string const& value){bytes.insert(bytes.end(),value.begin(),value.end());bytes.push_back(0);return *this;}
};
struct Guid { uint32 value; uint32 GetCounter()const{return value;} explicit operator bool()const{return value!=0;} };
struct Session {
 bool bot=true,loggingOut=false; std::vector<std::unique_ptr<WorldPacket>> packets;
 bool isLogingOut()const{return loggingOut;}
 bool IsBot()const{return bot;} auto const& GetPacketQueue()const{return packets;}
 void QueuePacket(WorldPacket* packet){packets.emplace_back(packet);}
};
struct Activity { bool active=false; bool Active()const{return active;} };
struct NewRpgInfo { struct DoQuest {std::string commitmentId;}; std::variant<std::monostate,DoQuest> data; };
struct AI {
 bool real=false,master=false; uint32 role=2; unsigned talents=10;
 Activity auctionTravel; bool rendezvousTarget=false; struct{bool valid=false;}reagentTravel;
 NewRpgInfo rpgInfo; bool IsRealPlayer()const{return real;}bool HasRealPlayerMaster()const{return master;}
};
struct Map { bool dungeon=false; bool IsDungeon()const{return dungeon;} };
struct Player {
 AI ai; Session session; Map map; unsigned body=10,team=0,level=18,fault=0;
 struct{uint64_t value=50;uint64_t Generation()const{return value;}}soulChatAuthority;
 AiMmoDungeonAuthority::Ledger soulDungeon; Activity soulDuel,soulGathering;
 Guid GetGUID()const{return{body};} Session* GetSession(){return fault==1?nullptr:&session;}
 bool IsInWorld()const{return fault!=2;}unsigned GetTeamId()const{return team;}unsigned GetLevel()const{return level;}
 bool IsDuringRemoveFromWorld()const{return fault==14;}
 bool IsAlive()const{return fault!=3;}bool IsInCombat()const{return fault==4;}bool IsNonMeleeSpellCast(bool)const{return fault==5;}
 bool GetGroup()const{return fault==6;}bool InBattleground()const{return fault==7;}bool InBattlegroundQueue()const{return fault==8;}
 bool GetTradeData()const{return fault==9;} Guid GetLootGUID()const{return{fault==10?1u:0u};}
 bool IsInFlight()const{return fault==11;}bool IsBeingTeleported()const{return fault==12;}
 Map* GetMap(){return fault==13?nullptr:&map;}
};
#define GET_PLAYERBOT_AI(p) (&(p)->ai)
namespace AiMmoDungeonAuthority {struct SoulDungeonRoleReader {AI* ai;explicit SoulDungeonRoleReader(AI* ai):ai(ai){}uint32 Read(){return ai->role;}};}
namespace AiFactory {inline std::array<unsigned,3> GetPlayerSpecTabs(Player* p){return{{p->ai.talents,0,0}};}}
namespace lfg {constexpr unsigned LFG_TYPE_DUNGEON=1,LFG_STATE_NONE=0,LFG_STATE_QUEUED=2,LFG_STATE_ROLECHECK=1,LFG_STATE_PROPOSAL=3;}
struct CatalogEntry {unsigned MapID=36,Difficulty=0,TypeID=1,MinLevel=15,MaxLevel=25;} entry;
struct Catalog {bool missing=false;CatalogEntry const* LookupEntry(unsigned id){return id==6&&!missing?&entry:nullptr;}}sLFGDungeonStore;
struct Manager {bool locked=false,queued=false;
 std::set<unsigned> selected;auto const& GetSelectedDungeons(Guid){return selected;}
 std::map<unsigned,unsigned> GetLockedDungeons(Guid){return locked?std::map<unsigned,unsigned>{{0x01000006,1}}:std::map<unsigned,unsigned>{};}
 unsigned GetState(Guid){return queued?1:0;}
} manager;auto* sLFGMgr=&manager;
'''
test = r'''
#include "AiMmoDungeonQueue.h"
#include <cassert>
#include <cstring>
#include <sys/stat.h>
using namespace AiMmoDungeonAuthority;
std::string Id(unsigned n){auto s=std::to_string(n);return "00000000-0000-4000-8000-"+std::string(12-s.size(),'0')+s;}
Request Fixture(unsigned serial=0){Request r;r.run=Id(100+serial);r.dispatch=Id(200+serial);r.boot=Id(3);
 r.body=10;r.dungeon=6;r.map=36;r.expires=AiMmoContinuousDuel::Now()+200000;
 for(unsigned i=0;i<5;++i){r.roster[i]={10+i,i==0?2u:i==1?4u:8u,50+i,Id(1000+serial*5+i)};}return r;}
int main(){
 std::string cohort;for(unsigned i=1;i<=100;i++){if(i>1)cohort+=",";cohort+=std::to_string(i);}
 setenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS",cohort.c_str(),1);setenv("AI_MMO_SOUL_DUNGEON_ENABLED","1",1);
 assert(AiMmoContinuousDuel::BindBoot(Id(3)));auto selected=AiMmoContinuousDuel::Selected;
 Player p;auto r=Fixture();assert(ReadyForQueue(&p,r));assert(!ReadyForQueue(nullptr,r));
 for(unsigned fault=1;fault<=14;++fault){p.fault=fault;assert(!ReadyForQueue(&p,r));}p.fault=0;
 p.session.loggingOut=true;assert(!ReadyForQueue(&p,r));p.session.loggingOut=false;
 auto gate=[&](Request const& exact,uint64_t){assert(exact==r);return true;};
 unsigned reserved=0;auto reserve=[&](auto const&,auto const&){++reserved;return true;};
 assert(std::string(QueuePreparation(&p,r,gate,reserve))=="native_dungeon_queue_denied");assert(reserved==0);
 assert(p.soulDungeon.Admit(r,AiMmoContinuousDuel::Now(),10,50,r.boot,true,selected));
 assert(std::string(QueuePreparation(&p,r,[](auto const&,auto){return false;},reserve))=="native_dungeon_queue_denied");assert(reserved==0);
 // Cancellation at the second all-five check, after reservation, sends nothing.
 unsigned checks=0;assert(std::string(QueuePreparation(&p,r,[&](auto const&,auto){return ++checks==1;},reserve))=="native_dungeon_queue_denied");
 assert(reserved==1&&p.session.packets.empty());assert(!p.soulDungeon.Current(AiMmoContinuousDuel::Now(),50,r.boot));
 for(unsigned mode=0;mode<2;++mode){Player denied;auto req=Fixture(10+mode);
  assert(denied.soulDungeon.Admit(req,AiMmoContinuousDuel::Now(),10,50,req.boot,true,selected));
  auto result=QueuePreparation(&denied,req,[](auto const&,auto){return true;},[&](auto const&,auto const&){
   if(mode==1){denied.fault=4;}return mode==1;});
  assert(std::string(result)==(mode==0?"native_dungeon_reservation_unavailable":"native_dungeon_queue_denied"));assert(denied.session.packets.empty());
 }
 Player success;auto req=Fixture(20);assert(success.soulDungeon.Admit(req,AiMmoContinuousDuel::Now(),10,50,req.boot,true,selected));
 assert(std::string(QueuePreparation(&success,req,[](auto const&,auto){return true;},reserve))=="native_dungeon_packet_queued");
 assert(success.session.packets.size()==1);auto const& packet=*success.session.packets[0];assert(packet.opcode==CMSG_LFG_JOIN);
 assert(packet.bytes==std::vector<uint8>({2,0,0,0,0,0,1,6,0,0,0,3,0,0,0,0}));
 assert(std::string(QueuePreparation(&success,req,[](auto const&,auto){return true;},reserve))=="native_dungeon_queue_denied");assert(success.session.packets.size()==1);
 // No scope, body, current role or native catalog fact can be substituted.
 for(unsigned kind=0;kind<16;++kind){Player denied;auto exact=Fixture(30+kind);assert(ReadyForQueue(&denied,exact));
  switch(kind){case 0:denied.body=101;break;case 1:denied.team=1;break;case 2:denied.level=80;break;
   case 3:denied.ai.real=true;break;case 4:denied.ai.master=true;break;case 5:denied.ai.role=4;break;
   case 6:denied.ai.talents=0;break;case 7:denied.soulChatAuthority.value=51;break;case 8:denied.session.bot=false;break;
   case 9:denied.map.dungeon=true;break;case 10:denied.ai.auctionTravel.active=true;break;
   case 11:denied.ai.rendezvousTarget=true;break;case 12:denied.ai.reagentTravel.valid=true;break;
   case 13:denied.soulDuel.active=true;break;case 14:denied.soulGathering.active=true;break;
   case 15:denied.ai.rpgInfo.data=NewRpgInfo::DoQuest{"existing"};break;}
  assert(!ReadyForQueue(&denied,exact));
 }
 Player clean;auto exact=Fixture(90);manager.locked=true;assert(!ReadyForQueue(&clean,exact));manager.locked=false;
 manager.queued=true;assert(!ReadyForQueue(&clean,exact));manager.queued=false;
 sLFGDungeonStore.missing=true;assert(!ReadyForQueue(&clean,exact));sLFGDungeonStore.missing=false;
 entry.MapID=37;assert(!ReadyForQueue(&clean,exact));entry.MapID=36;
 unsetenv("AI_MMO_SOUL_DUNGEON_ENABLED");assert(!ReadyForQueue(&clean,exact));
 assert(AiMmoContinuousDuel::BindBoot(Id(99)));setenv("AI_MMO_SOUL_DUNGEON_ENABLED","1",1);assert(!ReadyForQueue(&clean,exact));
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-dungeon-queue-') as directory:
    work = Path(directory)
    (work / 'AiMmoDungeonQueue.h').write_text((root / 'runtime/native/AiMmoDungeonQueue.h').read_text())
    (work / 'AiMmoDungeonRole.h').write_text(stub)
    (work / 'AiMmoDungeonReadiness.h').write_text((root / 'runtime/native/AiMmoDungeonReadiness.h').read_text())
    (work / 'WorldPacket.h').write_text('#pragma once\n')
    (work / 'Opcodes.h').write_text('#pragma once\n')
    (work / 'test.cpp').write_text(test)
    subprocess.run(['c++', '-std=c++17', '-pthread', '-Wall', '-Wextra', '-Werror',
                    '-I', str(work), '-I', str(root / 'runtime/native'), str(work / 'test.cpp'), '-o', str(work / 'test')], check=True)
    subprocess.run([str(work / 'test')], check=True)
    target = work / 'src/LuaEngine/LuaFunctions.cpp'
    target.parent.mkdir(parents=True)
    target.write_text('#include "AiMmoDungeonObservationLua.h"\n')
    patch = root / 'runtime/patches/mod-ale-dungeon-queue-helper.patch'
    subprocess.run(['git', 'apply', '--unidiff-zero', '--check', str(patch)], cwd=work, check=True)
    subprocess.run(['git', 'apply', '--unidiff-zero', str(patch)], cwd=work, check=True)
    assert target.read_text().count('#include "AiMmoDungeonQueue.h"') == 1
    subprocess.run(['git', 'apply', '--unidiff-zero', '--reverse', '--check', str(patch)], cwd=work, check=True)
print('Exact single-content queue bytes, readiness, cancellation and replay checks PASS; not gameplay proof')
