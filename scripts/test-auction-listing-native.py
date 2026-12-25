"""Compile the actual observation hook and binding; no realm or database starts."""
from pathlib import Path
import subprocess
import tempfile

root=Path(__file__).resolve().parents[1]
patch=(root/'runtime/patches/azerothcore-auction-listing-witness.patch').read_text()
for name in ('azerothcore-auction-listing-witness.patch','mod-ale-auction-listing-witness.patch'):
    subprocess.run(['git','apply','--numstat',str(root/'runtime/patches'/name)],check=True)
pre=patch.split('@@ -1,1 +1,3 @@\n')[1].split('@@',1)[0]
post=patch.split('@@ -1,3 +1,14 @@\n')[1]
extract=lambda value:'\n'.join(line[1:] for line in value.splitlines() if line.startswith(('+',' ')))
assert pre.index('soulListingBefore')<pre.index('ModifyMoney(')
assert post.index('CommitTransaction(trans)')<post.index('soulAuctionListing.Record(')
assert patch.count('ModifyMoney(')==1
binding=(root/'runtime/native/AiMmoAuctionListingLua.h').read_text().split('namespace LuaPlayer',1)[1]
source=r'''
#include "AiMmoAuctionListing.h"
#include <cassert>
#include <map>
#include <variant>
using uint32=uint32_t;using uint64=uint64_t;using int32=int32_t;
struct Guid {uint32 value;uint32 GetCounter()const{return value;}};
struct Session {bool bot=true;bool IsBot(){return bot;}};
struct Authority {uint64 Generation(){return 3;}};
struct Player {
 uint32 money=2000;bool world=true,deny=false;unsigned mutations=0;Session session;Authority soulChatAuthority;
 AiMmoAuctionListing::Ledger soulAuctionListing;
 Guid GetGUID(){return {10};}Session* GetSession(){return &session;}uint32 GetMoney(){return money;}
 void ModifyMoney(int32 value){++mutations;if(!deny)money+=value;}
 void SaveInventoryAndGoldToDB(int){}bool IsInWorld(){return world;}
};
struct Auction {uint32 Id=30;Guid item_guid{20};uint32 item_template=2589,itemCount=2,startbid=40,buyout=80,deposit=10;
 void SaveToDB(int){} };
struct Database {unsigned commits=0;void CommitTransaction(int){++commits;}} CharacterDatabase;
struct AI {bool real=false,master=false;bool IsRealPlayer(){return real;}bool HasRealPlayerMaster(){return master;}} ai;
AI* GET_PLAYERBOT_AI(Player*){return &ai;}
struct lua_State {uint32 item=20;bool nil=false;std::variant<double,std::string,bool> last;
 std::map<std::string,std::variant<double,std::string,bool>> fields;};
void lua_pushnil(lua_State* l){l->nil=true;}void lua_newtable(lua_State*){}
void lua_pushnumber(lua_State* l,double n){l->last=n;}void lua_pushstring(lua_State* l,const char* s){l->last=std::string(s);}
void lua_pushboolean(lua_State* l,bool b){l->last=b;}void lua_setfield(lua_State* l,int,const char* key){l->fields[key]=l->last;}
namespace ALE {template<class T>T CHECKVAL(lua_State* l,int){return l->item;}}
void handle(Player* _player,Auction* AH){uint32 deposit=AH->deposit;int trans=1;
'''+extract(pre)+'\n'+extract(post)+'\n}\nnamespace LuaPlayer'+binding+r'''
int main(){
 std::string cohort="10";for(unsigned i=100;i<199;++i)cohort+=","+std::to_string(i);
 setenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS",cohort.c_str(),1);
 std::string boot="00000000-0000-4000-8000-000000000001";
 assert(AiMmoContinuousDuel::BindBoot(boot));
 Player p;Auction auction;handle(&p,&auction);
 assert(p.money==1990&&p.mutations==1&&CharacterDatabase.commits==1);
 lua_State l;assert(LuaPlayer::ReadSoulAuctionListingWitness(&l,&p)==1&&!l.nil);
 assert(std::get<double>(l.fields["wallet_before_copper"])==2000);
 assert(std::get<double>(l.fields["wallet_after_copper"])==1990);
 assert(std::get<double>(l.fields["deposit_copper"])==10);
 assert(std::get<double>(l.fields["auction_id"])==30&&std::get<double>(l.fields["item_guid"])==20);
 assert(!std::get<bool>(l.fields["durability_verified"]));
 auto now=AiMmoContinuousDuel::Now();
 auto r=p.soulAuctionListing.Read(20,10,3,boot,now);assert(r);
 assert(!p.soulAuctionListing.Record(*r));
 assert(!p.soulAuctionListing.Read(21,10,3,boot,now));
 assert(!p.soulAuctionListing.Read(20,11,3,boot,now));
 assert(!p.soulAuctionListing.Read(20,10,4,boot,now));
 assert(!p.soulAuctionListing.Read(20,10,3,boot,r->observed-1));
 assert(!p.soulAuctionListing.Read(20,10,3,boot,r->observed+300001));
 Player unchanged;unchanged.deny=true;handle(&unchanged,&auction);
 assert(!unchanged.soulAuctionListing.Read(20,10,3,boot,AiMmoContinuousDuel::Now()));
 Player human;human.session.bot=false;handle(&human,&auction);
 assert(!human.soulAuctionListing.Read(20,10,3,boot,AiMmoContinuousDuel::Now()));
 ai.master=true;lua_State controlled;LuaPlayer::ReadSoulAuctionListingWitness(&controlled,&p);assert(controlled.nil);ai.master=false;
 lua_State repeat;LuaPlayer::ReadSoulAuctionListingWitness(&repeat,&p);assert(!repeat.nil&&p.mutations==1);
 AiMmoContinuousDuel::BindBoot("00000000-0000-4000-8000-000000000002");
 lua_State restarted;LuaPlayer::ReadSoulAuctionListingWitness(&restarted,&p);assert(restarted.nil);
 AiMmoAuctionListing::Ledger ledger;
 for(unsigned i=0;i<12;++i){auto invalid=*r;invalid.auction=31;
   switch(i){case 0:invalid.boot="bad";break;case 1:invalid.generation=0;break;case 2:invalid.observed=0;break;
    case 3:invalid.body=0;break;case 4:invalid.itemGuid=0;break;case 5:invalid.item=2590;break;
    case 6:invalid.count=21;break;case 7:invalid.bid=81;break;case 8:invalid.buyout=10001;break;
    case 9:invalid.deposit=1001;break;case 10:invalid.moneyAfter=1991;break;case 11:invalid.moneyAfter=99;break;}
   assert(!ledger.Record(invalid));
 }
 for(unsigned i=0;i<9;++i){auto next=*r;next.auction=40+i;next.itemGuid=50+i;assert(ledger.Record(next));}
 assert(!ledger.Read(50,10,3,boot,now)&&ledger.Read(58,10,3,boot,now));
}
'''
with tempfile.TemporaryDirectory(prefix='ai-mmo-listing-test-') as directory:
    path=Path(directory);(path/'hook.cpp').write_text(source)
    subprocess.run(['c++','-std=c++17','-pthread','-Wall','-Wextra','-Werror',
      '-I'+str(root/'runtime/native'),str(path/'hook.cpp'),'-o',str(path/'hook')],check=True)
    subprocess.run([str(path/'hook')],check=True)
print('Native auction listing ledger, exact handler hook and read-only Lua binding: PASS')
