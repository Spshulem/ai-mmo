"""Compile the real self-departure driver against native-shaped fixture bodies."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
fixture = r'''
#include <cassert>
#include <algorithm>
#include <map>
#include <vector>
#include <variant>
#include "AiMmoPartyDeparture.h"
using uint32=unsigned;using uint64=unsigned long long;
struct Guid {unsigned value=0;unsigned GetCounter()const{return value;}
 bool operator<(Guid const& b)const{return value<b.value;}
 bool operator==(Guid const& b)const{return value==b.value;}
 bool operator!=(Guid const& b)const{return value!=b.value;}
 explicit operator bool()const{return value!=0;}};
using ObjectGuid=Guid;
struct Member {Guid guid;};
struct Group {std::vector<Member> members;Guid GetGUID(){return {55};}
 unsigned GetMembersCount(){return members.size();}auto const& GetMemberSlots(){return members;}} group;
struct GroupManager {bool present=true;Group* GetGroupByGUID(unsigned id){return present&&id==55?&group:nullptr;}} manager;
auto* sGroupMgr=&manager;
constexpr int CMSG_GROUP_DISBAND=1;
struct WorldPacket {explicit WorldPacket(int value){assert(value==CMSG_GROUP_DISBAND);}};
struct Player;
struct Session {bool bot=true;Player* player=nullptr;int calls=0;bool IsBot(){return bot;}
 void HandleGroupDisbandOpcode(WorldPacket&);};
struct Motor {bool active=false;bool Active(){return active;}};
struct Epoch {uint64 value=7;uint64 Generation(){return value;}};
struct PlayerbotAI;
struct Map {bool dungeon=false;bool IsDungeon(){return dungeon;}};
struct Player {
 Guid id;Group* party=&group;Session session;PlayerbotAI* ai=nullptr;
 bool alive=true,combat=false,casting=false,moving=false,teleport=false,online=true,bg=false,queue=false,flight=false;
 void* duel=nullptr;Motor soulDuel,soulGathering;Epoch soulChatAuthority;
 unsigned map=189,instance=88,phase=1;Map nativeMap;
 Map* GetMap(){return &nativeMap;}
 Guid GetGUID(){return id;}Group* GetGroup(){return party;}Session* GetSession(){return &session;}
 bool IsInWorld(){return online;}bool IsAlive(){return alive;}bool IsInCombat(){return combat;}
 bool IsNonMeleeSpellCast(bool){return casting;}bool isMoving(){return moving;}
 Guid GetLootGUID(){return {};}void* GetTradeData(){return nullptr;}bool IsInFlight(){return flight;}
 bool IsBeingTeleported(){return teleport;}bool InBattleground(){return bg;}bool InBattlegroundQueue(){return queue;}
 unsigned GetMapId(){return map;}unsigned GetInstanceId(){return instance;}unsigned GetPhaseMask(){return phase;}
};
namespace NewRpgInfo {struct DoQuest{};}
struct PlayerbotAI {
 bool real=false,master=false;Motor instanceExit,auctionTravel;void* rendezvousTarget=nullptr;
 struct{bool valid=false;}reagentTravel;struct{std::variant<int,NewRpgInfo::DoQuest> data=0;}rpgInfo;
 AiMmoPartyDeparture::Ledger partyDeparture;
 bool IsRealPlayer(){return real;}bool HasRealPlayerMaster(){return master;}
};
#define GET_PLAYERBOT_AI(p) ((p)->ai)
namespace ObjectAccessor {std::map<Guid,Player*> players;Player* FindPlayer(Guid g){auto i=players.find(g);return i==players.end()?nullptr:i->second;}}
namespace lfg {enum State {LFG_STATE_NONE,LFG_STATE_DUNGEON,LFG_STATE_FINISHED_DUNGEON,LFG_STATE_QUEUED};}
struct Lfg {lfg::State state=lfg::LFG_STATE_DUNGEON;lfg::State GetState(Guid){return state;}} lfgMgr;
auto* sLFGMgr=&lfgMgr;
namespace AiMmoInstanceExit {uint64 clock=1000;bool load=true;uint64 Now(){return clock;}bool LoadReady(){return load;}}
static bool expelPeer=false;
void Session::HandleGroupDisbandOpcode(WorldPacket&) {
 ++calls;auto own=player->id;
 group.members.erase(std::remove_if(group.members.begin(),group.members.end(),[&](Member m){return m.guid==own;}),group.members.end());
 player->party=nullptr;
 if(expelPeer)group.members.pop_back();
}
#include "AiMmoPartyDepartureNative.h"
Player players[5];PlayerbotAI ais[5];
void reset() {
 group.members.clear();ObjectAccessor::players.clear();manager.present=true;expelPeer=false;
 AiMmoInstanceExit::clock=1000;AiMmoInstanceExit::load=true;lfgMgr.state=lfg::LFG_STATE_DUNGEON;
 for(unsigned i=0;i<5;i++){players[i]=Player{};ais[i]=PlayerbotAI{};players[i].id={i+1};players[i].ai=&ais[i];
  players[i].session.player=&players[i];ObjectAccessor::players[{i+1}]=&players[i];group.members.push_back({{i+1}});}
}
AiMmoPartyDeparture::Request request() {return {"00000000-0000-4000-8000-000000000001",
 "00000000-0000-4000-8000-000000000002",1,55,189,88,1,5,7,31000};}
int main() {
 using namespace AiMmoPartyDeparture;
 std::string cohort;for(unsigned i=1;i<=100;i++)cohort+=(i==1?"":",")+std::to_string(i);
 setenv("AI_MMO_SOUL_PARTY_DEPARTURE_GUIDS",cohort.c_str(),1);
 setenv("AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED","1",1);
 assert(AiMmoContinuousDuel::BindBoot(request().boot));
 reset();assert(Ready(&players[0]));assert(Execute(&players[0],request(),1000));
 auto const& receipt=ais[0].partyDeparture;assert(receipt.phase=="completed"&&receipt.ownRemoved&&receipt.peersRetained);
 assert(receipt.membersAfter==4&&group.members.size()==4&&players[1].party==&group&&players[0].session.calls==1);
 assert(!Execute(&players[0],request(),1001));assert(players[0].session.calls==1);
 for(unsigned fault=0;fault<17;fault++) {
  reset();auto r=request();
  if(fault==0)players[0].combat=true;
  if(fault==1)players[0].casting=true;
  if(fault==2)players[0].moving=true;
  if(fault==3)players[0].soulDuel.active=true;
  if(fault==4)players[0].soulGathering.active=true;
  if(fault==5)ais[0].instanceExit.active=true;
  if(fault==6)players[1].session.bot=false;
  if(fault==7)ObjectAccessor::players.erase({2});
  if(fault==8)players[1].combat=true;
  if(fault==9)ais[1].master=true;
  if(fault==10)lfgMgr.state=lfg::LFG_STATE_QUEUED;
  if(fault==11)AiMmoInstanceExit::load=false;
  if(fault==12)r.generation=8;
  if(fault==13)r.group=56;
  if(fault==14)r.members=4;
  if(fault==15)r.boot="00000000-0000-4000-8000-000000000003";
  if(fault==16)players[0].nativeMap.dungeon=true;
  assert(!Execute(&players[0],r,1000));assert(players[0].session.calls==0&&group.members.size()==5);
 }
 reset();group.members.resize(2);assert(!Ready(&players[0]));assert(!Execute(&players[0],request(),1000));
 reset();expelPeer=true;assert(Execute(&players[0],request(),1000));assert(ais[0].partyDeparture.phase=="failed");
 assert(!ais[0].partyDeparture.peersRetained); // A changed peer roster is never departure success.
 Ledger ledger;auto r=request();r.expires=31001;assert(!ledger.Admit(r,1000));
 r=request();assert(ledger.Admit(r,1000));ledger.Finish(31000,7,189,88,1,true,true,4);assert(ledger.phase=="failed");
 assert(!ledger.Admit(r,1001)); // Never resurrect a consumed native lease.
 return 0;
}
'''
with tempfile.TemporaryDirectory(prefix="ai-mmo-party-departure-test-") as directory:
    temp = Path(directory)
    for name in ["AiMmoInstanceExitNative.h", "GroupMgr.h", "ObjectAccessor.h", "Opcodes.h", "LFGMgr.h"]:
        (temp / name).write_text("#pragma once\n")
    (temp / "AiMmoPartyDepartureNative.h").write_text((root / "runtime/native/AiMmoPartyDepartureNative.h").read_text())
    (temp / "test.cpp").write_text(fixture)
    executable = temp / "test"
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror",
        "-I", str(temp), "-I", str(root / "runtime/native"), str(temp / "test.cpp"), "-o", str(executable)], check=True)
    subprocess.run([str(executable)], check=True)
print("Native self-departure: exact scope, retained peers, protected actors, one-shot execution and terminal receipt PASS")
