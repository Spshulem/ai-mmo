"""Run the production corpse observation against native-shaped facts, not gameplay."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
bridge = (root / 'runtime/native/AiMmoDungeonEncounterLua.h').read_text()
block = bridge[bridge.index('inline void PushSoulDungeonLootObservation'):bridge.index('inline int BindSoulDungeonEncounterActor')]
source = r'''
#include <array>
#include <cassert>
#include <cstdint>
#include <cstdlib>
#include <iomanip>
#include <map>
#include <optional>
#include <set>
#include <sstream>
#include <string>
#include <vector>
using uint32_t=std::uint32_t;using uint64_t=std::uint64_t;
struct lua_State {unsigned writes=0,slots=0;double number=0;bool bit=false;
 std::map<std::string,double> numbers;std::map<std::string,bool> bits;};
void lua_newtable(lua_State* l){++l->writes;}
void lua_pushnumber(lua_State* l,double n){l->number=n;}
void lua_pushboolean(lua_State* l,bool b){l->bit=b;}
void lua_pushstring(lua_State*,char const*){}
void lua_setfield(lua_State* l,int,char const* key){l->numbers[key]=l->number;l->bits[key]=l->bit;}
void lua_rawseti(lua_State* l,int,int){++l->slots;}
struct ObjectGuid {uint64_t value=0;ObjectGuid()=default;explicit ObjectGuid(uint64_t n):value(n){}
 uint32_t GetCounter()const{return uint32_t(value);}bool IsPlayer()const{return true;}bool IsEmpty()const{return value==0;}};
namespace AiMmoDungeonEncounterAuthority {
struct Member {uint32_t body=0;uint64_t nativeGeneration=22,actorGeneration=0;};
struct Request {std::string boot="boot";uint32_t body=101,map=36,instance=44,group=55,phase=1,targetPhase=1,targetEntry=644;
 uint64_t targetGuid=100;std::array<Member,5> roster{{{101},{102},{103},{104},{105}}};};
struct Mailbox {struct Actor {std::string boot="boot";uint64_t nativeGeneration=22,actorGeneration=0;};
 struct NativeDefeat {Request request;std::string action="action";uint64_t observed=1000;};
 std::optional<Actor> actor=Actor{};auto ReadActor(){return actor;}};
bool enabled=true;bool Enabled(){return enabled;}std::string boot="boot";std::string NativeBoot(){return boot;}
}
namespace AiMmoContinuousDuel {uint64_t now=1010;uint64_t Now(){return now;}bool Selected(uint32_t n){return n>=101&&n<=200;}}
struct Player;
struct Item {unsigned itemid=118,count=1;bool is_looted=false,is_blocked=true,allowed=true,freeforall=false,needs_quest=false;
 bool AllowedForPlayer(Player*,ObjectGuid)const{return allowed;}};
struct Creature {bool alive=false,world=true,pet=false;uint32_t entry=644,phase=1;ObjectGuid owner,charmer;
 struct Loot {uint32_t gold=10;std::vector<Item> items{{}};}loot;
 bool IsAlive(){return alive;}bool IsInWorld(){return world;}bool IsPet(){return pet;}
 uint32_t GetEntry(){return entry;}uint32_t GetPhaseMask(){return phase;}ObjectGuid GetOwnerGUID(){return owner;}
 ObjectGuid GetCharmerGUID(){return charmer;}ObjectGuid GetGUID(){return ObjectGuid(100);}}corpse;
struct Group {struct Slot {ObjectGuid guid;};std::vector<Slot> slots{{ObjectGuid(101)},{ObjectGuid(102)},
 {ObjectGuid(103)},{ObjectGuid(104)},{ObjectGuid(105)}};uint32_t id=55;
 bool lfg=true;bool isLFGGroup(){return lfg;}bool isRaidGroup(){return false;}bool isBGGroup(){return false;}
 bool isBFGroup(){return false;}ObjectGuid GetGUID(){return ObjectGuid(id);}unsigned GetMembersCount(){return slots.size();}
 auto const& GetMemberSlots(){return slots;}unsigned GetLootMethod(){return 3;}}group;
struct Map {bool dungeon=true,present=true;bool IsDungeon(){return dungeon;}
 Creature* GetCreature(ObjectGuid g){return present&&g.value==100?&corpse:nullptr;}}map;
struct Session {bool bot=true,logout=false;bool IsBot(){return bot;}bool isLogingOut(){return logout;}}session;
struct Player {bool alive=true,world=true,combat=false,teleport=false,removing=false,allowed=true;
 uint32_t body=101,instance=44,phase=1;float distance=4;bool los=true;
 AiMmoDungeonEncounterAuthority::Mailbox soulEncounterMail;
 struct Authority {uint64_t generation=22;uint64_t Generation(){return generation;}}soulChatAuthority;
 Group* GetGroup(){return &group;}Map* GetMap(){return &map;}ObjectGuid GetGUID(){return ObjectGuid(body);}
 bool IsAlive(){return alive;}bool IsInWorld(){return world;}bool IsInCombat(){return combat;}
 bool IsBeingTeleported(){return teleport;}bool IsDuringRemoveFromWorld(){return removing;}
 bool IsInFlight(){return false;}void* GetTradeData(){return nullptr;}bool GetLootGUID(){return false;}
 Session* GetSession(){return &session;}uint32_t GetMapId(){return 36;}uint32_t GetInstanceId(){return instance;}
 uint32_t GetPhaseMask(){return phase;}float GetDistance(Creature*){return distance;}
 bool IsWithinLOSInMap(Creature*){return los;}bool isAllowedToLoot(Creature*){return allowed;}}player;
__BLOCK__
using namespace AiMmoDungeonEncounterAuthority;
Mailbox::NativeDefeat defeat;
void reset(){enabled=true;boot="boot";AiMmoContinuousDuel::now=1010;defeat=Mailbox::NativeDefeat{};
 player=Player{};corpse=Creature{};group=Group{};map=Map{};session=Session{};}
lua_State run(){lua_State l;PushSoulDungeonLootObservation(&l,&player,defeat);return l;}
int main(){setenv("AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED","1",1);
 reset();auto l=run();assert(l.slots==1&&l.numbers["copper_available"]==10&&l.bits["native_loot_allowed"]);
 assert(!l.bits["execution_available"]&&!l.bits["custody_observed"]&&!l.bits["inventory_capacity_verified"]);
 assert(corpse.loot.items.size()==1&&corpse.loot.items[0].count==1&&!corpse.loot.items[0].is_looted);
 reset();player.allowed=false;assert(!run().bits["native_loot_allowed"]); // native rights are facts, not consent
 reset();corpse.loot.items[0].allowed=false;assert(run().slots==0);
 reset();corpse.loot.items[0].is_looted=true;assert(run().slots==0);
 reset();corpse.loot.items[0].freeforall=true;assert(run().slots==0);
 reset();corpse.loot.items[0].needs_quest=true;assert(run().slots==0);
 reset();corpse.loot.items.resize(20);assert(run().slots==16);
 reset();enabled=false;assert(run().writes==0);
 reset();boot="replacement";assert(run().writes==0);
 reset();player.soulChatAuthority.generation=23;assert(run().writes==0);
 reset();player.soulEncounterMail.actor->actorGeneration=1;assert(run().writes==0);
 reset();player.body=102;assert(run().writes==0);
 reset();group.slots[4].guid=ObjectGuid(106);assert(run().writes==0);
 reset();group.id=56;assert(run().writes==0);
 reset();player.instance=45;assert(run().writes==0);
 reset();player.phase=2;assert(run().writes==0);
 reset();corpse.phase=2;assert(run().writes==0);
 reset();corpse.entry=645;assert(run().writes==0);
 reset();corpse.alive=true;assert(run().writes==0);
 reset();map.present=false;assert(run().writes==0);
 reset();player.distance=61;assert(run().writes==0);
 reset();player.combat=true;l=run();assert(l.bits["actor_in_combat"]&&!l.bits["execution_available"]);
 reset();player.removing=true;assert(run().writes==0);
 reset();session.logout=true;assert(run().writes==0);
 reset();AiMmoContinuousDuel::now=999;assert(run().writes==0);
 reset();AiMmoContinuousDuel::now=31001;assert(run().writes==0);
 reset();setenv("AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED","0",1);assert(run().writes==0);
}
'''.replace('__BLOCK__', block)
with tempfile.TemporaryDirectory(prefix='ai-mmo-loot-observation-') as directory:
    cpp = Path(directory) / 'observation.cpp'
    cpp.write_text(source)
    binary = Path(directory) / 'observation'
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-fsanitize=address,undefined',
                    '-fno-omit-frame-pointer', str(cpp), '-o', str(binary)], check=True)
    subprocess.run([str(binary)], check=True)
print('Production corpse observation: exact own defeat/scope, native rights, bounded copied stock, no custody/authority PASS')
