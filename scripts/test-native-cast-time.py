"""Execute the actual time-capture binding with pinned-API doubles; not gameplay."""
from pathlib import Path
import subprocess
import tempfile

root=Path(__file__).resolve().parents[1]
native=(root/'runtime/native/AiMmoNativeTimeNative.h').read_text()
# This harness covers Capture's existing harvest path. The separately executed
# test-native-duel-time.py covers the actual CaptureDuelCast and pair binding.
native='namespace AiMmoNativeTime {\ninline void CaptureDuelCast(PlayerbotAI*,Sample&){}\ninline void CaptureDuelMelee(PlayerbotAI*,Sample&){}\ninline void CaptureQuestCombat(PlayerbotAI*,Sample&){}\ninline void CaptureCoordinationFollow(PlayerbotAI*,Sample&){}\n'+native[native.index('inline Sample Capture'):]
source=r'''
#include "AiMmoNativeTime.h"
#include "AiMmoSpellCompletion.h"
#include "AiMmoGathering.h"
#include "AiMmoQuestActivity.h"
#include <cassert>
#include <chrono>
#include <variant>
using int32=int32_t;
constexpr int CURRENT_GENERIC_SPELL=1,SPELL_STATE_PREPARING=1,INTERACTION_DISTANCE=5;
struct ObjectGuid{uint64_t n;ObjectGuid(uint64_t value=0):n(value){}uint32_t GetCounter()const{return n;}uint64_t GetRawValue()const{return n;}};
struct Point{double x=0,y=0,z=0;unsigned map=0;bool valid=false;explicit operator bool()const{return valid;}
 unsigned GetMapId()const{return map;}double GetPositionX()const{return x;}double GetPositionY()const{return y;}double GetPositionZ()const{return z;}};
namespace NewRpgInfo{struct DoQuest{uint64_t questId=0;std::string commitmentId;Point pos;};}
namespace AiMmoContinuousDuel{inline std::mutex bootMutex;inline std::string currentBoot="boot";
 inline uint64_t now=120100;inline uint64_t Now(){return now;}inline bool Selected(unsigned n){return n>=1&&n<=100;}}
struct Spline{bool Finalized()const{return true;}uint64_t GetId()const{return 1;}int32 timePassed()const{return 0;}};
struct GameObject:Point{uint64_t guid=0xf110abcd00000001ULL;unsigned spawn=9,entry=10,phase=1;bool world=true,spawned=true;
 bool IsInWorld()const{return world;}bool isSpawned()const{return spawned;}unsigned GetSpawnId()const{return spawn;}unsigned GetEntry()const{return entry;}};
struct Map{GameObject node;GameObject* GetGameObject(ObjectGuid g){return g.n==node.guid?&node:nullptr;}};
struct SpellInfo{unsigned Id=2366;};
struct Targets{ObjectGuid go{0xf110abcd00000001ULL};ObjectGuid GetGOTargetGUID()const{return go;}};
struct Spell{unsigned state=SPELL_STATE_PREPARING;int remaining=4900;SpellInfo info;Targets m_targets;
 std::shared_ptr<AiMmoSpellCompletion> completion=std::make_shared<AiMmoSpellCompletion>();
 unsigned getState()const{return state;}SpellInfo const* GetSpellInfo()const{return &info;}
 int GetCastTimeRemaining(){return remaining;}
 std::shared_ptr<AiMmoSpellCompletion const> ObserveAiMmoCompletion(){return completion;}};
struct Session{bool bot=true,logout=false;bool IsBot()const{return bot;}bool isLogingOut()const{return logout;}};
struct AuthorityGeneration{uint64_t n=2;uint64_t Generation()const{return n;}};
struct Player:Point{unsigned body=1,phase=1;bool world=true,alive=true,removing=false,teleport=false,flight=false;
 bool transport=false,trade=false,combat=false,group=false,bg=false,moving=false,los=true;void* duel=nullptr;
 Session session;Map mapObject;AuthorityGeneration soulChatAuthority;AiMmoGathering::Ledger soulGathering;
 Spline spline;Spline* movespline=&spline;Spell spell;Spell* current=&spell;
 ObjectGuid GetGUID()const{return{body};}Session* GetSession(){return &session;}bool IsInWorld()const{return world;}
 bool IsDuringRemoveFromWorld()const{return removing;}bool IsAlive()const{return alive;}Map* GetMap(){return &mapObject;}
 bool IsBeingTeleported()const{return teleport;}bool IsInFlight()const{return flight;}
 void* GetTransport(){return transport?this:nullptr;}void* GetTradeData(){return trade?this:nullptr;}
 unsigned GetPhaseMask()const{return phase;}bool IsInCombat()const{return combat;}void* GetGroup(){return group?this:nullptr;}
 bool InBattleground()const{return bg;}bool IsNonMeleeSpellCast(bool)const{return current!=nullptr;}
 bool InSamePhase(GameObject* g)const{return (phase&g->phase)!=0;}bool isMoving()const{return moving;}
 double GetDistance(GameObject* g)const{return std::abs(x-g->x);}bool IsWithinLOSInMap(GameObject*)const{return los;}
 Spell* GetCurrentSpell(int){return current;}};
struct PlayerbotAI{Player* bot=nullptr;bool real=false,master=false;AiMmoQuestActivity::Lease questActivity;
 struct {std::variant<std::monostate,NewRpgInfo::DoQuest> data;} rpgInfo;
 Player* GetBot(){return bot;}bool IsRealPlayer()const{return real;}bool HasRealPlayerMaster()const{return master;}};
''' + native + r'''
int main(){
 auto setup=[](Player& p){AiMmoGathering::Request r;r.id="lease";r.node=p.mapObject.node.guid;r.generation=2;r.expires=200000;
  r.spawn=9;r.entry=10;r.map=0;r.phase=1;r.skill=182;r.spell=2366;
  assert(p.soulGathering.Admit(r,120000,true));p.soulGathering.phase="casting";p.soulGathering.castAt=120000;};
 Player p;setup(p);PlayerbotAI ai;ai.bot=&p;auto s=AiMmoNativeTime::Capture(&ai);
 assert(s.casting&&!s.moving&&s.adapter=="gather"&&s.lease=="lease"&&s.target==9&&s.expires==200000);
 assert(s.cast==p.spell.completion->Identity()&&s.spell==2366&&s.remaining==4900);
 assert(p.soulGathering.phase=="casting"&&p.soulGathering.request.expires==200000&&p.soulGathering.castAt==120000);
 Spell replacement;p.current=&replacement;auto next=AiMmoNativeTime::Capture(&ai);assert(next.cast!=s.cast);
 for(int fault=0;fault<28;fault++){
  Player b;setup(b);PlayerbotAI a;a.bot=&b;
  if(fault==0)b.spell.m_targets.go.n++;
  if(fault==1)b.spell.info.Id++;
  if(fault==2)b.spell.remaining=0;
  if(fault==3)b.spell.state++;
  if(fault==4)b.spell.completion->Complete(false);
  if(fault==5)b.body=101;
  if(fault==6)a.real=true;
  if(fault==7)a.master=true;
  if(fault==8)b.trade=true;
  if(fault==9)b.combat=true;
  if(fault==10)b.group=true;
  if(fault==11)b.duel=&b;
  if(fault==12)b.bg=true;
  if(fault==13)b.teleport=true;
  if(fault==14)b.moving=true;
  if(fault==15)b.mapObject.node.x=6;
  if(fault==16)b.los=false;
  if(fault==17)b.mapObject.node.spawned=false;
  if(fault==18)b.mapObject.node.spawn++;
  if(fault==19)b.mapObject.node.entry++;
  if(fault==20)b.soulChatAuthority.n++;
  if(fault==21)b.soulGathering.request.expires=120100;
  if(fault==22)b.map++;
  if(fault==23)b.phase++;
  if(fault==24)b.world=false;
  if(fault==25)b.current=nullptr;
  if(fault==26)b.soulGathering.phase="walking";
  if(fault==27)b.spell.completion->Complete(true);
  auto bad=AiMmoNativeTime::Capture(&a);assert(!bad.casting&&bad.lease.empty());
 }
 assert(!AiMmoNativeTime::Capture(nullptr).body);
 // Unselected actors must not create a phantom ledger and consume one of the
 // fixed100 slots. Capture's empty sample is not an observation to publish.
 assert(AiMmoNativeTime::ledgers.empty());
 AiMmoNativeTime::Pulse(nullptr,100);
 Player outside;outside.body=101;PlayerbotAI unselected;unselected.bot=&outside;
 AiMmoNativeTime::Pulse(&unselected,100);
 assert(AiMmoNativeTime::ledgers.empty());
 AiMmoNativeTime::Pulse(&ai,100);
 assert(AiMmoNativeTime::ledgers.size()==1&&AiMmoNativeTime::ledgers.count(1)==1);
}
'''
with tempfile.TemporaryDirectory(prefix='ai-mmo-cast-time-') as temporary:
    test=Path(temporary)/'binding.cpp';test.write_text(source)
    executable=Path(temporary)/'binding'
    subprocess.run(['c++','-std=c++17','-pthread','-Wall','-Wextra','-Werror',
                    '-I',str(root/'runtime/native'),str(test),'-o',str(executable)],check=True)
    subprocess.run([str(executable)],check=True)
print('actual native harvest-cast timing binding: exact scope, replacement and 28 rejection cases passed')
