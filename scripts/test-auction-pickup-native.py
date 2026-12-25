"""Exercise the actual pickup quote, packet, witness, Lua and restart boundary."""
from pathlib import Path
import subprocess
import tempfile

root=Path(__file__).resolve().parents[1]
native=(root/'runtime/native/AiMmoAuctionPickupNative.h').read_text().split('namespace AiMmoAuctionPickup',1)[1]
binding=(root/'runtime/native/AiMmoAuctionPickupLua.h').read_text().split('namespace LuaPlayer',1)[1]
for patch in ('azerothcore-auction-pickup.patch','mod-ale-auction-pickup.patch'):
    subprocess.run(['git','apply','--numstat','runtime/patches/'+patch],cwd=root,check=True)
source=r'''
#include "AiMmoAuctionPickup.h"
#include <cassert>
#include <cmath>
#include <vector>
#include <map>
#include <variant>
#include <fcntl.h>
#include <unistd.h>
#include <type_traits>
using uint8=uint8_t;using uint16=uint16_t;using uint32=uint32_t;using uint64=uint64_t;
constexpr int MAIL_AUCTION=2,MAIL_STATE_DELETED=5,GAMEOBJECT_TYPE_MAILBOX=19,CMSG_MAIL_TAKE_ITEM=100,EQUIP_ERR_OK=0;
constexpr int NULL_BAG=0,NULL_SLOT=0,INVENTORY_SLOT_BAG_0=255,INVENTORY_SLOT_ITEM_START=23,INVENTORY_SLOT_ITEM_END=39;
constexpr int INVENTORY_SLOT_BAG_START=19,INVENTORY_SLOT_BAG_END=23;
struct Guid {uint64 value=0;uint32 GetCounter()const{return uint32(value);}uint64 GetRawValue()const{return value;}
 explicit operator bool()const{return value!=0;}bool operator==(Guid g)const{return value==g.value;}
 bool operator!=(Guid g)const{return value!=g.value;}};
struct GameObject {bool world=true;Guid GetGUID(){return {900};}bool IsInWorld(){return world;}uint32 GetPhaseMask(){return 1;}};
struct Item {uint32 guid=20,entry=2589,count=2,owner=10;bool bag=false;
 Guid GetGUID(){return {guid};}uint32 GetEntry(){return entry;}uint32 GetCount(){return count;}
 Guid GetOwnerGUID(){return {owner};}bool IsBag(){return bag;}};
struct MailItem {uint32 item_guid=20;};
struct Mail {uint32 messageID=40,receiver=10,COD=0,money=0;int messageType=2,state=0;
 long deliver_time=90,expire_time=999;std::vector<MailItem> items{{}};
 std::string subject="2589:0:1:30:2",body=" b:80:80:0:0:0:0";};
struct Destination {uint16 pos=uint16(255*256+23);uint32 count=2;};using ItemPosCountVec=std::vector<Destination>;
struct WorldPacket {std::vector<uint64> values;explicit WorldPacket(int){}void rpos(int){}
 WorldPacket& operator<<(Guid g){values.push_back(g.value);return *this;}
 WorldPacket& operator<<(uint32 n){values.push_back(n);return *this;}};
struct Player;
struct Session {Player* p=nullptr;bool allow=true;bool CanOpenMailBox(Guid g){return allow&&g.value==900;}
 void HandleMailTakeItem(WorldPacket&);};
struct Activity {bool active=false;bool Active(){return active;}};
struct Authority {uint64 gen=7;uint64 Generation(){return gen;}};
struct Player {Session session;Mail mail;Item item,bag;GameObject* box=nullptr;std::vector<Mail*> mails;
 uint32 body=10,money=1920,carried=0,map=0,phase=1;uint16 position=uint16(255*256+23);
 bool moving=false,loot=false,space=true,occupied=false,inMail=true,inBag=false,split=false;
 Activity soulGathering;Authority soulChatAuthority;AiMmoAuctionPickup::Ledger soulAuctionPickup;
 Player(){session.p=this;mails={&mail};bag.bag=true;bag.guid=99;}
 Guid GetGUID(){return {body};}Session* GetSession(){return &session;}Guid GetLootGUID(){return {loot?1u:0u};}
 bool isMoving(){return moving;}GameObject* GetGameObjectIfCanInteractWith(Guid g,int type){return g.value==900&&type==19?box:nullptr;}
 auto const& GetMails(){return mails;}Mail* GetMail(uint32 id){return id==mail.messageID?&mail:nullptr;}
 Item* GetMItem(uint32 id){return inMail&&item.guid==id?&item:nullptr;}
 int CanStoreItem(int,int,ItemPosCountVec& dest,Item*,bool){dest.push_back({position,2});if(split)dest.push_back({position,1});return space?0:1;}
 Item* GetItemByPos(uint16 pos){return pos==position&&(inBag||occupied)?&item:nullptr;}
 Item* GetItemByPos(int bagSlot,int slot){return bagSlot==255&&slot==19?&bag:nullptr;}
 uint32 GetMoney(){return money;}uint32 GetItemCount(uint32 id,bool bank){assert(id==2589&&!bank);return carried;}
 uint32 GetMapId(){return map;}uint32 GetInstanceId(){return 0;}uint32 GetPhaseMask(){return phase;}
};
struct AI {bool safe=true;Activity auctionTravel;}ai;
AI* GET_PLAYERBOT_AI(Player* p){return p?&ai:nullptr;}
namespace AiMmoAuctionTravel {bool Safe(AI* a){return a&&a->safe;}}
namespace GameTime {struct T{long count(){return 100;}};T GetGameTime(){return {};}}
int dispatched=0;bool reject=false,keepAttachment=false,gain=true,charge=false;
void Session::HandleMailTakeItem(WorldPacket& packet){
 ++dispatched;assert(packet.values.size()==3&&packet.values[0]==900&&packet.values[1]==p->mail.messageID&&packet.values[2]==20);
 if(reject)return;
 if(!keepAttachment){p->mail.items.clear();p->inMail=false;}
 p->inBag=true;if(gain)p->carried+=2;if(charge)--p->money;
}
namespace AiMmoAuctionPickup
''' + native + r'''
struct lua_State {GameObject* box=nullptr;uint32 auction=30;std::string id,snapshot;uint64 deadline=0;
 bool nil=false,result=false;std::variant<double,std::string,bool> last;std::map<std::string,std::variant<double,std::string,bool>> fields;};
void lua_pushnil(lua_State* l){l->nil=true;}void lua_newtable(lua_State*){}
void lua_pushnumber(lua_State* l,double n){l->last=n;}void lua_pushstring(lua_State* l,const char* s){l->last=std::string(s);}
void lua_pushboolean(lua_State* l,bool b){l->last=b;}void lua_setfield(lua_State* l,int,const char* k){l->fields[k]=l->last;}
namespace ALE {
template<class T>T* CHECKOBJ(lua_State* l,int){return l->box;}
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
 setenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS",cohort.c_str(),1);setenv("AI_MMO_SOUL_AUCTION_PICKUP_ENABLED","1",1);
 const std::string boot="00000000-0000-4000-8000-000000000001",id="00000000-0000-4000-8000-000000000002";
 assert(AiMmoContinuousDuel::BindBoot(boot));Player p;GameObject box;p.box=&box;
 using namespace AiMmoAuctionPickup;auto q=Observe(&p,&box,30);assert(q&&q->receipt.mail==40);
 lua_State l;l.box=&box;LuaPlayer::ReadSoulAuctionPickupOffer(&l,&p);
 assert(!l.nil&&std::get<double>(l.fields["item_guid"])==20&&std::get<double>(l.fields["slot"])==23);
 assert(!Observe(nullptr,&box,30));assert(!Observe(&p,nullptr,30));assert(!Observe(&p,&box,31));
 setenv("AI_MMO_SOUL_AUCTION_PICKUP_ENABLED","0",1);assert(!Observe(&p,&box,30));setenv("AI_MMO_SOUL_AUCTION_PICKUP_ENABLED","1",1);
 for(bool* flag:{&p.space,&p.session.allow,&box.world,&ai.safe}){*flag=false;assert(!Observe(&p,&box,30));*flag=true;}
 for(bool* flag:{&p.moving,&p.loot,&p.soulGathering.active,&ai.auctionTravel.active,&p.occupied,&p.split}){
  *flag=true;assert(!Observe(&p,&box,30));*flag=false;
 }
 p.body=12;assert(!Observe(&p,&box,30));p.body=10;
 for(uint32* field:{&p.mail.money,&p.mail.COD}){*field=1;assert(!Observe(&p,&box,30));*field=0;}
 p.mail.receiver=11;assert(!Observe(&p,&box,30));p.mail.receiver=10;
 p.item.owner=11;assert(!Observe(&p,&box,30));p.item.owner=10;
 p.item.count=3;assert(!Observe(&p,&box,30));p.item.count=2;
 p.mail.deliver_time=101;assert(!Observe(&p,&box,30));p.mail.deliver_time=90;
 p.mail.expire_time=100;assert(!Observe(&p,&box,30));p.mail.expire_time=999;
 p.mail.items.push_back({21});assert(!Observe(&p,&box,30));p.mail.items.pop_back();
 p.mail.body="c:80:80:0:0:0:0";assert(!Observe(&p,&box,30));p.mail.body="b:80:80:0:0:0:0";
 p.position=uint16(255*256+39);assert(!Observe(&p,&box,30));p.position=uint16(19*256+2);
 auto bagged=Observe(&p,&box,30);assert(bagged&&bagged->receipt.bagGuid==99&&bagged->receipt.slot==2);
 p.bag.bag=false;assert(!Observe(&p,&box,30));p.bag.bag=true;p.position=uint16(255*256+23);
 auto deadline=q->receipt.observed+60000;
 assert(!Submit(&p,&box,30,id,"other",deadline));assert(!Submit(&p,&box,30,"invalid",q->receipt.snapshot,deadline));
 assert(!Submit(&p,&box,30,id,q->receipt.snapshot,q->receipt.observed));
 p.soulChatAuthority.gen++;assert(!Submit(&p,&box,30,id,q->receipt.snapshot,deadline));p.soulChatAuthority.gen--;
 p.map=1;assert(!Submit(&p,&box,30,id,q->receipt.snapshot,deadline));p.map=0;
 l.id=id;l.snapshot=q->receipt.snapshot;l.deadline=deadline;LuaPlayer::SubmitSoulAuctionPickup(&l,&p);
 assert(l.result&&dispatched==1&&p.carried==2&&p.inBag&&!p.inMail);
 lua_State w;LuaPlayer::ReadSoulAuctionPickupWitness(&w,&p);
 assert(!w.nil&&std::get<double>(w.fields["carried_after"])==2&&!std::get<bool>(w.fields["durability_verified"]));
 Player restart;restart.box=&box;auto fresh=Observe(&restart,&box,30);assert(fresh);
 assert(!Submit(&restart,&box,30,boot,fresh->receipt.snapshot,deadline));assert(dispatched==1);
 // Reject, retained attachment, no gain and changed money never yield custody.
 for(unsigned mode=0;mode<4;++mode){
  Player failed;failed.box=&box;failed.mail.messageID=41+mode;
  reject=mode==0;keepAttachment=mode==1;gain=mode!=2;charge=mode==3;
  auto offer=Observe(&failed,&box,30);assert(offer);
  assert(Submit(&failed,&box,30,id,offer->receipt.snapshot,deadline));
  assert(!failed.soulAuctionPickup.Read(30,10,7,boot,AiMmoContinuousDuel::Now()));
  if(mode==0)assert(!Submit(&failed,&box,30,boot,offer->receipt.snapshot,deadline));
 }
 p.soulChatAuthority.gen++;lua_State stale;LuaPlayer::ReadSoulAuctionPickupWitness(&stale,&p);assert(stale.nil);
 assert(!Parse("2589:0:2:30:2","b:80:80:0:0:0:0"));assert(!Parse("2589:0:1:30:2","b:79:80:0:0:0:0"));
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-pickup-native-') as directory:
    path=Path(directory)
    (path/'test.cpp').write_text(source.replace('/azerothcore/env/dist/logs',directory))
    subprocess.run(['c++','-std=c++17','-pthread','-Wall','-Wextra','-Werror','-I'+str(root/'runtime/native'),
                    str(path/'test.cpp'),'-o',str(path/'test')],check=True)
    subprocess.run([str(path/'test')],check=True)
print('PASS actual native pickup offer, packet, exact item custody, Lua bindings and persistent restart tombstones')
