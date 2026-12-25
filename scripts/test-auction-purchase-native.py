"""Exercise the actual purchase wrapper and Lua bindings without realm writes."""
from pathlib import Path
import subprocess
import tempfile

root=Path(__file__).resolve().parents[1]
native=(root/'runtime/native/AiMmoAuctionPurchaseNative.h').read_text().split('namespace AiMmoAuctionPurchase',1)[1]
binding=(root/'runtime/native/AiMmoAuctionPurchaseLua.h').read_text().split('namespace LuaPlayer',1)[1]
for patch in ('azerothcore-auction-purchase.patch','mod-ale-auction-purchase.patch'):
    subprocess.run(['git','apply','--numstat','runtime/patches/'+patch],cwd=root,check=True)
source=r'''
#include "AiMmoAuctionPurchase.h"
#include <cassert>
#include <cmath>
#include <vector>
#include <map>
#include <variant>
#include <fcntl.h>
#include <unistd.h>
#include <type_traits>
using uint32=uint32_t;using uint64=uint64_t;
constexpr int UNIT_NPC_FLAG_AUCTIONEER=128,EQUIP_ERR_OK=0,SPELL_EFFECT_CREATE_ITEM=24;
constexpr int NULL_BAG=0,NULL_SLOT=0,CMSG_AUCTION_PLACE_BID=1;
struct Guid {uint64 value=0;uint32 GetCounter()const{return uint32(value);}uint64 GetRawValue()const{return value;}
 explicit operator bool()const{return value!=0;}bool operator==(Guid g)const{return value==g.value;}
 bool operator!=(Guid g)const{return !(*this==g);}};
struct Creature {bool world=true;uint32 phase=1;Guid GetGUID(){return {900};}bool IsInWorld(){return world;}
 uint32 GetFaction(){return 1;}uint32 GetPhaseMask(){return phase;}};
struct ItemTemplate {};
struct Item {uint32 entry=2589,count=2,owner=11;uint32 GetEntry(){return entry;}uint32 GetCount(){return count;}
 Guid GetOwnerGUID(){return {owner};}};
struct AuctionEntry {uint32 Id=30,item_template=2589,itemCount=2,startbid=40,buyout=80,bid=0;
 long expire_time=999;Guid owner{11},bidder{0},item_guid{20};};
struct House {AuctionEntry lot;bool present=true;AuctionEntry* GetAuction(uint32 id){return present&&lot.Id==id?&lot:nullptr;}}house;
struct Auctions {Item item;House* GetAuctionsMap(uint32){return &house;}Item* GetAItem(Guid g){return g.value==20?&item:nullptr;}}auctions;
auto* sAuctionMgr=&auctions;
struct Cache {uint32 account=2;uint32 GetCharacterAccountIdByGuid(Guid){return account;}}cache;
auto* sCharacterCache=&cache;
struct Effect {uint32 Effect=SPELL_EFFECT_CREATE_ITEM,ItemType=1251;};
struct SpellInfo {std::array<int,8> Reagent{2589};std::array<uint32,8> ReagentCount{1};std::vector<Effect> effects{{}};
 auto const& GetEffects()const{return effects;}};
struct Spells {SpellInfo spell;SpellInfo heavy{std::array<int,8>{2589},std::array<uint32,8>{2},std::vector<Effect>{{SPELL_EFFECT_CREATE_ITEM,2581}}};
 bool exists=true;SpellInfo* GetSpellInfo(uint32 id){return exists?(id==3275?&spell:(id==3276?&heavy:nullptr)):nullptr;}}spells;
auto* sSpellMgr=&spells;
struct Objects {ItemTemplate item;ItemTemplate* GetItemTemplate(uint32 id){return (id==1251||id==2581)?&item:nullptr;}}objects;
auto* sObjectMgr=&objects;
using ItemPosCountVec=std::vector<int>;
struct WorldPacket {std::vector<uint64> values;explicit WorldPacket(int){}void rpos(int){}
 WorldPacket& operator<<(Guid g){values.push_back(g.value);return *this;}
 WorldPacket& operator<<(uint32 n){values.push_back(n);return *this;}};
struct Player;
struct Session {Player* player=nullptr;uint32 account=1;uint32 GetAccountId(){return account;}
 void HandleAuctionPlaceBid(WorldPacket&);};
struct Activity {bool active=false;bool Active(){return active;}};
struct Authority {uint64 gen=7;uint64 Generation(){return gen;}};
struct Player {Session session;Creature* npc=nullptr;uint32 body=10,money=2000,map=0,phase=1,carried=0,output=0,skill=1,spellId=3275;
 bool moving=false,loot=false,learned=true,profession=true,usable=true,space=true,interactable=true;
 Activity soulGathering;Authority soulChatAuthority;AiMmoAuctionPurchase::Ledger soulAuctionPurchase;
 Player(){session.player=this;}Guid GetGUID(){return {body};}Session* GetSession(){return &session;}
 Guid GetLootGUID(){return {loot?1u:0u};}bool isMoving(){return moving;}
 Creature* GetNPCIfCanInteractWith(Guid g,int flag){return interactable&&g.value==900&&flag==128?npc:nullptr;}
 bool HasSpell(uint32 id){return learned&&id==spellId;}bool HasSkill(uint32 id){return profession&&id==129;}
 int CanUseItem(ItemTemplate const*){return usable?0:1;}uint32 GetSkillValue(uint32){return skill;}
 uint32 GetItemCount(uint32 id,bool bank){assert(!bank);return id==2589?carried:output;}
 int CanStoreNewItem(int,int,ItemPosCountVec&,uint32 id,uint32 count){return space&&id==2589&&count==2?0:1;}
 uint32 GetMoney(){return money;}uint32 GetMapId(){return map;}uint32 GetInstanceId(){return 0;}uint32 GetPhaseMask(){return phase;}
};
struct AI {bool safe=true;Activity auctionTravel;}ai;
AI* GET_PLAYERBOT_AI(Player* p){return p?&ai:nullptr;}
namespace AiMmoAuctionTravel {bool Safe(AI* a){return a&&a->safe;}}
namespace GameTime {struct T{long count(){return 100;}};T GetGameTime(){return {};}}
int dispatched=0;bool reject=false,removeLot=true,pay=true;
void Session::HandleAuctionPlaceBid(WorldPacket& packet){
 ++dispatched;assert(packet.values.size()==3&&packet.values[0]==900&&packet.values[1]==house.lot.Id&&packet.values[2]==80);
 if(reject)return;
 if(pay)player->money-=80;
 if(removeLot)house.present=false;
}
namespace AiMmoAuctionPurchase
''' + native + r'''
struct lua_State {Creature* npc=nullptr;uint32 auction=30;std::string id,snapshot;uint64 deadline=0;
 bool nil=false,result=false;std::variant<double,std::string,bool> last;std::map<std::string,std::variant<double,std::string,bool>> fields;};
void lua_pushnil(lua_State* l){l->nil=true;}void lua_newtable(lua_State*){}
void lua_pushnumber(lua_State* l,double n){l->last=n;}void lua_pushstring(lua_State* l,const char* s){l->last=std::string(s);}
void lua_pushboolean(lua_State* l,bool b){l->last=b;}void lua_setfield(lua_State* l,int,const char* k){l->fields[k]=l->last;}
namespace ALE {
template<class T>T* CHECKOBJ(lua_State* l,int){return l->npc;}
template<class T>T CHECKVAL(lua_State* l,int i){
 if constexpr(std::is_same_v<T,std::string>)return i==2?l->id:l->snapshot;
 else if constexpr(std::is_same_v<T,uint64>||std::is_same_v<T,double>)return static_cast<T>(l->deadline);
 else return l->auction;
}
void Push(lua_State* l,bool b){l->result=b;}
}
namespace LuaPlayer
''' + binding + r'''
int main(){
 std::string cohort="10,11";for(unsigned i=100;i<198;++i)cohort+=","+std::to_string(i);
 setenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS",cohort.c_str(),1);
 setenv("AI_MMO_SOUL_AUCTION_PURCHASE_ENABLED","1",1);
 const std::string boot="00000000-0000-4000-8000-000000000001",id="00000000-0000-4000-8000-000000000002";
 assert(AiMmoContinuousDuel::BindBoot(boot));Player p;Creature npc;p.npc=&npc;
 using namespace AiMmoAuctionPurchase;auto q=Observe(&p,&npc,30);assert(q&&q->required==1&&q->quantity==2);
 lua_State l;l.npc=&npc;LuaPlayer::ReadSoulAuctionPurchaseOffer(&l,&p);
 assert(!l.nil&&std::get<double>(l.fields["excess_quantity"])==1&&std::get<double>(l.fields["deficit_count"])==1);
 p.spellId=3276;auto heavyQ=Observe(&p,&npc,30);assert(heavyQ&&heavyQ->required==2&&heavyQ->recipeSpell==3276&&heavyQ->outputItem==2581);
 lua_State hl;hl.npc=&npc;LuaPlayer::ReadSoulAuctionPurchaseOffer(&hl,&p);
 assert(!hl.nil&&std::get<double>(hl.fields["recipe_spell_id"])==3276&&std::get<double>(hl.fields["output_item_id"])==2581&&std::get<double>(hl.fields["excess_quantity"])==0&&std::get<double>(hl.fields["deficit_count"])==2);
 p.spellId=3275;
 assert(!Observe(nullptr,&npc,30));assert(!Observe(&p,nullptr,30));
 setenv("AI_MMO_SOUL_AUCTION_PURCHASE_ENABLED","0",1);assert(!Observe(&p,&npc,30));setenv("AI_MMO_SOUL_AUCTION_PURCHASE_ENABLED","1",1);
 for(bool* flag:{&p.learned,&p.profession,&p.usable,&p.space,&p.interactable,&npc.world,&ai.safe}){
  *flag=false;assert(!Observe(&p,&npc,30));*flag=true;
 }
 for(bool* flag:{&p.moving,&p.loot,&p.soulGathering.active,&ai.auctionTravel.active}){
  *flag=true;assert(!Observe(&p,&npc,30));*flag=false;
 }
 p.body=12;assert(!Observe(&p,&npc,30));p.body=10;
 p.carried=1;assert(!Observe(&p,&npc,30));p.carried=0;p.output=1;assert(!Observe(&p,&npc,30));p.output=0;
 cache.account=1;assert(!Observe(&p,&npc,30));cache.account=0;assert(!Observe(&p,&npc,30));cache.account=2;
 p.money=1079;assert(!Observe(&p,&npc,30));p.money=2000;
 house.lot.bidder={12};assert(!Observe(&p,&npc,30));house.lot.bidder={0};
 house.lot.owner={12};assert(!Observe(&p,&npc,30));house.lot.owner={11};
 house.lot.expire_time=160;assert(!Observe(&p,&npc,30));house.lot.expire_time=999;
 spells.spell.Reagent[1]=2592;spells.spell.ReagentCount[1]=1;assert(!Observe(&p,&npc,30));spells.spell.Reagent[1]=0;
 spells.spell.effects[0].ItemType=1252;assert(!Observe(&p,&npc,30));spells.spell.effects[0].ItemType=1251;
 auto deadline=q->observed+60000;
 assert(!Submit(&p,&npc,30,id,"changed",deadline));assert(!Submit(&p,&npc,30,"invalid",q->snapshot,deadline));
 assert(!Submit(&p,&npc,30,id,q->snapshot,q->observed));assert(!Submit(&p,&npc,30,id,q->snapshot,deadline+60000));
 p.money=1999;assert(!Submit(&p,&npc,30,id,q->snapshot,deadline));p.money=2000;
 p.soulChatAuthority.gen++;assert(!Submit(&p,&npc,30,id,q->snapshot,deadline));p.soulChatAuthority.gen--;
 p.map=1;assert(!Submit(&p,&npc,30,id,q->snapshot,deadline));p.map=0;
 l.id=id;l.snapshot=q->snapshot;l.deadline=deadline;LuaPlayer::SubmitSoulAuctionPurchase(&l,&p);
 assert(l.result&&dispatched==1&&p.money==1920&&!house.present);
 lua_State w;LuaPlayer::ReadSoulAuctionPurchaseWitness(&w,&p);
 assert(!w.nil&&std::get<double>(w.fields["wallet_after_copper"])==1920&&!std::get<bool>(w.fields["durability_verified"]));
 house.present=true;Player restart;restart.npc=&npc;auto fresh=Observe(&restart,&npc,30);assert(fresh);
 assert(!Submit(&restart,&npc,30,boot,fresh->snapshot,deadline));assert(dispatched==1);
 // A rejecting native handler consumes its attempt but supplies no receipt.
 house.lot.Id=31;reject=true;fresh=Observe(&restart,&npc,31);assert(fresh);
 assert(Submit(&restart,&npc,31,id,fresh->snapshot,deadline));
 assert(!restart.soulAuctionPurchase.Read(31,10,7,boot,AiMmoContinuousDuel::Now()));
 assert(!Submit(&restart,&npc,31,boot,fresh->snapshot,deadline));
 // Wallet change alone and removal alone cannot become native payment proof.
 reject=false;house.lot.Id=32;removeLot=false;fresh=Observe(&restart,&npc,32);assert(fresh);
 assert(Submit(&restart,&npc,32,id,fresh->snapshot,deadline));
 assert(!restart.soulAuctionPurchase.Read(32,10,7,boot,AiMmoContinuousDuel::Now()));
 house.lot.Id=33;removeLot=true;pay=false;fresh=Observe(&restart,&npc,33);assert(fresh);
 assert(Submit(&restart,&npc,33,id,fresh->snapshot,deadline));
 assert(!restart.soulAuctionPurchase.Read(33,10,7,boot,AiMmoContinuousDuel::Now()));
 p.soulChatAuthority.gen++;lua_State stale;LuaPlayer::ReadSoulAuctionPurchaseWitness(&stale,&p);assert(stale.nil);
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-purchase-native-') as directory:
    path=Path(directory)
    (path/'test.cpp').write_text(source.replace('/azerothcore/env/dist/logs',directory))
    subprocess.run(['c++','-std=c++17','-pthread','-Wall','-Wextra','-Werror','-I'+str(root/'runtime/native'),
                    str(path/'test.cpp'),'-o',str(path/'test')],check=True)
    subprocess.run([str(path/'test')],check=True)
print('PASS actual native buyer opportunity, packet, payment witness, Lua bindings and restart tombstones')
