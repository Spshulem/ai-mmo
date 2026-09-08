"""Compile the actual Lua training method against bounded native test doubles."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / 'runtime/patches/mod-ale-craft-training-quote.patch').read_text()
added = '\n'.join(line[1:] for line in patch.splitlines() if line.startswith('+') and not line.startswith('+++'))
method = added[added.index('    int CraftTraining'):added.index('    { "QuoteCraftRecipe"')]
source = r'''
#include <cassert>
#include <cmath>
#include <cstdint>
#include <vector>
#include <map>
#include <string>
using uint32=uint32_t;
constexpr int UNIT_NPC_FLAG_TRAINER=1, SPELL_EFFECT_CREATE_ITEM=24;
struct Creature {int GetGUID(){return 1;} int GetEntry(){return 1;}} npc;
struct lua_State {uint32 args[6]{0,0,0,2330,100,50}; bool rejected=false;};
void lua_pushnil(lua_State* l){l->rejected=true;}
std::map<std::string,uint32> result;uint32 pushed=0;
void lua_newtable(lua_State*){result.clear();}
void lua_setfield(lua_State*,int,const char* key){result[key]=pushed;}
namespace ALE {
template<class T>T* CHECKOBJ(lua_State*,int){return &npc;}
template<class T>T CHECKVAL(lua_State* l,int i){return l->args[i];}
template<class T>void Push(lua_State*,T v){pushed=uint32(v);}
}
struct Player {bool world=true,alive=true,combat=false,known=false,interactable=true;uint32 money=1000,skill=1;float discount=1;
 bool IsInWorld(){return world;}bool IsAlive(){return alive;}bool IsInCombat(){return combat;}
 bool HasSpell(uint32){return known;}Creature* GetNPCIfCanInteractWith(int,int){return interactable?&npc:nullptr;}
 uint32 GetSkillValue(uint32){return skill;}float GetReputationPriceDiscount(Creature*){return discount;}
 uint32 GetMoney(){return money;}};
struct Effect {int Effect=24;int ItemType=118;};
struct SpellInfo {std::vector<Effect> Effects{{}};} info;
struct Spells {bool present=true;SpellInfo* GetSpellInfo(uint32){return present?&info:nullptr;}} spells;
auto* sSpellMgr=&spells;
namespace Trainer {
enum class Type {Tradeskill,Class};
struct Spell {uint32 ReqSkillLine=171,MoneyCost=100;bool cast=false;bool IsCastable()const{return cast;}};
struct Trainer {Type type=Type::Tradeskill;bool valid=true,teachable=true,offerPresent=true;Spell offer;unsigned calls=0;
 Type GetTrainerType(){return type;}bool IsTrainerValidForPlayer(Player*){return valid;}
 Spell* GetSpell(uint32){return offerPresent?&offer:nullptr;}bool CanTeachSpell(Player*,const Spell*){return teachable;}
 void TeachSpell(Creature*,Player* p,uint32){calls++;p->money-=uint32(offer.MoneyCost*p->discount);p->known=true;}};
}
struct Manager {bool present=true;Trainer::Trainer trainer;Trainer::Trainer* GetTrainer(int){return present?&trainer:nullptr;}} manager;
auto* sObjectMgr=&manager;
''' + method + r'''
int main(){
 Player p;lua_State l;auto& t=manager.trainer;
 QuoteCraftRecipe(&l,&p);assert(!l.rejected&&!p.known&&p.money==1000&&t.calls==0);
 assert(result["attempted"]==0&&result["quoted_cost"]==100&&result["skill_id"]==171&&result["spell_id"]==2330);
 TrainCraftRecipe(&l,&p);assert(!l.rejected&&p.known&&p.money==900&&t.calls==1);
 assert(result["attempted"]==1&&result["quoted_cost"]==100&&result["money_before"]==1000&&result["money_after"]==900);
 l.rejected=false;TrainCraftRecipe(&l,&p);assert(l.rejected&&t.calls==1); // already learned: no duplicate payment
 auto deny=[&](){l.rejected=false;auto before=t.calls;TrainCraftRecipe(&l,&p);assert(l.rejected&&t.calls==before);};
 p.known=false;p.money=149;deny();p.money=1000;
 l.args[4]=99;deny();l.args[4]=100;
 l.args[5]=1001;deny();l.args[5]=50;
 p.combat=true;deny();p.combat=false;p.alive=false;deny();p.alive=true;
 p.interactable=false;deny();p.interactable=true;p.world=false;deny();p.world=true;
 p.skill=0;deny();p.skill=1;t.offer.ReqSkillLine=999;deny();t.offer.ReqSkillLine=171;
 t.offer.cast=true;deny();t.offer.cast=false;t.valid=false;deny();t.valid=true;
 t.teachable=false;deny();t.teachable=true;t.type=Trainer::Type::Class;deny();t.type=Trainer::Type::Tradeskill;
 t.offerPresent=false;deny();t.offerPresent=true;spells.present=false;deny();spells.present=true;
 info.Effects[0].Effect=1;deny();info.Effects[0].Effect=24;
 info.Effects.push_back({});deny();info.Effects.pop_back();
 p.discount=INFINITY;deny();p.discount=-1;deny();p.discount=0.5;
 l.args[4]=50;l.rejected=false;TrainCraftRecipe(&l,&p);assert(!l.rejected&&p.money==950);
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-craft-training-') as directory:
    path = Path(directory)
    (path / 'test.cpp').write_text(source)
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror',
                    '-fsanitize=undefined,address', str(path / 'test.cpp'), '-o', str(path / 'test')], check=True)
    subprocess.run([str(path / 'test')], check=True)
print('Training primitive: native eligibility, real payment, reserve, price cap and repeat rejection PASS')
