"""Compile the real transfer helper with native doubles; not gameplay proof."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
stub = r'''
#pragma once
#include <cstdint>
#include <memory>
#include <vector>
#include <map>
#include "AiMmoTradeCompletion.h"
using uint8=uint8_t;using uint16=uint16_t;using uint32=uint32_t;using uint64=uint64_t;
enum {INVENTORY_SLOT_BAG_0=255,INVENTORY_SLOT_ITEM_START=23,INVENTORY_SLOT_ITEM_END=25,INVENTORY_SLOT_BAG_START=19,INVENTORY_SLOT_BAG_END=20,EQUIP_ERR_OK=0};
struct ItemPosCount {uint16 pos;uint32 count;};
using ItemPosCountVec=std::vector<ItemPosCount>;
struct Bag {uint32 GetBagSize(){return 2;}};
struct ObjectGuid {uint32 value;uint32 GetCounter()const{return value;}bool operator==(ObjectGuid b)const{return value==b.value;}bool operator!=(ObjectGuid b)const{return !(*this==b);}};
enum {CMSG_INITIATE_TRADE,CMSG_BEGIN_TRADE,CMSG_SET_TRADE_ITEM,CMSG_SET_TRADE_GOLD,CMSG_ACCEPT_TRADE};
enum TradeSlots {TRADE_SLOT_COUNT=7};
struct WorldPacket {std::vector<uint32> values;WorldPacket(int,int=0){} WorldPacket& operator<<(uint32 v){values.push_back(v);return *this;} WorldPacket& operator<<(ObjectGuid v){return *this<<v.value;}};
struct Item {uint32 count=5;ObjectGuid owner{1};uint32 guid=100;uint8 bag=255,slot=23;
 bool bound=false,accountBound=false,tradable=true,inTrade=false;
 ObjectGuid GetGUID(){return {guid};}ObjectGuid GetOwnerGUID(){return owner;}uint32 GetEntry(){return 2589;}uint32 GetCount(){return count;}
 uint8 GetBagSlot(){return bag;}uint8 GetSlot(){return slot;}bool CanBeTraded(bool,bool){return tradable;}bool IsInTrade(){return inTrade;}
 bool IsSoulBound(){return bound;}bool IsBoundAccountWide(){return accountBound;}};
struct Player;
struct TradeData {Player* peer;Item* item=nullptr;uint32 money=0;bool accepted=false;std::shared_ptr<AiMmoTradeCompletion> completion;
 Player* GetTrader(){return peer;}uint32 GetMoney(){return money;}uint32 GetSpell(){return 0;}Item* GetItem(TradeSlots slot){return int(slot)==0?item:nullptr;}
 std::shared_ptr<AiMmoTradeCompletion const> ObserveAiMmoCompletion(){completion=std::make_shared<AiMmoTradeCompletion>();return completion;}};
struct WorldSession {Player* player;bool bot=true;bool IsBot(){return bot;}
 void HandleInitiateTradeOpcode(WorldPacket&);void HandleBeginTradeOpcode(WorldPacket&){}void HandleSetTradeItemOpcode(WorldPacket&);
 void HandleSetTradeGoldOpcode(WorldPacket&);void HandleAcceptTradeOpcode(WorldPacket&);};
struct Player {uint32 guid,gold,items;bool moving=false,combat=false;TradeData* trade=nullptr;Item* item=nullptr;WorldSession session{this};
 bool quest=false,hasBag=false,rejectStorage=false,badPlan=false;int splitMode=0,splits=0;Bag bag;Item prepared;
 std::map<uint16,Item*> inventory;
 bool HasQuestForItem(uint32){return quest;}Bag* GetBagByPos(uint8){return hasBag?&bag:nullptr;}
 Item* GetItemByPos(uint16 pos){auto it=inventory.find(pos);return it==inventory.end()?nullptr:it->second;}
 Item* GetItemByPos(uint8 b,uint8 s){return GetItemByPos(uint16(b)<<8|s);}
 int CanStoreItem(uint8 b,uint8 s,ItemPosCountVec& plan,uint32,uint32 count,Item*,bool){
  if(rejectStorage)return 1;
  plan.push_back({uint16((uint16(b)<<8|s)+(badPlan?1:0)),count});return EQUIP_ERR_OK;}
 void SplitItem(uint16 source,uint16 dest,uint32 count){++splits;if(splitMode==1)return;
  auto* original=GetItemByPos(source);prepared=*original;prepared.guid=101;prepared.count=count;prepared.bag=dest>>8;prepared.slot=dest&255;
  original->count-=count;inventory[dest]=&prepared;
  if(splitMode==2)++items;
  if(splitMode==3)++gold;
  if(splitMode==4)prepared.guid=original->guid;
  if(splitMode==5)prepared.owner={99};
  if(splitMode==6)++prepared.count;
  if(splitMode==7)++original->count;}
 WorldSession* GetSession(){return &session;}bool IsInWorld(){return true;}bool IsAlive(){return true;}bool IsInCombat(){return combat;}bool isMoving(){return moving;}
 bool IsInFlight(){return false;}TradeData* GetTradeData(){return trade;}bool IsNonMeleeSpellCast(bool){return false;}ObjectGuid GetGUID(){return {guid};}
 uint32 GetTeamId(){return 0;}bool IsWithinDistInMap(Player*,float,bool){return true;}uint32 GetItemCount(uint32){return items;}uint32 GetMoney(){return gold;}
 Item* GetItemByGuid(ObjectGuid g){return g.value==100?item:nullptr;}static bool IsInventoryPos(uint8 b,uint8 s){return (b==255&&s>=23&&s<25)||(b==19&&s<2);}
 void TradeCancel(bool){if(trade){Player* peer=trade->peer;delete trade;trade=nullptr;delete peer->trade;peer->trade=nullptr;}}
};
inline Player* recipient=nullptr;
inline int starts=0,accepts=0;inline bool rejectItem=false;
inline std::shared_ptr<AiMmoTradeCompletion> pending;
inline void WorldSession::HandleInitiateTradeOpcode(WorldPacket&){++starts;player->trade=new TradeData{recipient};recipient->trade=new TradeData{player};}
inline void WorldSession::HandleSetTradeItemOpcode(WorldPacket&){if(!rejectItem)player->trade->item=player->item;}
inline void WorldSession::HandleSetTradeGoldOpcode(WorldPacket& p){player->trade->money=p.values[0];}
inline void WorldSession::HandleAcceptTradeOpcode(WorldPacket&){++accepts;auto* t=player->trade;t->accepted=true;auto* peer=t->peer;
 if(peer->trade->accepted){Player* supplier=peer;pending=supplier->trade->completion;
 supplier->items-=supplier->item->count;player->items+=supplier->item->count;supplier->gold+=t->money;player->gold-=t->money;
 supplier->item->owner=player->GetGUID();player->TradeCancel(true);}}
'''
test = r'''
#include "AiMmoMaterialTrade.h"
#include <cassert>
#include <map>
struct lua_State {void* memory=nullptr;Player* recipient=nullptr;Item* item=nullptr;std::string trial;
 std::string top;std::map<std::string,std::string> fields;int(*reader)(lua_State*)=nullptr;};
void* lua_touserdata(lua_State* l,int){return l->memory;}int lua_upvalueindex(int n){return n;}
int lua_gettop(lua_State*){return 5;}
void lua_newtable(lua_State* l){l->top="table";}void lua_pushboolean(lua_State* l,bool b){l->top=b?"true":"false";}
void lua_setfield(lua_State* l,int,const char* name){l->fields[name]=l->top;}
void lua_pushstring(lua_State* l,const char* s){l->top=s;}void lua_pushnumber(lua_State* l,double n){l->top=std::to_string(n);}
void lua_pushnil(lua_State* l){l->top="nil";}void* lua_newuserdata(lua_State* l,size_t n){return l->memory=std::malloc(n);}
int luaL_newmetatable(lua_State*,const char*){return 1;}void lua_pushcfunction(lua_State*,int(*)(lua_State*)){}
void lua_setmetatable(lua_State*,int){}void lua_pushcclosure(lua_State* l,int(*f)(lua_State*),int){l->reader=f;}
namespace ALE {
template<class T>T* CHECKOBJ(lua_State*,int);
template<>Player* CHECKOBJ<Player>(lua_State* l,int){return l->recipient;}
template<>Item* CHECKOBJ<Item>(lua_State* l,int){return l->item;}
template<class T>T CHECKVAL(lua_State*,int);
template<>uint32 CHECKVAL<uint32>(lua_State*,int n){return n==4?5:n==5?20:n==6?2:100;}
template<>std::string CHECKVAL<std::string>(lua_State* l,int){return l->trial;}
}
#include "AiMmoMaterialTradeLua.h"
int main(){
 using namespace AiMmoMaterialTrade;
 std::string trial="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
 setenv("LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID",trial.c_str(),1);setenv("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED","1",1);
 setenv("LIVING_WORLD_MATERIAL_TRADE_SUPPLIER_GUID","1",1);setenv("LIVING_WORLD_MATERIAL_TRADE_ITEM_ID","2589",1);
 auto preparation=[&](int scenario){
  Item source;source.count=10;Player p{1,100,10};p.item=&source;p.inventory[0xff17]=&source;
  uint32 count=5,reserve=5;std::string scope=trial;
  if(scenario==1)source.count=5;
  if(scenario==2)reserve=6;
  if(scenario==3)source.bound=true;
  if(scenario==4)source.accountBound=true;
  if(scenario==5)p.quest=true;
  if(scenario==6)source.tradable=false;
  if(scenario==7)source.inTrade=true;
  if(scenario==8)source.bag=0;
  if(scenario==9)source.owner={2};
  if(scenario==10)scope="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  if(scenario==11)p.inventory[0xff18]=&source; // Full backpack, no bags.
  if(scenario==12){p.inventory[0xff18]=&source;p.hasBag=true;p.rejectStorage=true;}
  if(scenario==13)p.badPlan=true;
  if(scenario>=14&&scenario<=20)p.splitMode=scenario-13;
  if(scenario==21){p.inventory[0xff18]=&source;p.hasBag=true;}
  if(scenario==22)count=0;
  if(scenario==23)count=21;
  if(scenario==24)p.moving=true;
  if(scenario==25)p.session.bot=false;
  if(scenario==26)count=11;
  auto* result=PrepareStack(&p,&source,count,reserve,scope);
  if(scenario==0||scenario==21){assert(result==&p.prepared&&p.splits==1);assert(source.count==5&&result->count==5&&p.items==10&&p.gold==100);
   assert(result->GetGUID()!=source.GetGUID());assert(result->bag==(scenario==21?19:255));}
  else if(scenario==1){assert(result==&source&&p.splits==0);}
  else {assert(!result);assert(p.splits==(scenario>=14&&scenario<=20?1:0));}
 };
 for(int scenario=0;scenario<=26;++scenario)preparation(scenario);
 unsetenv("LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID");
 Item stock;Player supplier{1,100,7},buyer{2,120,1};supplier.item=&stock;recipient=&buyer;
 Terms t{"11111111-1111-4111-8111-111111111111",{100},2589,5,20,2,100};
 assert(!Execute(&supplier,&buyer,t).attempted);
 setenv("LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID",t.trial.c_str(),1);setenv("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED","1",1);
 setenv("LIVING_WORLD_MATERIAL_TRADE_SUPPLIER_GUID","1",1);setenv("LIVING_WORLD_MATERIAL_TRADE_RECIPIENT_GUID","2",1);
 buyer.session.bot=false;assert(!Execute(&supplier,&buyer,t).attempted);buyer.session.bot=true;
 supplier.moving=true;assert(!Execute(&supplier,&buyer,t).attempted);supplier.moving=false;
 buyer.gold=119;assert(!Execute(&supplier,&buyer,t).attempted);buyer.gold=120;
 stock.count=4;assert(!Execute(&supplier,&buyer,t).attempted);stock.count=5;
 auto result=Execute(&supplier,&buyer,t);assert(result.attempted&&result.completion&&starts==1&&accepts==2);
 assert(result.before.supplierItems==7&&result.after.supplierItems==2&&result.after.recipientItems==6);
 assert(result.after.supplierGold==120&&result.after.recipientGold==100);
 assert(result.completion->Read()==AiMmoTradeCompletion::State::Pending);pending->Complete(true);
 assert(result.completion->Read()==AiMmoTradeCompletion::State::Committed);
 // Restore fixture state only to exercise duplicate prevention, not real inventory.
 supplier.items=7;buyer.items=1;supplier.gold=100;buyer.gold=120;stock.owner={1};
 assert(!Execute(&supplier,&buyer,t).attempted&&starts==1);
 t.trial="22222222-2222-4222-8222-222222222222";setenv("LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID",t.trial.c_str(),1);
 rejectItem=true;auto rejected=Execute(&supplier,&buyer,t);assert(rejected.attempted&&accepts==2&&!supplier.trade&&!buyer.trade);
 assert(rejected.completion->Read()==AiMmoTradeCompletion::State::Pending);
 assert(!Execute(&supplier,&buyer,t).attempted&&starts==2);
 rejectItem=false;lua_State l;l.recipient=&buyer;l.item=&stock;l.trial="33333333-3333-4333-8333-333333333333";
 setenv("LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID",l.trial.c_str(),1);
 assert(LuaPlayer::StartMaterialTrade(&l,&supplier)==1&&l.reader);
 l.reader(&l);assert(l.fields["attempted"]=="true"&&l.fields["persistence"]=="pending");
 pending->Complete(true);l.reader(&l);assert(l.fields["persistence"]=="committed");
 LuaPlayer::DestroyMaterialTrade(&l);std::free(l.memory);
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-native-material-') as directory:
    tmp = Path(directory)
    (tmp / 'stub.h').write_text(stub)
    for header in ['Player.h','Item.h','Bag.h','TradeData.h','WorldSession.h','WorldPacket.h','Opcodes.h']:
        (tmp / header).write_text('#include "stub.h"\n')
    (tmp / 'test.cpp').write_text(test)
    subprocess.run(['c++','-std=c++17','-Wall','-Wextra','-Werror','-Wno-missing-field-initializers',
                    '-I',str(tmp),'-I',str(root / 'runtime/native'),str(tmp / 'test.cpp'),'-o',str(tmp / 'test')],check=True)
    subprocess.run([str(tmp / 'test')],check=True)
print('PASS: 27 stack preparation cases, native trade guards, ordinary handler sequence, exact payment, pending commit and one-shot rejection')
