"""Execute actual pre/post-damage timing hooks; mocks are not gameplay evidence."""
from pathlib import Path
import subprocess
import tempfile

root=Path(__file__).resolve().parents[1]
native=(root/'runtime/native/AiMmoNativeMeleeImpactNative.h').read_text()
native=native[native.index('namespace AiMmoNativeTime'):]
source=r'''
#include "AiMmoNativeTime.h"
#include <cassert>
using DamageEffectType=int;
constexpr int DIRECT_DAMAGE=1;
struct CleanDamage{};struct SpellInfo{};struct Spell{};
struct Guid{uint64_t n;uint64_t GetRawValue()const{return n;}uint32_t GetCounter()const{return n;}};
struct Player;
struct Unit{Player* player=nullptr;uint64_t guid=200,health=100;bool alive=true;
 Player* ToPlayer(){return player;}bool IsAlive()const{return alive;}Guid GetGUID()const{return{guid};}uint64_t GetHealth()const{return health;}};
struct AuthorityGeneration{uint64_t n=2;uint64_t Generation()const{return n;}};
struct Player:Unit{AuthorityGeneration soulChatAuthority;Unit* victim=nullptr;Unit* GetVictim(){return victim;}};
namespace AiMmoContinuousDuel{inline uint64_t now=120150;inline uint64_t Now(){return now;}inline bool Selected(uint32_t body){return body==1;}}
struct AiMmoSpellCompletion{inline static uint64_t now=10150;static uint64_t ClockNow(){return now;}};
''' + native + r'''
int main(){
 using namespace AiMmoNativeTime;
 Player p;p.player=&p;p.guid=1;Unit target;p.victim=&target;CleanDamage clean;SpellInfo info;Spell spell;
 Sample s;s.body=1;s.generation=2;s.boot="boot";s.wall=120100;s.steady=10100;s.expires=200000;
 s.online=s.eligible=s.melee=true;s.lease="quest-lease";s.adapter="quest";s.target=9;s.enemy=200;
 auto pulse=[&](uint64_t delta){auto next=s;next.wall+=delta;next.steady+=delta;Observe(next,100);};
 pulse(0);
 auto hit=BeforeMeleeDamage(&p,&target,DIRECT_DAMAGE,&clean,nullptr,nullptr);assert(hit);
 target.health=95;AfterMeleeDamage(hit,&p,&target);pulse(100);
 AiMmoContinuousDuel::now=120250;AiMmoSpellCompletion::now=10250;
 hit=BeforeMeleeDamage(&p,&target,DIRECT_DAMAGE,&clean,nullptr,nullptr);assert(hit);
 target.health=90;AfterMeleeDamage(hit,&p,&target);pulse(200);pulse(59900);
 auto rows=Read(1,"boot",2);assert(rows.size()==1&&rows[0].melee==50);
 for(int fault=0;fault<9;fault++){
  ledgers.clear();pulse(0);p.guid=1;p.soulChatAuthority.n=2;p.victim=&target;target.health=100;target.alive=true;
  AiMmoContinuousDuel::now=120150;AiMmoSpellCompletion::now=10150;
  auto* attacker=static_cast<Unit*>(&p);auto* victim=&target;auto* damage=&clean;auto* proto=static_cast<SpellInfo*>(nullptr);
  auto* cast=static_cast<Spell*>(nullptr);int type=DIRECT_DAMAGE;
  if(fault==0)attacker=nullptr;
  if(fault==1)victim=nullptr;
  if(fault==2)type=2;
  if(fault==3)damage=nullptr;
  if(fault==4)proto=&info;
  if(fault==5)cast=&spell;
  if(fault==6)target.alive=false;
  if(fault==7)p.victim=nullptr;
  if(fault==8)p.soulChatAuthority.n=3;
  assert(!BeforeMeleeDamage(attacker,victim,type,damage,proto,cast));
 }
 // Absorbed/no-damage, wrong victim and a remapped actor cannot start an episode.
 for(int fault=0;fault<3;fault++){
  ledgers.clear();pulse(0);p.guid=1;p.soulChatAuthority.n=2;p.victim=&target;target.health=100;target.alive=true;
  AiMmoContinuousDuel::now=120150;AiMmoSpellCompletion::now=10150;
  auto first=BeforeMeleeDamage(&p,&target,DIRECT_DAMAGE,&clean,nullptr,nullptr);assert(first);
  if(fault==1){target.health=95;target.guid=201;}
  if(fault==2){target.health=95;p.soulChatAuthority.n=3;}
  AfterMeleeDamage(first,&p,&target);target.guid=200;p.soulChatAuthority.n=2;pulse(100);
  AiMmoContinuousDuel::now=120250;AiMmoSpellCompletion::now=10250;
  auto second=BeforeMeleeDamage(&p,&target,DIRECT_DAMAGE,&clean,nullptr,nullptr);assert(second);
  target.health=90;AfterMeleeDamage(second,&p,&target);pulse(200);pulse(59900);
  assert(Read(1,"boot",2)[0].melee==0);
 }
}
'''
with tempfile.TemporaryDirectory(prefix='ai-mmo-melee-impact-') as temporary:
    test=Path(temporary)/'binding.cpp';test.write_text(source)
    executable=Path(temporary)/'binding'
    subprocess.run(['c++','-std=c++17','-pthread','-Wall','-Wextra','-Werror',
                    '-I',str(root/'runtime/native'),str(test),'-o',str(executable)],check=True)
    subprocess.run([str(executable)],check=True)
print('actual native melee-impact hooks: positive duration and12 rejection cases passed')
