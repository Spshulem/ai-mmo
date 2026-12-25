"""Compile the actual purchase bridge against native doubles; no live purchases."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / 'runtime/patches/mod-ale-craft-reagent-purchase.patch').read_text()
added = '\n'.join(line[1:] for line in patch.splitlines() if line.startswith('+') and not line.startswith('+++'))
method = added[:added.index('    { "QuoteCraftReagent"')]
source = r'''
#include <cassert>
#include <cmath>
#include <cstdint>
#include <map>
#include <string>
#include <vector>
using uint32=uint32_t;
constexpr int UNIT_NPC_FLAG_VENDOR=1,SPELL_EFFECT_CREATE_ITEM=24,MAX_SPELL_REAGENTS=8,NULL_BAG=255,NULL_SLOT=255;
struct Offer {uint32 item=3371,ExtendedCost=0,maxcount=0;} offer;
struct Items {uint32 GetItemCount()const{return 1;}const Offer* GetItem(uint32)const{return &offer;}} items;
struct Creature {int GetGUID(){return 1;}const Items* GetVendorItems(){return &items;}uint32 GetVendorItemCurrentCount(const Offer*){return 1;}} npc;
struct lua_State {uint32 args[7]{0,0,0,2331,3371,100,50};bool rejected=false;};
std::map<std::string,uint32> result;uint32 pushed;
void lua_pushnil(lua_State* l){l->rejected=true;}void lua_newtable(lua_State*){result.clear();}
void lua_setfield(lua_State*,int,const char* k){result[k]=pushed;}
namespace ALE {template<class T>T* CHECKOBJ(lua_State*,int){return &npc;}template<class T>T CHECKVAL(lua_State* l,int n){return l->args[n];}template<class T>void Push(lua_State*,T v){pushed=uint32(v);}}
struct Effect {int Effect=24,ItemType=2455;};
struct Spell {std::vector<Effect> Effects{{}};int Reagent[8]{3371};uint32 ReagentCount[8]{1};} spell;
struct Spells {Spell* GetSpellInfo(uint32){return &spell;}} spells;auto* sSpellMgr=&spells;
struct Proto {uint32 BuyCount=1,BuyPrice=100;} proto;
struct Manager {Proto* GetItemTemplate(uint32){return &proto;}} manager;auto* sObjectMgr=&manager;
struct Session {uint32 vendor=0;uint32 GetCurrentVendor(){return vendor;}} session;
struct Player {bool world=true,alive=true,combat=false,known=true,interact=true,deny=false;uint32 money=200,owned=0,calls=0;float discount=1;
 bool IsInWorld(){return world;}bool IsAlive(){return alive;}bool IsInCombat(){return combat;}bool HasSpell(uint32){return known;}
 Session* GetSession(){return &session;}Creature* GetNPCIfCanInteractWith(int,int){return interact?&npc:nullptr;}
 uint32 GetItemCount(uint32,bool bank){assert(bank);return owned;}uint32 GetMoney(){return money;}
 float GetReputationPriceDiscount(Creature*){return discount;}
 bool BuyItemFromVendorSlot(int,uint32,uint32,uint32 count,int,int){assert(count==1);calls++;if(!deny){money-=uint32(std::floor(proto.BuyPrice*discount));owned+=proto.BuyCount;}return false;}
};
''' + method + r'''
int main(){
 Player p;lua_State l;
 QuoteCraftReagent(&l,&p);assert(!l.rejected&&p.calls==0&&p.money==200&&p.owned==0&&result["attempted"]==0);
 BuyCraftReagent(&l,&p);assert(!l.rejected&&p.calls==1&&p.money==100&&p.owned==1);
 assert(result["owned_after"]==1&&result["money_after"]==100); // core false is not failure
 auto deny=[&](){l.rejected=false;auto calls=p.calls;BuyCraftReagent(&l,&p);assert(l.rejected&&p.calls==calls);};
 deny();p.owned=0;p.money=200;
 p.known=false;deny();p.known=true;p.combat=true;deny();p.combat=false;p.interact=false;deny();p.interact=true;
 p.alive=false;deny();p.alive=true;p.world=false;deny();p.world=true;
 session.vendor=4;deny();session.vendor=0;
 l.args[5]=99;deny();l.args[5]=100;p.money=149;deny();p.money=200;
 proto.BuyCount=2;deny();proto.BuyCount=1;
 offer.ExtendedCost=1;deny();offer.ExtendedCost=0;
 spell.Reagent[0]=765;deny();spell.Reagent[0]=3371;
 spell.Effects[0].Effect=1;deny();spell.Effects[0].Effect=24;
 p.discount=INFINITY;deny();p.discount=1;
 p.deny=true;l.rejected=false;BuyCraftReagent(&l,&p);assert(!l.rejected&&result["attempted"]==1&&result["owned_after"]==0&&result["money_after"]==200);
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-reagent-purchase-') as directory:
    path = Path(directory)
    (path / 'test.cpp').write_text(source)
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-fsanitize=undefined,address',
                    str(path / 'test.cpp'), '-o', str(path / 'test')], check=True)
    subprocess.run([str(path / 'test')], check=True)
print('PASS native reagent purchase: paid inventory delta, quote no mutation, bank/reserve/cap/recipe gates, rejected core purchase and non-success return semantics')
