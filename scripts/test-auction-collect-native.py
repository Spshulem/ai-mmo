"""Compile actual offer/submit/Lua code with deterministic native surface fakes."""
from pathlib import Path
import subprocess
import tempfile

root=Path(__file__).resolve().parents[1]
native=(root/'runtime/native/AiMmoAuctionCollectNative.h').read_text().split('namespace AiMmoAuctionCollect',1)[1]
binding=(root/'runtime/native/AiMmoAuctionCollectLua.h').read_text().split('namespace LuaPlayer',1)[1]
hook=(root/'runtime/patches/azerothcore-auction-collection-witness.patch').read_text().split('@@ -1,27 +1,41 @@\n',1)[1].split(' //called when player lists',1)[0]
hook='\n'.join(line[1:] for line in hook.splitlines() if line.startswith(('+',' ')))
subprocess.run(['git','apply','--numstat','runtime/patches/mod-ale-auction-collection-execution.patch'],cwd=root,check=True)
source=r'''
#include "AiMmoAuctionCollection.h"
#include <cassert>
#include <cmath>
#include <vector>
#include <map>
#include <variant>
#include <fcntl.h>
#include <unistd.h>
#include <type_traits>
using uint32=uint32_t;using uint64=uint64_t;
constexpr int MAIL_AUCTION=2,MAIL_STATE_DELETED=5,GAMEOBJECT_TYPE_MAILBOX=19,CMSG_MAIL_TAKE_MONEY=100;
constexpr uint32 MAX_MONEY_AMOUNT=0x7fffffff;
constexpr int MAIL_MONEY_TAKEN=1,MAIL_ERR_EQUIP_ERROR=2,EQUIP_ERR_TOO_MUCH_GOLD=3,MAIL_STATE_CHANGED=4,MAIL_OK=5;
struct Guid {uint64 value;uint32 GetCounter()const{return uint32(value);}uint64 GetRawValue()const{return value;}
 operator bool()const{return value!=0;}};
struct GameObject {uint64 id=999;bool world=true;Guid GetGUID(){return {id};}bool IsInWorld(){return world;}
 uint32 GetPhaseMask(){return 1;}};
struct Mail {uint32 messageID=41,receiver=10,COD=0,money=86;int messageType=2,state=0;
 long deliver_time=90,expire_time=200;std::vector<int> items;
 std::string subject="2589:0:2:30:2",body="b:80:80:10:4:0:0";};
struct WorldPacket {std::vector<uint64> values;explicit WorldPacket(int){}void rpos(int){}
 WorldPacket& operator<<(Guid g){values.push_back(g.value);return *this;}
 WorldPacket& operator<<(uint32 n){values.push_back(n);return *this;}};
struct Player;
struct Session {Player* p=nullptr;bool allow=true;bool IsBot(){return true;}bool CanOpenMailBox(Guid g){return allow&&g.value==999;}
 void HandleMailTakeMoney(WorldPacket& packet);};
struct Activity {bool active=false;bool Active(){return active;}};
struct Authority {uint64 gen=7;uint64 Generation(){return gen;}};
using CharacterDatabaseTransaction=int;
struct Database {int commits=0;int BeginTransaction(){return 1;}void CommitTransaction(int){++commits;}}CharacterDatabase;
struct Player {Session session;Mail mail;std::vector<Mail*> mails;GameObject* box=nullptr;
 uint32 money=1000,body=10,map=0,phase=1;bool moving=false,loot=false,reject=false,m_mailsUpdated=false;
 Activity soulGathering;Authority soulChatAuthority;AiMmoAuctionCollection::Ledger soulAuctionCollection;
 Player(){session.p=this;mails.push_back(&mail);}Guid GetGUID(){return {body};}Session* GetSession(){return &session;}
 Guid GetLootGUID(){return {loot?1u:0u};}bool isMoving(){return moving;}
 GameObject* GetGameObjectIfCanInteractWith(Guid g,int type){return g.value==999&&type==19?box:nullptr;}
 std::vector<Mail*> const& GetMails(){return mails;}uint32 GetMoney(){return money;}
 uint32 GetMapId(){return map;}uint32 GetInstanceId(){return 0;}uint32 GetPhaseMask(){return phase;}
 bool ModifyMoney(uint32 amount,bool){if(reject)return false;money+=amount;return true;}
 void SendMailResult(int,int,int,int=0){}void SaveGoldToDB(int){}void _SaveMail(int){}
};
struct AI {bool safe=true;Activity auctionTravel;}ai;
AI* GET_PLAYERBOT_AI(Player*){return &ai;}
namespace AiMmoAuctionTravel {bool Safe(AI* a){return a&&a->safe;}}
namespace GameTime {struct T {long count(){return 100;}};T GetGameTime(){return {};}}
int dispatched=0;
void Session::HandleMailTakeMoney(WorldPacket& packet){
 ++dispatched;assert(packet.values.size()==2&&packet.values[0]==999&&packet.values[1]==41);
 Player* player=p;Mail* m=&p->mail;uint32 mailId=41;
''' + hook + '\nnamespace AiMmoAuctionCollect' + native + r'''
struct lua_State {GameObject* box=nullptr;uint32 auction=30;std::string id,snapshot;uint64 deadline=0;
 bool nil=false,result=false;std::variant<double,std::string> last;std::map<std::string,std::variant<double,std::string>> fields;};
void lua_pushnil(lua_State* l){l->nil=true;}void lua_newtable(lua_State*){}
void lua_pushnumber(lua_State* l,double n){l->last=n;}void lua_pushstring(lua_State* l,const char* s){l->last=std::string(s);}
void lua_setfield(lua_State* l,int,const char* k){l->fields[k]=l->last;}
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
 std::string cohort="10";for(unsigned i=100;i<199;++i)cohort+=","+std::to_string(i);
 setenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS",cohort.c_str(),1);
 setenv("AI_MMO_SOUL_AUCTION_COLLECTION_ENABLED","1",1);
 const std::string boot="00000000-0000-4000-8000-000000000001",id="00000000-0000-4000-8000-000000000002";
 assert(AiMmoContinuousDuel::BindBoot(boot));Player p;GameObject box;p.box=&box;
 using namespace AiMmoAuctionCollect;auto q=Observe(&p,&box,30);assert(q&&q->sale.mail==41&&q->sale.amount==86);
 lua_State l;l.box=&box;LuaPlayer::ReadSoulAuctionCollectionOffer(&l,&p);
 assert(!l.nil&&std::get<double>(l.fields["collect_copper"])==86&&std::get<std::string>(l.fields["native_snapshot"])==q->snapshot);
 assert(!Observe(nullptr,&box,30));assert(!Observe(&p,nullptr,30));assert(!Observe(&p,&box,31));
 setenv("AI_MMO_SOUL_AUCTION_COLLECTION_ENABLED","0",1);assert(!Observe(&p,&box,30));setenv("AI_MMO_SOUL_AUCTION_COLLECTION_ENABLED","1",1);
 p.body=11;assert(!Observe(&p,&box,30));p.body=10;ai.safe=false;assert(!Observe(&p,&box,30));ai.safe=true;
 ai.auctionTravel.active=true;assert(!Observe(&p,&box,30));ai.auctionTravel.active=false;
 p.soulGathering.active=true;assert(!Observe(&p,&box,30));p.soulGathering.active=false;
 p.moving=true;assert(!Observe(&p,&box,30));p.moving=false;p.loot=true;assert(!Observe(&p,&box,30));p.loot=false;
 box.world=false;assert(!Observe(&p,&box,30));box.world=true;p.session.allow=false;assert(!Observe(&p,&box,30));p.session.allow=true;
 for(auto bad:{0u,85u,87u}){p.mail.money=bad;assert(!Observe(&p,&box,30));}p.mail.money=86;
 p.mail.receiver=11;assert(!Observe(&p,&box,30));p.mail.receiver=10;p.mail.COD=1;assert(!Observe(&p,&box,30));p.mail.COD=0;
 p.mail.items.push_back(1);assert(!Observe(&p,&box,30));p.mail.items.clear();p.mail.deliver_time=101;assert(!Observe(&p,&box,30));p.mail.deliver_time=90;
 p.mail.expire_time=100;assert(!Observe(&p,&box,30));p.mail.expire_time=200;
 p.mails.push_back(&p.mail);assert(!Observe(&p,&box,30));p.mails.pop_back();p.money=MAX_MONEY_AMOUNT;assert(!Observe(&p,&box,30));p.money=1000;
 auto deadline=q->now+60000;
 assert(!Submit(&p,&box,30,id,"changed",deadline));assert(!Submit(&p,&box,30,"invalid",q->snapshot,deadline));
 assert(!Submit(&p,&box,30,id,q->snapshot,q->now));assert(!Submit(&p,&box,30,id,q->snapshot,q->now+120000));
 p.money=999;assert(!Submit(&p,&box,30,id,q->snapshot,deadline));p.money=1000;
 p.soulChatAuthority.gen++;assert(!Submit(&p,&box,30,id,q->snapshot,deadline));p.soulChatAuthority.gen--;
 p.map=1;assert(!Submit(&p,&box,30,id,q->snapshot,deadline));p.map=0;
 assert(dispatched==0);l.id=id;l.snapshot=q->snapshot;l.deadline=deadline;LuaPlayer::SubmitSoulAuctionCollection(&l,&p);
 assert(l.result&&dispatched==1&&p.money==1086&&p.mail.money==0&&CharacterDatabase.commits==1);
 auto receipt=p.soulAuctionCollection.Read(30,10,7,boot,AiMmoContinuousDuel::Now());
 assert(receipt&&receipt->collectionDecision==id&&receipt->collectionSnapshot==q->snapshot);
 // Restore exactly the old in-memory shape to model a crash before persistence.
 // The mail-based tombstone survives both a fresh body and a new decision UUID.
 Player restart;restart.box=&box;
 auto fresh=Observe(&restart,&box,30);assert(fresh);
 assert(!Submit(&restart,&box,30,boot,fresh->snapshot,deadline));assert(dispatched==1);
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-collect-native-') as directory:
    path=Path(directory)
    # Only redirect the durable file destination; gate, fsync and handler code
    # are compiled verbatim. No production path is created by this regression.
    (path/'test.cpp').write_text(source.replace('/azerothcore/env/dist/logs',directory))
    subprocess.run(['c++','-std=c++17','-pthread','-Wall','-Wextra','-Werror',
                    '-I'+str(root/'runtime/native'),str(path/'test.cpp'),'-o',str(path/'test')],check=True)
    subprocess.run([str(path/'test')],check=True)
print('PASS exact native collection offer, real transfer hook, Lua bindings and durable restart tombstone')
