"""Compile the real read-only Lua binding against the native API shapes."""
from pathlib import Path
import subprocess
import tempfile

source=(Path(__file__).resolve().parents[1]/'runtime/native/AiMmoSoulPvpLua.h').read_text()
start=source.index('inline int ReadSoulWarsongProgress(')
binding=source[start:source.index('\nclass SoulWarsongAction',start)]
stub=r'''
#include <cassert>
#include <cstdint>
#include <map>
#include <string>
#include <unordered_map>
using uint64=uint64_t;
constexpr int BATTLEGROUND_WS=2,STATUS_WAIT_JOIN=2,STATUS_IN_PROGRESS=3,STATUS_WAIT_LEAVE=4;
struct lua_State {std::string input,lastText;double lastNumber=0;bool lastBool=false,nil=false;
 int kind=0,tables=0;std::map<std::string,double> numbers;std::map<std::string,std::string> texts;std::map<std::string,bool> flags;};
void lua_pushnil(lua_State* l){l->nil=true;l->kind=0;}
void lua_newtable(lua_State* l){l->tables++;l->kind=0;}
void lua_pushnumber(lua_State* l,double n){l->lastNumber=n;l->kind=1;}
void lua_pushstring(lua_State* l,char const* t){l->lastText=t;l->kind=2;}
void lua_pushboolean(lua_State* l,bool b){l->lastBool=b;l->kind=3;}
void lua_setfield(lua_State* l,int,char const* k){if(l->kind==1)l->numbers[k]=l->lastNumber;
 if(l->kind==2)l->texts[k]=l->lastText;if(l->kind==3)l->flags[k]=l->lastBool;l->kind=0;}
namespace ALE {template<class T>T CHECKVAL(lua_State* l,int){return l->input;}}
struct Guid{uint32_t value;uint32_t GetCounter()const{return value;}bool operator<(Guid const& r)const{return value<r.value;}};
struct Score{uint32_t GetDamageDone()const{return 500;}uint32_t GetHealingDone()const{return 40;}uint32_t GetKillingBlows()const{return 1;}};
struct BG{int type=2,status=3;Score score;std::unordered_map<uint32_t,Score*> scores{{101,&score}};
 std::map<Guid,int> players{{Guid{101},1}};
 int GetBgTypeID()const{return type;}int GetStatus()const{return status;}uint32_t GetInstanceID()const{return 17;}
 uint32_t GetStartTime()const{return 19000;}unsigned GetWinner()const{return 1;}
 auto const* GetPlayerScores()const{return &scores;}auto const& GetPlayers()const{return players;}};
struct Player{struct Authority{uint64_t Generation()const{return 7;}}soulChatAuthority;BG bg;bool online=true;
 Guid GetGUID()const{return Guid{101};}BG* GetBattleground(){return &bg;}bool IsInWorld()const{return online;}uint32_t GetMapId()const{return 489;}};
namespace AiMmoContinuousDuel{bool selected=true;bool Selected(uint32_t){return selected;}uint64_t Now(){return 20000;}}
'''
tests=r'''
int main(){Player p;lua_State l;l.input="7:101:0:55:0:0:1:0:0";
 assert(ReadSoulWarsongProgress(&l,&p)==1&&!l.nil&&l.tables==2);
 assert(l.numbers.at("damage_done")==500&&l.numbers.at("native_generation")==7);
 assert(l.texts.at("format")=="native-warsong-score-v1"&&l.flags.at("match_in_progress"));
 assert(!l.numbers.count("winner_pvp_team_id"));
 p.bg.status=STATUS_WAIT_LEAVE;l=lua_State{};l.input="7:101:0:55:0:0:1:0:0";
 ReadSoulWarsongProgress(&l,&p);assert(l.texts.at("phase")=="completed"&&l.numbers.at("winner_pvp_team_id")==1);
 AiMmoContinuousDuel::selected=false;l=lua_State{};l.input="7:101:0:55:0:0:1:0:0";
 ReadSoulWarsongProgress(&l,&p);assert(l.tables==1&&!l.numbers.count("damage_done"));
 AiMmoContinuousDuel::selected=true;p.bg.scores.clear();l=lua_State{};l.input="7:101:0:55:0:0:1:0:0";
 ReadSoulWarsongProgress(&l,&p);assert(l.tables==1&&!l.numbers.count("damage_done"));
 p.bg.scores[101]=&p.bg.score;p.bg.players.clear();l=lua_State{};l.input="7:101:0:55:0:0:1:0:0";
 ReadSoulWarsongProgress(&l,&p);assert(l.tables==1);
 for(auto snapshot:{"6:101:0:55:0:0:1:0:0","7:102:0:55:0:0:1:0:0"}){
  l=lua_State{};l.input=snapshot;ReadSoulWarsongProgress(&l,&p);assert(l.nil&&l.tables==0);}
 p.online=false;l=lua_State{};l.input="7:101:0:55:0:0:1:0:0";ReadSoulWarsongProgress(&l,&p);assert(l.nil);
}
'''
with tempfile.TemporaryDirectory(prefix='pvp-witness-') as folder:
    path=Path(folder)
    (path/'test.cpp').write_text(stub+binding+tests)
    subprocess.run(['c++','-std=c++17','-Wall','-Wextra','-Werror','-Wno-misleading-indentation',
                    str(path/'test.cpp'),'-o',str(path/'test')],check=True)
    subprocess.run([str(path/'test')],check=True)
print('native BG scoreboard binding: PASS; not a full realm build or match certificate')
