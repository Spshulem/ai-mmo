"""Compile the actual crafting entry point against bounded native/Lua doubles.

This checks dispatch and completion semantics, not real Lua GC or game effects.
"""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
source = r'''
#include "AiMmoSpellCompletion.h"
#include <cassert>
#include <cstdint>
#include <cstdlib>
#include <string>
using uint32=uint32_t;
struct lua_State { bool table=false, rejected=false; void* memory=nullptr;
 std::string text; int (*reader)(lua_State*)=nullptr; };
void lua_pushnil(lua_State* l){l->rejected=true;}
bool lua_istable(lua_State* l,int){return l->table;}
void lua_pop(lua_State*,int){}
void* lua_newuserdata(lua_State* l,unsigned long n){return l->memory=std::malloc(n);}
void* lua_touserdata(lua_State* l,int){return l->memory;}
int lua_upvalueindex(int n){return n;}
int luaL_newmetatable(lua_State*,const char*){return 1;}
void lua_pushcfunction(lua_State*,int(*)(lua_State*)){}
void lua_setfield(lua_State*,int,const char*){}
void lua_pushstring(lua_State* l,const char* s){l->text=s;}
void lua_setmetatable(lua_State*,int){}
void lua_pushcclosure(lua_State* l,int(*f)(lua_State*),int){l->reader=f;}
const std::string trial="11111111-1111-4111-8111-111111111111";
namespace ALE {
template<class T>T CHECKVAL(lua_State*,int);
template<>uint32 CHECKVAL<uint32>(lua_State*,int){return 2331;}
template<>std::string CHECKVAL<std::string>(lua_State*,int){return trial;}
}
struct Player { bool world=true,alive=true,combat=false,moving=false,flight=false,group=false,trade=false,casting=false;
 bool IsInWorld(){return world;}bool IsAlive(){return alive;}bool IsInCombat(){return combat;}
 bool isMoving(){return moving;}bool IsInFlight(){return flight;}bool GetGroup(){return group;}
 bool GetTradeData(){return trade;}bool IsNonMeleeSpellCast(bool){return casting;}};
struct SpellInfo {} info;
struct Manager {bool exists=true;SpellInfo* GetSpellInfo(uint32){return exists?&info:nullptr;}} manager;
auto* sSpellMgr=&manager;
constexpr int TRIGGERED_NONE=0;
struct SpellCastTargets {Player* target=nullptr;void SetUnitTarget(Player* p){target=p;}};
int calls=0,mode=0;std::shared_ptr<AiMmoSpellCompletion> pending;
struct Spell {
 Player* player;std::shared_ptr<AiMmoSpellCompletion> completion=std::make_shared<AiMmoSpellCompletion>();
 Spell(Player* p,SpellInfo const*,int flags):player(p){assert(flags==TRIGGERED_NONE);}
 std::shared_ptr<AiMmoSpellCompletion const> ObserveAiMmoCompletion(){return completion;}
 void prepare(SpellCastTargets* t){assert(t->target==player);++calls;
  if(mode==0)pending=completion;else completion->Complete(mode==1);
  delete this; // A reader must not depend on a surviving native Spell.
 }
};
bool recipe=true;
namespace LuaPlayer {int ReadCraftRecipe(lua_State* l,Player*){l->table=recipe;return 1;}}
''' + (root / 'runtime/native/AiMmoCraftCast.h').read_text().replace('#include "Spell.h"', '') + r'''
int main(){
 Player p;lua_State l;
 unsetenv("LIVING_WORLD_PRODUCTION_TRIAL_ID");unsetenv("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED");
 auto deny=[&](){l.rejected=false;int before=calls;LuaPlayer::StartCraftRecipe(&l,&p);
  assert(l.rejected&&calls==before&&l.memory==nullptr);};
 deny();setenv("LIVING_WORLD_PRODUCTION_TRIAL_ID",trial.c_str(),1);deny();
 setenv("LIVING_WORLD_NATIVE_EVIDENCE_ENABLED","1",1);
 setenv("LIVING_WORLD_PRODUCTION_TRIAL_ID","different",1);deny();
 setenv("LIVING_WORLD_PRODUCTION_TRIAL_ID",trial.c_str(),1);
 p.world=false;deny();p.world=true;p.alive=false;deny();p.alive=true;
 for(bool* busy:{&p.combat,&p.moving,&p.flight,&p.group,&p.trade,&p.casting}){*busy=true;deny();*busy=false;}
 recipe=false;deny();recipe=true;manager.exists=false;deny();manager.exists=true;
 for(mode=0;mode<3;++mode){
  l.rejected=false;LuaPlayer::StartCraftRecipe(&l,&p);assert(!l.rejected&&l.reader);
  l.reader(&l);assert(l.text==(mode==0?"pending":mode==1?"succeeded":"failed"));
  if(mode==0){pending->Complete(false);pending.reset();l.reader(&l);assert(l.text=="failed");}
  LuaPlayer::DestroyCraftCompletion(&l);std::free(l.memory);l.memory=nullptr;l.reader=nullptr;
 }
 assert(calls==3);
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-craft-native-') as directory:
    path = Path(directory)
    (path / 'test.cpp').write_text(source)
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror',
                    '-fsanitize=undefined,address', '-I', str(root / 'runtime/native'),
                    str(path / 'test.cpp'), '-o', str(path / 'test')], check=True)
    subprocess.run([str(path / 'test')], check=True)
print('PASS: native crafting gates, ordinary cast, pending/failure/instant completion, no retained Spell pointer; doubles only')
