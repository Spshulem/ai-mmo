"""Actual duel timing and native reciprocal-pair boundary, not gameplay proof."""
from pathlib import Path
import subprocess
import tempfile

root=Path(__file__).resolve().parents[1]
header=(root/'runtime/native/AiMmoNativeTimeNative.h').read_text()
capture=header[header.index('inline void CaptureDuelCast'):header.index('inline Sample Capture')]
melee=(root/'runtime/native/AiMmoNativeCombatTimeNative.h').read_text()
melee=melee[melee.index('inline void CaptureDuelMelee'):melee.rindex('\n}')]
pair=(root/'runtime/native/AiMmoContinuousDuelReceipt.h').read_text()
pair=pair[pair.index('inline bool CurrentNativePair'):pair.index('inline void NativeRequested')]
source=r'''
#include "AiMmoNativeTime.h"
#include "AiMmoContinuousDuel.h"
#include "AiMmoSpellCompletion.h"
#include <cassert>
constexpr int CURRENT_GENERIC_SPELL=1,SPELL_STATE_PREPARING=1,DUEL_STATE_IN_PROGRESS=2,PLAYER_DUEL_ARBITER=3,UNIT_STATE_MELEE_ATTACKING=4;
struct Guid{uint64_t n=0;uint32_t GetCounter()const{return n;}uint64_t GetRawValue()const{return n;}
 explicit operator bool()const{return n!=0;}bool operator==(Guid b)const{return n==b.n;}bool operator!=(Guid b)const{return n!=b.n;}};
struct Player;
struct Duel{Player* Opponent=nullptr;int State=DUEL_STATE_IN_PROGRESS;};
struct SpellInfo{uint32_t Id=133;bool positive=false;bool IsPositive()const{return positive;}};
struct Targets{Guid unit{2};Guid GetUnitTargetGUID()const{return unit;}};
struct Spell{Player* caster=nullptr;Player* original=nullptr;int state=SPELL_STATE_PREPARING,remaining=2000;
 bool triggered=false;uint64_t created=10100;SpellInfo info;Targets m_targets;
 std::shared_ptr<AiMmoSpellCompletion> completion=std::make_shared<AiMmoSpellCompletion>();
 int getState()const{return state;}SpellInfo const* GetSpellInfo()const{return &info;}
 Player* GetCaster()const{return caster;}Player* GetOriginalCaster()const{return original;}bool IsTriggered()const{return triggered;}
 uint64_t AiMmoCreatedSteady()const{return created;}int GetCastTimeRemaining()const{return remaining;}
 std::shared_ptr<AiMmoSpellCompletion const> ObserveAiMmoCompletion(){return completion;}};
struct AuthorityGeneration{uint64_t n=1;uint64_t Generation()const{return n;}};
struct Player{uint32_t body=1,map=0,phase=1;uint64_t arbiter=99;void* mapObject=reinterpret_cast<void*>(1);
 bool safe=true,moving=false,los=true,attacking=true,range=true;Player* victim=nullptr;
 Duel localDuel;Duel* duel=&localDuel;AiMmoContinuousDuel::Ledger soulDuel;
 AuthorityGeneration soulChatAuthority;Spell spell;Spell* current=&spell;
 Guid GetGUID()const{return{body};}Guid GetGuidValue(int)const{return{arbiter};}
 void* GetMap()const{return mapObject;}uint32_t GetMapId()const{return map;}uint32_t GetPhaseMask()const{return phase;}
 bool isMoving()const{return moving;}bool IsWithinLOSInMap(Player*)const{return los;}
 bool IsNonMeleeSpellCast(bool)const{return current!=nullptr;}Player* GetVictim(){return victim;}
 bool HasUnitState(int)const{return attacking;}bool IsWithinMeleeRange(Player*)const{return range;}
 Spell* GetCurrentSpell(int){return current;}};
struct PlayerbotAI{Player* p;Player* GetBot(){return p;}};
namespace AiMmoContinuousDuel{
bool Safe(Player* p,bool){return p&&p->safe;}
''' + pair + r'''
}
namespace AiMmoNativeTime{
''' + capture + melee + r'''
}
int main(){
 setenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED","1",1);
 std::string boot="11111111-1111-4111-a111-111111111111";
 assert(AiMmoContinuousDuel::BindBoot(boot));
 auto setup=[&](Player& a,Player& b){
  b.body=2;b.soulChatAuthority.n=2;a.localDuel.Opponent=&b;b.localDuel.Opponent=&a;
  a.spell.caster=a.spell.original=&a;
  AiMmoContinuousDuel::Request x{"22222222-2222-4222-a222-222222222222","33333333-3333-4333-a333-333333333333",
    "44444444-4444-4444-a444-444444444444",boot,1,2,0,1,1,1,2,200000};
  auto y=x;y.body=2;y.peer=1;y.generation=2;y.peerGeneration=1;y.lease=x.peerLease;y.peerLease=x.lease;
  assert(a.soulDuel.Admit(x,120000,true)&&b.soulDuel.Admit(y,120000,true));
  AiMmoContinuousDuel::RequestedPair(a.soulDuel,b.soulDuel,120001,99);
  AiMmoContinuousDuel::StartedPair(a.soulDuel,b.soulDuel,120002);
  assert(a.soulDuel.startedSteady>0&&a.soulDuel.startedSteady==b.soulDuel.startedSteady);
  a.soulDuel.startedSteady=b.soulDuel.startedSteady=10000;
 };
 auto sample=[](){AiMmoNativeTime::Sample s;s.eligible=true;s.wall=120100;s.steady=11000;return s;};
 Player a,b;setup(a,b);PlayerbotAI ai{&a};auto s=sample();AiMmoNativeTime::CaptureDuelCast(&ai,s);
 assert(s.casting&&s.adapter=="duel"&&s.target==2&&s.pair==a.soulDuel.request.pair&&s.peerLease==b.soulDuel.request.lease);
 assert(s.peerGeneration==2&&s.cast==a.spell.completion->Identity()&&s.spell==133&&s.remaining==2000);
 assert(a.soulDuel.phase=="started"&&a.soulDuel.request.expires==200000);
 a.current=nullptr;a.victim=&b;auto swing=sample();AiMmoNativeTime::CaptureDuelMelee(&ai,swing);
 assert(swing.melee&&swing.enemy==2&&swing.pair==a.soulDuel.request.pair&&swing.peerLease==b.soulDuel.request.lease);
 for(int fault=0;fault<12;fault++){
  Player p,q;setup(p,q);p.current=nullptr;p.victim=&q;PlayerbotAI test{&p};auto bad=sample();
  if(fault==0)p.attacking=false;
  if(fault==1)p.range=false;
  if(fault==2)p.victim=&p;
  if(fault==3)p.current=&p.spell;
  if(fault==4)p.moving=true;
  if(fault==5)p.los=false;
  if(fault==6)p.soulDuel.phase="requested";
  if(fault==7)q.soulDuel.phase="failed";
  if(fault==8)q.soulChatAuthority.n++;
  if(fault==9)p.soulDuel.request.expires=bad.wall;
  if(fault==10)bad.eligible=false;
  if(fault==11)p.soulDuel.startedSteady=0;
  AiMmoNativeTime::CaptureDuelMelee(&test,bad);assert(!bad.melee&&bad.lease.empty());
 }
 for(int fault=0;fault<32;fault++){
  Player p,q;setup(p,q);PlayerbotAI test{&p};auto bad=sample();
  if(fault==0)bad.eligible=false;
  if(fault==1)p.safe=false;
  if(fault==2)q.safe=false;
  if(fault==3)p.moving=true;
  if(fault==4)p.los=false;
  if(fault==5)p.soulDuel.phase="requested";
  if(fault==6)q.soulDuel.phase="failed";
  if(fault==7)p.localDuel.State=1;
  if(fault==8)q.localDuel.State=1;
  if(fault==9)p.spell.info.positive=true;
  if(fault==10)p.spell.caster=&q;
  if(fault==11)p.spell.original=&q;
  if(fault==12)p.spell.triggered=true;
  if(fault==13)p.spell.m_targets.unit.n=3;
  if(fault==14)p.spell.remaining=0;
  if(fault==15)p.spell.state=2;
  if(fault==16)p.spell.completion->Complete(false);
  if(fault==17)p.spell.created=10000;
  if(fault==18)p.spell.created=11001;
  if(fault==19)p.soulDuel.startedSteady=0;
  if(fault==20)q.soulDuel.startedSteady++;
  if(fault==21)p.soulDuel.request.boot="other";
  if(fault==22)q.soulDuel.request.lease="other";
  if(fault==23)q.soulChatAuthority.n++;
  if(fault==24)p.soulChatAuthority.n++;
  if(fault==25)p.soulDuel.request.expires=bad.wall;
  if(fault==26)p.arbiter++;
  if(fault==27)q.mapObject=nullptr;
  if(fault==28)q.phase=2;
  if(fault==29)p.duel=nullptr;
  if(fault==30)p.current=nullptr;
  if(fault==31)p.localDuel.Opponent=&p;
  AiMmoNativeTime::CaptureDuelCast(&test,bad);assert(!bad.casting&&bad.lease.empty());
 }
 auto none=sample();AiMmoNativeTime::CaptureDuelCast(nullptr,none);assert(none.lease.empty());
}
'''
with tempfile.TemporaryDirectory(prefix='ai-mmo-duel-time-') as temporary:
    test=Path(temporary)/'binding.cpp';test.write_text(source)
    executable=Path(temporary)/'binding'
    subprocess.run(['c++','-std=c++17','-pthread','-Wall','-Wextra','-Werror',
                    '-I',str(root/'runtime/native'),str(test),'-o',str(executable)],check=True)
    subprocess.run([str(executable)],check=True)
print('actual native duel cast/melee timing and reciprocal pair binding: positives and44 rejection cases passed')
