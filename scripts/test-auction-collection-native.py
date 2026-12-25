"""Compile the actual collection hook and read binding; never launch a realm."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / 'runtime/patches/azerothcore-auction-collection-witness.patch').read_text()
subprocess.run(['git', 'apply', '--numstat', 'runtime/patches/azerothcore-auction-collection-witness.patch'], cwd=root, check=True)
subprocess.run(['git', 'apply', '--numstat', 'runtime/patches/mod-ale-auction-collection-witness.patch'], cwd=root, check=True)
hook = patch.split('@@ -1,27 +1,41 @@\n', 1)[1].split(' //called when player lists', 1)[0]
hook = '\n'.join(line[1:] for line in hook.splitlines() if line.startswith(('+', ' ')))
assert hook.count('ModifyMoney(') == 1
assert hook.index('CharacterDatabase.CommitTransaction(trans)') < hook.index('soulAuctionCollection.Record(')
assert 'MAIL_AUCTION' in hook and 'AiMmoContinuousDuel::Selected' in hook
binding = (root / 'runtime/native/AiMmoAuctionCollectionLua.h').read_text().split('namespace LuaPlayer', 1)[1]
source = r'''
#include "AiMmoAuctionCollection.h"
#include <cassert>
#include <map>
#include <variant>
using uint32=uint32_t;using uint64=uint64_t;
constexpr int MAIL_MONEY_TAKEN=1,MAIL_ERR_EQUIP_ERROR=2,EQUIP_ERR_TOO_MUCH_GOLD=3,MAIL_STATE_CHANGED=4,MAIL_OK=5,MAIL_AUCTION=2;
struct Mail {std::string subject="2589:0:2:30:2",body="b:80:80:10:4:0:0";uint32 money=86;int messageType=2,state=0;};
struct Guid {uint32 GetCounter()const{return 10;}};
struct Session {bool IsBot(){return true;}};
struct Authority {uint64 Generation(){return 3;}};
using CharacterDatabaseTransaction=int;
struct Database {int commits=0;int BeginTransaction(){return 1;}void CommitTransaction(int){++commits;}} CharacterDatabase;
struct Player {
 uint32 money=1000;bool reject=false,m_mailsUpdated=false;Session session;Authority soulChatAuthority;
 AiMmoAuctionCollection::Ledger soulAuctionCollection;
 Guid GetGUID(){return {}; }Session* GetSession(){return &session;}uint32 GetMoney(){return money;}
 bool ModifyMoney(uint32 amount,bool){if(reject)return false;money+=amount;return true;}
 void SendMailResult(int,int,int,int=0){} void SaveGoldToDB(int){} void _SaveMail(int){}
 bool IsInWorld(){return true;}
};
struct AI {bool real=false,master=false;bool IsRealPlayer(){return real;}bool HasRealPlayerMaster(){return master;}} ai;
AI* GET_PLAYERBOT_AI(Player*){return &ai;}
struct lua_State {uint32 auction=30;bool nil=false;std::variant<double,std::string,bool> last;
 std::map<std::string,std::variant<double,std::string,bool>> fields;};
void lua_pushnil(lua_State* l){l->nil=true;}void lua_newtable(lua_State*){}
void lua_pushnumber(lua_State* l,double n){l->last=n;}void lua_pushstring(lua_State* l,const char* s){l->last=std::string(s);}
void lua_pushboolean(lua_State* l,bool b){l->last=b;}void lua_setfield(lua_State* l,int,const char* key){l->fields[key]=l->last;}
namespace ALE {template<class T>T CHECKVAL(lua_State* l,int){return l->auction;}}
void handle(Player* player,Mail* m,uint32 mailId) {
''' + hook + '\nnamespace LuaPlayer' + binding + r'''
int main(){
 std::string cohort="10";for(unsigned i=100;i<199;++i)cohort+=","+std::to_string(i);
 setenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS",cohort.c_str(),1);
 std::string boot="00000000-0000-4000-8000-000000000001";
 assert(AiMmoContinuousDuel::BindBoot(boot));
 Player denied;denied.reject=true;Mail mail;handle(&denied,&mail,41);
 assert(denied.money==1000&&mail.money==86&&CharacterDatabase.commits==0);
 assert(!denied.soulAuctionCollection.Read(30,10,3,boot,AiMmoContinuousDuel::Now()));
 Player p;handle(&p,&mail,41);
 assert(p.money==1086&&mail.money==0&&CharacterDatabase.commits==1);
 lua_State l;assert(LuaPlayer::ReadSoulAuctionCollectionWitness(&l,&p)==1&&!l.nil);
 assert(std::get<double>(l.fields["collected_copper"])==86);
 assert(std::get<double>(l.fields["wallet_after_copper"])==1086);
 assert(std::get<bool>(l.fields["durability_verified"])==false);
 assert(std::get<std::string>(l.fields["boot_id"])==boot);
 handle(&p,&mail,41);assert(p.money==1086); // Native duplicate zero transfer produces no new receipt.
 ai.master=true;lua_State protectedRead;LuaPlayer::ReadSoulAuctionCollectionWitness(&protectedRead,&p);assert(protectedRead.nil);ai.master=false;
 AiMmoContinuousDuel::BindBoot("00000000-0000-4000-8000-000000000002");
 lua_State reloaded;LuaPlayer::ReadSoulAuctionCollectionWitness(&reloaded,&p);assert(reloaded.nil);
}
'''
with tempfile.TemporaryDirectory(prefix='ai-mmo-collection-test-') as directory:
    path = Path(directory)
    (path / 'hook.cpp').write_text(source)
    for name, file in [('ledger', root / 'scripts/test-auction-collection.cpp'), ('hook', path / 'hook.cpp')]:
        subprocess.run(['c++', '-std=c++17', '-pthread', '-Wall', '-Wextra', '-Werror',
            '-I' + str(root / 'runtime/native'), str(file), '-o', str(path / name)], check=True)
        subprocess.run([str(path / name)], check=True)
print('Native auction collection ledger, exact handler hook and Lua binding: PASS')
