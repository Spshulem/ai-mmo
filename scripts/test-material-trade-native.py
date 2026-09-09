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
#include "AiMmoTradeCompletion.h"
using uint8=uint8_t;using uint32=uint32_t;using uint64=uint64_t;
struct ObjectGuid {uint32 value;uint32 GetCounter()const{return value;}bool operator==(ObjectGuid b)const{return value==b.value;}bool operator!=(ObjectGuid b)const{return !(*this==b);}};
enum {CMSG_INITIATE_TRADE,CMSG_BEGIN_TRADE,CMSG_SET_TRADE_ITEM,CMSG_SET_TRADE_GOLD,CMSG_ACCEPT_TRADE};
enum TradeSlots {TRADE_SLOT_COUNT=7};
struct WorldPacket {std::vector<uint32> values;WorldPacket(int,int=0){} WorldPacket& operator<<(uint32 v){values.push_back(v);return *this;} WorldPacket& operator<<(ObjectGuid v){return *this<<v.value;}};
struct Item {uint32 count=5;ObjectGuid owner{1};ObjectGuid GetOwnerGUID(){return owner;}uint32 GetEntry(){return 2589;}uint32 GetCount(){return count;}uint8 GetBagSlot(){return 0;}uint8 GetSlot(){return 20;}bool CanBeTraded(bool,bool){return true;}bool IsInTrade(){return false;}};
struct Player;
struct TradeData {Player* peer;Item* item=nullptr;uint32 money=0;bool accepted=false;std::shared_ptr<AiMmoTradeCompletion> completion;
 Player* GetTrader(){return peer;}uint32 GetMoney(){return money;}uint32 GetSpell(){return 0;}Item* GetItem(TradeSlots slot){return int(slot)==0?item:nullptr;}
 std::shared_ptr<AiMmoTradeCompletion const> ObserveAiMmoCompletion(){completion=std::make_shared<AiMmoTradeCompletion>();return completion;}};
struct WorldSession {Player* player;bool bot=true;bool IsBot(){return bot;}
 void HandleInitiateTradeOpcode(WorldPacket&);void HandleBeginTradeOpcode(WorldPacket&){}void HandleSetTradeItemOpcode(WorldPacket&);
 void HandleSetTradeGoldOpcode(WorldPacket&);void HandleAcceptTradeOpcode(WorldPacket&);};
struct Player {uint32 guid,gold,items;bool moving=false,combat=false;TradeData* trade=nullptr;Item* item=nullptr;WorldSession session{this};
 WorldSession* GetSession(){return &session;}bool IsInWorld(){return true;}bool IsAlive(){return true;}bool IsInCombat(){return combat;}bool isMoving(){return moving;}
 bool IsInFlight(){return false;}TradeData* GetTradeData(){return trade;}bool IsNonMeleeSpellCast(bool){return false;}ObjectGuid GetGUID(){return {guid};}
 uint32 GetTeamId(){return 0;}bool IsWithinDistInMap(Player*,float,bool){return true;}uint32 GetItemCount(uint32){return items;}uint32 GetMoney(){return gold;}
 Item* GetItemByGuid(ObjectGuid g){return g.value==100?item:nullptr;}static bool IsInventoryPos(uint8,uint8){return true;}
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
int main(){
 using namespace AiMmoMaterialTrade;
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
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-native-material-') as directory:
    tmp = Path(directory)
    (tmp / 'stub.h').write_text(stub)
    for header in ['Player.h','Item.h','TradeData.h','WorldSession.h','WorldPacket.h','Opcodes.h']:
        (tmp / header).write_text('#include "stub.h"\n')
    (tmp / 'test.cpp').write_text(test)
    subprocess.run(['c++','-std=c++17','-Wall','-Wextra','-Werror','-Wno-missing-field-initializers',
                    '-I',str(tmp),'-I',str(root / 'runtime/native'),str(tmp / 'test.cpp'),'-o',str(tmp / 'test')],check=True)
    subprocess.run([str(tmp / 'test')],check=True)
print('PASS: native trade helper guards, ordinary handler sequence, exact stack/payment, pending commit and one-shot rejection')
