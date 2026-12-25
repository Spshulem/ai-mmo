"""Execute the native rescue adapter with real lease admission and fake game bodies."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / 'runtime/patches/mod-playerbots-owned-quest-survivor-rescue.patch').read_text()
added = '\n'.join(line[1:] for line in patch.splitlines() if line.startswith('+') and not line.startswith('+++'))
block = added[added.index('    // Soul-owned survivor'):]
for forbidden in ('TalkedToCreature(', 'KilledMonsterCredit(', 'CompleteQuest(', 'AddItem(', 'TeleportTo('):
    assert forbidden not in block
source = r'''
#include "AiMmoQuestActivity.h"
#include <cassert>
#include <list>
#include <map>
#include <vector>
using uint32=uint32_t;
constexpr int PLAYERSPELL_REMOVED=2;
struct Learned {int State=0;bool Active=true;};
struct Spell {uint32 SpellFamilyFlags[3]{0,0,0x80000000u};bool passive=false,positive=true;
 bool IsPassive()const{return passive;}bool IsPositive()const{return positive;}} spell;
struct Spells {Spell const* GetSpellInfo(uint32 id){return id==1?&spell:nullptr;}} spells;
auto* sSpellMgr=&spells;
struct Quest {int RequiredNpcOrGo[4]{16483};uint32 RequiredNpcOrGoCount[4]{1};} quest;
struct Manager {Quest const* GetQuestTemplate(uint32 id){assert(id==9283);return &quest;}} manager;
auto* sObjectMgr=&manager;
struct Bot;
struct Creature {
 bool alive=true,friendly=true,irradiated=true,stunned=false,samePhase=true,combat=true;float distance=8;
 bool IsAlive(){return alive;}bool IsFriendlyTo(Bot*){return friendly;}
 bool HasAura(uint32 id){return id==35046?irradiated:id==28630?stunned:false;}
 uint32 GetGUID(){return 7;}
} survivor;
struct Status {uint32 CreatureOrGOCount[4]{};};
struct Bot {
 bool alive=true,combat=false,casting=false,los=true;
 Learned learned;std::map<uint32,Learned*> book{{1,&learned}};
 std::map<uint32,Status> statuses{{9283,{}}};std::list<Creature*> nearby{&survivor};
 bool IsAlive(){return alive;}bool IsInCombat(){return combat;}bool IsNonMeleeSpellCast(bool){return casting;}
 auto& getQuestStatusMap(){return statuses;}auto& GetSpellMap(){return book;}
 void GetCreatureListWithEntryInGrid(std::list<Creature*>& out,uint32 entry,float range){assert(entry==16483&&range==80);out=nearby;}
 bool InSamePhase(Creature* c){return c->samePhase;}float GetDistance(Creature* c){return c->distance;}
 bool IsWithinLOSInMap(Creature*){return los;}
} actor;
struct AI {bool castable=true;int casts=0;bool CanCastSpell(uint32 id,Creature* c,bool known){assert(id==1&&c==&survivor&&known);return castable;}
 bool CastSpell(uint32 id,Creature* c){assert(id==1&&c==&survivor);++casts;c->stunned=true;return true;}} ai;
struct Data {uint32 questId=9283;std::string commitmentId="11111111-1111-4111-8111-111111111111";};
struct Action {
 Bot* bot=&actor;AI* botAI=&ai;AiMmoQuestActivity::Lease lease;uint64_t now=1000;bool eligible=true;int moves=0;
 Action(){Data d;assert(lease.Admit({d.commitmentId,9283,0,20000},now,true,9283,0,d.commitmentId));}
 bool SoulQuestRewardAllowed(uint32 id){Data d;return lease.Active(now,eligible,id,0,d.commitmentId);}
 bool MoveWorldObjectTo(uint32 guid){assert(guid==7);++moves;return true;}
 bool run(Data data={}){uint32 questId=data.questId;
BLOCK
 return false;}
};
void reset(){survivor=Creature{};spell=Spell{};ai=AI{};actor=Bot{};actor.book[1]=&actor.learned;}
int main(){
 reset();Action a;assert(a.run());assert(ai.casts==1&&a.moves==0);assert(survivor.combat); // Native script sets this flag.
 assert(!a.run());assert(ai.casts==1); // Native rescue is already in flight; no second cast or synthetic credit.
 for(int fault=0;fault<15;++fault){reset();Action b;Data d;
  switch(fault){case 0:b.now=20000;break;case 1:b.eligible=false;break;case 2:d.commitmentId="";break;
   case 3:d.questId=999;break;case 4:actor.combat=true;break;case 5:actor.alive=false;break;case 6:actor.casting=true;break;
   case 7:actor.learned.State=PLAYERSPELL_REMOVED;break;case 8:actor.learned.Active=false;break;
   case 9:spell.SpellFamilyFlags[2]=0;break;case 10:spell.positive=false;break;case 11:spell.passive=true;break;
   case 12:actor.statuses[9283].CreatureOrGOCount[0]=1;break;case 13:ai.castable=false;break;case 14:actor.book.clear();break;}
  assert(!b.run(d));assert(ai.casts==0&&b.moves==0);
 }
 for(int fault=0;fault<6;++fault){reset();Action b;
  switch(fault){case 0:survivor.alive=false;break;case 1:survivor.friendly=false;break;case 2:survivor.irradiated=false;break;
   case 3:survivor.stunned=true;break;case 4:survivor.samePhase=false;break;case 5:survivor.distance=90;break;}
  assert(!b.run());assert(ai.casts==0&&b.moves==0);
 }
 reset();Action distant;survivor.distance=40;assert(distant.run());assert(distant.moves==1&&ai.casts==0);
 reset();Action occluded;actor.los=false;assert(occluded.run());assert(occluded.moves==1&&ai.casts==0);
}
'''.replace('BLOCK', block)
with tempfile.TemporaryDirectory(prefix='ai-mmo-survivor-rescue-') as temporary:
    directory = Path(temporary)
    (directory / 'test.cpp').write_text(source)
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-I', str(root / 'runtime/native'),
                    str(directory / 'test.cpp'), '-o', str(directory / 'test')], check=True)
    subprocess.run([str(directory / 'test')], check=True)
print('PASS: rescue requires exact lease, known helpful spell and eligible native survivor; no credit is fabricated')
