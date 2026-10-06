"""Production owner scope/motor + insertion hook against native-shaped facts.
Not live gameplay certification. Real pinned core installation/build is separate.
"""
from pathlib import Path
import subprocess,tempfile
root=Path(__file__).resolve().parents[1]
native=(root/'runtime/native/AiMmoDungeonLootNative.h').read_text()
block=native[native.index('inline bool Enabled()'):native.rindex('\n}')]
patch=(root/'runtime/patches/azerothcore-dungeon-loot-custody.patch').read_text()
hook=patch[patch.index('+        // Only a genuine'):patch.index('         sScriptMgr->OnPlayerLootItem')]
hook='\n'.join(line[1:] for line in hook.splitlines())
source=r'''
#include "AiMmoDungeonLootReplay.h"
#include <cassert>
#include <variant>
#include <vector>
using uint8=uint8_t;
struct ObjectGuid{uint64_t value=0;ObjectGuid()=default;explicit ObjectGuid(uint64_t n):value(n){}
 uint32_t GetCounter()const{return uint32_t(value);}uint64_t GetRawValue()const{return value;}
 bool IsEmpty()const{return !value;}bool IsPlayer()const{return true;}explicit operator bool()const{return value!=0;}
 bool operator==(ObjectGuid b)const{return value==b.value;}bool operator!=(ObjectGuid b)const{return !(*this==b);}};
namespace AiMmoContinuousDuel{uint64_t now=1001;uint64_t Now(){return now;}bool Selected(uint32_t n){return n>=101&&n<=200;}}
namespace AiMmoGathering{uint64_t Now(){return AiMmoContinuousDuel::Now();}}
namespace AiMmoDungeonEncounterAuthority{bool enabled=true;bool Enabled(){return enabled;}
 std::string boot="00000000-0000-4000-8000-000000000001";std::string NativeBoot(){return boot;}}
namespace NewRpgInfo{struct DoQuest{std::string commitmentId;};}
enum{LOOT_NONE=0,LOOT_CORPSE=1,LOOT_SKINNING=2,CMSG_AUTOSTORE_LOOT_ITEM=1};
struct Player;
struct Item{uint32_t itemid=118,count=2;bool is_looted=false,freeforall=false,needs_quest=false,is_blocked=false,allowed=true;
 ObjectGuid rollWinnerGUID;bool AllowedForPlayer(Player*,ObjectGuid)const{return allowed;}};
struct Creature{bool alive=false,world=true,pet=false;uint32_t entry=644,phase=1;ObjectGuid owner,charmer;
 struct{std::vector<Item> items{{}};unsigned loot_type=LOOT_NONE;}loot;
 bool IsAlive(){return alive;}bool IsInWorld(){return world;}uint32_t GetEntry(){return entry;}
 uint32_t GetPhaseMask(){return phase;}bool IsPet(){return pet;}ObjectGuid GetOwnerGUID(){return owner;}
 ObjectGuid GetCharmerGUID(){return charmer;}ObjectGuid GetGUID(){return ObjectGuid(0xf130000284000064ULL);}};
struct Group{struct Member{ObjectGuid guid;};uint32_t id=55,method=3;bool lfg=true;
 std::vector<Member> members{{ObjectGuid(101)},{ObjectGuid(102)},{ObjectGuid(103)},{ObjectGuid(104)},{ObjectGuid(105)}};
 bool isLFGGroup(){return lfg;}bool isRaidGroup(){return false;}bool isBGGroup(){return false;}bool isBFGroup(){return false;}
 unsigned GetMembersCount(){return members.size();}ObjectGuid GetGUID(){return ObjectGuid(id);}unsigned GetLootMethod(){return method;}
 auto const& GetMemberSlots(){return members;}};
struct Map{Creature corpse;bool present=true;bool IsDungeon(){return true;}
 Creature* GetCreature(ObjectGuid g){return present&&g==corpse.GetGUID()?&corpse:nullptr;}};
struct WorldPacket{uint8 slot=0;WorldPacket(int,unsigned){}WorldPacket& operator<<(uint8 n){slot=n;return *this;}};
struct Session{Player* p=nullptr;bool bot=true,logout=false;bool IsBot(){return bot;}bool isLogingOut(){return logout;}
 void HandleAutostoreLootItemOpcode(WorldPacket&);void DoLootRelease(ObjectGuid);};
struct Actor{std::string boot;uint64_t nativeGeneration=22,actorGeneration=0;};
struct Defeat{AiMmoDungeonEncounterAuthority::Request request;std::string action;uint64_t observed=1000;};
struct EncounterMail{std::optional<Actor> actor;std::optional<Defeat> defeat;
 auto ReadActor(){return actor;}auto ReadNativeDefeat(){return defeat;}};
struct ActivityState{bool active=false;bool Active(){return active;}};
struct Motion{void Clear(bool){}};
struct Stored{ObjectGuid GetGUID(){return ObjectGuid(99);}};
struct Player{
 uint32_t body=101,mapId=36,instance=44,phase=1;float distance=4;bool alive=true,world=true,combat=false,removing=false,
 teleport=false,flight=false,trade=false,casting=false,allowed=true,los=true;
 bool openingDenied=false,distributionBlocked=false,capacity=true,epochChanged=false;
 unsigned openings=0,attempts=0,releases=0;ObjectGuid lootGuid;Group group;Map map;Motion motion;Session session;
 AiMmoDungeonLoot::Mailbox soulDungeonLoot;EncounterMail soulEncounterMail;
 struct{uint64_t generation=22;uint64_t Generation(){return generation;}}soulChatAuthority;
 ActivityState soulGathering,soulDuel;
 ObjectGuid GetGUID(){return ObjectGuid(body);}uint32_t GetMapId(){return mapId;}uint32_t GetInstanceId(){return instance;}
 uint32_t GetPhaseMask(){return phase;}bool IsAlive(){return alive;}bool IsInWorld(){return world;}
 bool IsDuringRemoveFromWorld(){return removing;}bool IsBeingTeleported(){return teleport;}bool IsInFlight(){return flight;}
 void* GetTradeData(){return trade?this:nullptr;}bool IsInCombat(){return combat;}bool IsNonMeleeSpellCast(bool){return casting;}
 bool InBattleground(){return false;}bool InBattlegroundQueue(){return false;}Session* GetSession(){return &session;}
 ObjectGuid GetLootGUID(){return lootGuid;}Map* GetMap(){return &map;}Group* GetGroup(){return &group;}
 bool isAllowedToLoot(Creature*){return allowed;}float GetDistance(Creature*){return distance;}
 bool IsWithinLOSInMap(Creature*){return los;}void StopMoving(){}Motion* GetMotionMaster(){return &motion;}
 void SendLoot(ObjectGuid target,int){++openings;
  if(openingDenied)return;
  lootGuid=target;
  map.corpse.loot.loot_type=LOOT_CORPSE;if(distributionBlocked)map.corpse.loot.items[0].is_blocked=true;
  if(epochChanged)soulEncounterMail.actor->actorGeneration++;}
 void Store(uint8 lootSlot){auto* item=&map.corpse.loot.items[lootSlot];Stored storage;Stored* newitem=capacity?&storage:nullptr;
 __HOOK__
  if(newitem)item->is_looted=true;
 }
};
void Session::HandleAutostoreLootItemOpcode(WorldPacket& packet){++p->attempts;p->Store(packet.slot);}
void Session::DoLootRelease(ObjectGuid){++p->releases;p->lootGuid=ObjectGuid();}
struct PlayerbotAI{Player* p=nullptr;bool human=false,master=false;ActivityState instanceExit,auctionTravel;
 bool rendezvousTarget=false;struct{bool valid=false;}reagentTravel;
 struct{std::variant<std::monostate,NewRpgInfo::DoQuest> data;}rpgInfo;
 Player* GetBot(){return p;}bool IsRealPlayer(){return human;}bool HasRealPlayerMaster(){return master;}};
PlayerbotAI* currentAI=nullptr;
#define GET_PLAYERBOT_AI(p) currentAI
namespace AiMmoDungeonLoot{
// Only filesystem reservation is injected here. The real replay directory is
// separately exercised across fsync failure, race and process restart.
bool replayReady=true;unsigned reserves=0;
inline bool ReserveOnce(Request const&,uint64_t,bool(*)(uint32_t)){++reserves;return replayReady;}
bool consent=true,revokeAfterOpening=false;unsigned consentChecks=0;
inline bool PersistedCurrent(Request const&){++consentChecks;return consent&&!(revokeAfterOpening&&consentChecks>1);}
__BLOCK__
}
std::string Id(unsigned n){auto s=std::to_string(n);return "00000000-0000-4000-8000-"+std::string(12-s.size(),'0')+s;}
AiMmoDungeonLoot::Request Fixture(){AiMmoDungeonLoot::Request r;
 r.lease=Id(10);r.boot=Id(1);r.encounter=Id(2);r.dispatch=Id(3);r.defeatLease=Id(4);r.action=Id(5);
 r.body=101;r.map=36;r.instance=44;r.group=55;r.phase=r.targetPhase=1;r.entry=644;r.item=118;r.count=2;
 r.method=3;r.nativeGeneration=22;r.target=0xf130000284000064ULL;r.defeatAt=1000;r.expires=31000;
 r.roster={{101,102,103,104,105}};return r;}
void Bind(Player& p,PlayerbotAI& ai,AiMmoDungeonLoot::Request const& r){
 ai.p=&p;currentAI=&ai;p.session.p=&p;
 p.soulEncounterMail.actor=Actor{r.boot,r.nativeGeneration,r.actorGeneration};Defeat d;
 d.action=r.action;d.observed=r.defeatAt;auto& o=d.request;o.boot=r.boot;o.run=r.encounter;o.dispatch=r.dispatch;
 o.body=r.body;o.map=r.map;o.instance=r.instance;o.group=r.group;o.phase=r.phase;o.targetPhase=r.targetPhase;
 o.targetGuid=r.target;o.targetEntry=r.entry;
 for(unsigned i=0;i<5;++i)o.roster[i]={r.roster[i],8,r.nativeGeneration,r.actorGeneration,i==0?r.defeatLease:Id(20+i)};
 p.soulEncounterMail.defeat=d;AiMmoContinuousDuel::now=1001;AiMmoDungeonLoot::replayReady=true;
 AiMmoDungeonLoot::consent=true;AiMmoDungeonLoot::revokeAfterOpening=false;AiMmoDungeonLoot::consentChecks=0;
}
int main(){setenv("AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED","1",1);auto r=Fixture();
 for(unsigned scenario=0;scenario<28;++scenario){Player p;PlayerbotAI ai;Bind(p,ai,r);
  if(scenario==1)p.combat=true;if(scenario==2)p.distance=5.01f;if(scenario==3)p.allowed=false;
  if(scenario==4)p.soulEncounterMail.actor->actorGeneration=1;if(scenario==5)p.soulChatAuthority.generation=23;
  if(scenario==6)p.instance=45;if(scenario==7)p.phase=2;if(scenario==8)p.group.method=2;
  if(scenario==9)p.group.members[4].guid=ObjectGuid(106);if(scenario==10)p.map.corpse.alive=true;
  if(scenario==11)p.map.corpse.loot.items[0].freeforall=true;if(scenario==12)p.map.corpse.loot.items[0].needs_quest=true;
  if(scenario==13)p.map.corpse.loot.items[0].rollWinnerGUID=ObjectGuid(102);
  if(scenario==14)p.soulEncounterMail.defeat->action=Id(30);if(scenario==15)ai.master=true;
  if(scenario==16)p.lootGuid=ObjectGuid(42);if(scenario==17)p.map.corpse.loot.loot_type=LOOT_SKINNING;
  if(scenario==18)p.soulEncounterMail.defeat.reset();if(scenario==19)ai.rpgInfo.data=NewRpgInfo::DoQuest{"owned"};
  if(scenario==20)p.distributionBlocked=true;if(scenario==21)p.capacity=false;if(scenario==22)p.openingDenied=true;
  if(scenario==23)p.epochChanged=true;if(scenario==24)AiMmoDungeonLoot::replayReady=false;
  if(scenario==25)p.map.corpse.loot.items[0].itemid=119;
  if(scenario==26)AiMmoDungeonLoot::consent=false;
  if(scenario==27)AiMmoDungeonLoot::revokeAfterOpening=true;
  assert(p.soulDungeonLoot.Submit(r,1001,AiMmoContinuousDuel::Selected));
  assert(AiMmoDungeonLoot::Pulse(&ai));auto receipt=p.soulDungeonLoot.Read();assert(receipt);
  if(scenario==0){assert(receipt->phase=="completed"&&receipt->itemGuid==99&&p.attempts==1&&p.openings==1&&p.releases==1);}
  else {assert(receipt->phase!="completed"&&receipt->itemGuid==0);if(scenario<20||scenario==24||scenario==25)assert(!p.openings&&!p.attempts);
   if(scenario==20||scenario==22||scenario==23||scenario==27)assert(p.openings==1&&!p.attempts);
   if(scenario==26)assert(!p.openings&&!p.attempts);
   if(scenario>=26)assert(receipt->phase=="indeterminate"&&receipt->reason=="native_consent_or_transport_uncertain");
   if(scenario==21)assert(p.attempts==1&&receipt->phase=="indeterminate");}
  assert(!AiMmoDungeonLoot::Pulse(&ai));assert(!p.soulDungeonLoot.Submit(r,1002,AiMmoContinuousDuel::Selected));
 }
}
'''.replace(';if(', ';\n  if(').replace('__HOOK__',hook).replace('__BLOCK__',block)
with tempfile.TemporaryDirectory(prefix='ai-mmo-loot-native-') as directory:
    cpp=Path(directory)/'motor.cpp';cpp.write_text(source);binary=Path(directory)/'motor'
    subprocess.run(['c++','-std=c++17','-pthread','-Wall','-Wextra','-Werror','-fsanitize=address,undefined',
        '-fno-omit-frame-pointer','-I'+str(root/'runtime/native'),str(cpp),'-o',str(binary)],check=True)
    subprocess.run([str(binary)],check=True)
print('Production exact own-slot motor/insertion hook: normal opcode, scope/rights/roll/capacity/custody/one-shot PASS; not live gameplay')
