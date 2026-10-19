"""Execute the actual observational quest-combat binding with native API doubles."""
from pathlib import Path
import subprocess
import tempfile

root=Path(__file__).resolve().parents[1]
native=(root/'runtime/native/AiMmoNativeCombatTimeNative.h').read_text()
native=native[native.index('inline void CaptureQuestCombat'):native.index('inline void CaptureDuelMelee')]
source=r'''
#include "AiMmoNativeTime.h"
#include "AiMmoQuestActivity.h"
#include "AiMmoOwnedQuestTarget.h"
#include "AiMmoSpellCompletion.h"
#include <cassert>
#include <variant>
using uint32=uint32_t;
constexpr int QUEST_STATUS_INCOMPLETE=1,CURRENT_GENERIC_SPELL=1,SPELL_STATE_PREPARING=1,UNIT_STATE_MELEE_ATTACKING=1,LOOT_CORPSE=1;
struct Guid{uint64_t n=1000;uint64_t GetRawValue()const{return n;}bool operator!=(Guid g)const{return n!=g.n;}};
struct Quest{int32_t RequiredNpcOrGo[1]={25};uint32_t RequiredNpcOrGoCount[1]={1},RequiredItemId[1]={0},RequiredItemCount[1]={0};};
struct Status{uint32_t CreatureOrGOCount[1]={0},ItemCount[1]={0};};
struct LootItem{bool reference=false;uint32_t itemid=5;};
struct Loot{std::vector<LootItem*> Entries;};
struct DropMapValue{static inline Loot loot;static Loot* GetLootTemplate(Guid,int){return &loot;}};
struct ObjectMgr{Quest quest;bool found=true;Quest const* GetQuestTemplate(uint32){return found?&quest:nullptr;}};
inline ObjectMgr manager;inline ObjectMgr* sObjectMgr=&manager;
struct Unit{Guid guid;bool creature=true,alive=true,world=true;uint32_t entry=25;void* map=reinterpret_cast<void*>(1);
 Unit* ToCreature(){return creature?this:nullptr;}bool IsInWorld()const{return world;}bool IsAlive()const{return alive;}
 Guid GetGUID()const{return guid;}uint32_t GetEntry()const{return entry;}void* GetMap()const{return map;}};
struct Player;
struct SpellInfo{uint32_t Id=133;bool positive=false;bool IsPositive()const{return positive;}};
struct Targets{Guid target;Guid GetUnitTargetGUID()const{return target;}};
struct Spell{Player* caster=nullptr;Player* original=nullptr;int state=SPELL_STATE_PREPARING,remaining=1000;
 bool triggered=false;uint64_t created=0;SpellInfo info;Targets m_targets;
 std::shared_ptr<AiMmoSpellCompletion> completion=std::make_shared<AiMmoSpellCompletion>();
 int getState()const{return state;}SpellInfo const* GetSpellInfo()const{return &info;}Player* GetCaster()const{return caster;}
 Player* GetOriginalCaster()const{return original;}bool IsTriggered()const{return triggered;}
 uint64_t AiMmoCreatedSteady()const{return created;}int GetCastTimeRemaining()const{return remaining;}
 std::shared_ptr<AiMmoSpellCompletion const> ObserveAiMmoCompletion(){return completion;}};
struct Player:Unit{bool group=false,bg=false,moving=false,los=true,phase=true,validTarget=true,attacking=true,range=true,channel=false;
 void* duel=nullptr;int status=QUEST_STATUS_INCOMPLETE;std::map<uint32_t,Status> statuses{{9,{}}};
 Unit target;Unit* victim=&target;Spell spell;Spell* cast=&spell;
 void* GetGroup(){return group?this:nullptr;}bool InBattleground()const{return bg;}bool isMoving()const{return moving;}
 int GetQuestStatus(uint32)const{return status;}auto const& getQuestStatusMap()const{return statuses;}
 Unit* GetVictim(){return victim;}bool IsValidAttackTarget(Unit*)const{return validTarget;}
 bool InSamePhase(Unit*)const{return phase;}bool IsWithinLOSInMap(Unit*)const{return los;}
 Spell* GetCurrentSpell(int){return cast;}bool IsNonMeleeSpellCast(bool)const{return cast||channel;}
 bool HasUnitState(int)const{return attacking;}bool IsWithinMeleeRange(Unit*)const{return range;}};
namespace NewRpgInfo{struct DoQuest{uint32_t questId=9;std::string commitmentId="22222222-2222-4222-a222-222222222222";};}
struct Control{bool revoked=false;bool Revoked(std::string const&)const{return revoked;}};
struct PlayerbotAI{Player* p;Control questControl;AiMmoQuestActivity::Lease questActivity;
 struct{std::variant<std::monostate,NewRpgInfo::DoQuest> data=NewRpgInfo::DoQuest{};}rpgInfo;
 Player* GetBot(){return p;}};
namespace AiMmoNativeTime{
''' + native + r'''
}
int main(){
 auto setup=[](Player& p,PlayerbotAI& ai){
  NewRpgInfo::DoQuest q;AiMmoQuestActivity::Request r{q.commitmentId,9,0,200000,false};
  assert(ai.questActivity.Admit(r,120000,true,9,0,q.commitmentId));
  auto admitted=ai.questActivity.ObserveAdmittedSteady(120100,9,0,q.commitmentId);assert(admitted>0);
  p.spell.caster=p.spell.original=&p;p.spell.created=admitted+1;
  AiMmoNativeTime::Sample s;s.eligible=true;s.wall=120100;s.steady=admitted+100;return s;
 };
 Player p;PlayerbotAI ai{&p,{}, {}, {}};auto s=setup(p,ai);AiMmoNativeTime::CaptureQuestCombat(&ai,s);
 assert(s.casting&&s.adapter=="quest"&&s.target==9&&s.enemy==1000&&s.expires==200000&&s.spell==133);
 auto melee=setup(p,ai);p.cast=nullptr;AiMmoNativeTime::CaptureQuestCombat(&ai,melee);
 assert(melee.melee&&!melee.casting&&melee.enemy==1000&&melee.lease==s.lease);
 for(int fault=0;fault<30;fault++){
  Player b;PlayerbotAI a{&b,{}, {}, {}};auto bad=setup(b,a);
  if(fault==0)bad.eligible=false;
  if(fault==1)b.group=true;
  if(fault==2)b.bg=true;
  if(fault==3)b.duel=&b;
  if(fault==4)b.moving=true;
  if(fault==5)a.questControl.revoked=true;
  if(fault==6)b.status=2;
  if(fault==7)std::get<NewRpgInfo::DoQuest>(a.rpgInfo.data).commitmentId="other";
  if(fault==8)b.victim=nullptr;
  if(fault==9)b.target.creature=false;
  if(fault==10)b.target.world=false;
  if(fault==11)b.target.alive=false;
  if(fault==12)b.validTarget=false;
  if(fault==13)b.target.map=nullptr;
  if(fault==14)b.phase=false;
  if(fault==15)b.los=false;
  if(fault==16)b.target.entry=26;
  if(fault==17)b.statuses[9].CreatureOrGOCount[0]=1;
  if(fault==18)b.spell.info.positive=true;
  if(fault==19)b.spell.triggered=true;
  if(fault==20)b.spell.m_targets.target.n++;
  if(fault==21)b.spell.created--;
  if(fault==22)b.spell.created=bad.steady+1;
  if(fault==23)b.spell.caster=nullptr;
  if(fault==24)b.spell.original=nullptr;
  if(fault==25)b.spell.completion->Complete(false);
  if(fault==26){b.cast=nullptr;b.attacking=false;}
  if(fault==27){b.cast=nullptr;b.range=false;}
  if(fault==28){b.cast=nullptr;b.channel=true;}
  if(fault==29)bad.wall=200000;
  AiMmoNativeTime::CaptureQuestCombat(&a,bad);assert(!bad.casting&&!bad.melee&&bad.lease.empty());
 }
 // A rejected observation must not retire the admitted authority.
 NewRpgInfo::DoQuest q;assert(ai.questActivity.ObserveCurrent(120101,9,0,q.commitmentId));
 auto none=s;none.lease.clear();none.casting=false;AiMmoNativeTime::CaptureQuestCombat(nullptr,none);assert(none.lease.empty());
}
'''
with tempfile.TemporaryDirectory(prefix='ai-mmo-quest-time-') as temporary:
    test=Path(temporary)/'binding.cpp';test.write_text(source)
    executable=Path(temporary)/'binding'
    subprocess.run(['c++','-std=c++17','-pthread','-Wall','-Wextra','-Werror',
                    '-I',str(root/'runtime/native'),str(test),'-o',str(executable)],check=True)
    subprocess.run([str(executable)],check=True)
print('actual native quest combat observation: cast/melee positives and30 rejection cases passed')
