"""Actual native scope/Lua boundary with native doubles, not gameplay evidence."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
for name in ['mod-playerbots-coordination-binding.patch', 'mod-ale-coordination-binding.patch']:
    subprocess.run(['git', 'apply', '--numstat', str(root/'runtime/patches'/name)], check=True)
native = (root/'runtime/native/AiMmoCoordinationNative.h').read_text()
native = native[native.index('namespace AiMmoCoordinationNative'):]
lua = (root/'runtime/native/AiMmoCoordinationLua.h').read_text()
lua = lua[lua.index('namespace LuaUnit'):]
follow_lua = (root/'runtime/native/AiMmoCoordinationFollowLua.h').read_text()
follow_lua = follow_lua[follow_lua.index('namespace AiMmoCoordinationFollow'):]
attack_native = (root/'runtime/native/AiMmoCoordinationAttackNative.h').read_text()
attack_native = attack_native[attack_native.index('namespace AiMmoCoordinationAttack'):]
attack_lua = (root/'runtime/native/AiMmoCoordinationAttackLua.h').read_text()
attack_lua = attack_lua[attack_lua.index('namespace AiMmoCoordinationAttack'):]
follow_time = (root/'runtime/native/AiMmoNativeFollowTimeNative.h').read_text()
follow_time = follow_time[follow_time.index('namespace AiMmoNativeTime'):]
patch = (root/'runtime/patches/mod-playerbots-coordination-binding.patch').read_text()
# Exercise the exact action branches that will be installed, not a rewritten
# interpretation of their target resolution. Canonical install/build is a
# separate required gate; these doubles do not certify physical gameplay.
added = [line[1:] for line in patch.splitlines() if line.startswith('+') and not line.startswith('+++')]
branches = []
for i, line in enumerate(added):
    if 'if (auto* binding' in line and i+2 < len(added) and added[i+2].strip() == '{':
        depth=0
        for end in range(i+2,len(added)):
            depth+=added[end].count('{')-added[end].count('}')
            if depth==0:
                branches.append('\n'.join(added[i:end+1]));break
assert len(branches) in (2, 3)
source = r'''
#include "AiMmoContinuousDuel.h"
#include "AiMmoCoordinationBinding.h"
#include "AiMmoCoordinationTime.h"
#include "AiMmoNativeTime.h"
#include "AiMmoCoordinationFollow.h"
#include "AiMmoCoordinationAttack.h"
#include "AiMmoSpellCompletion.h"
#include <cassert>
#include <cmath>
#include <cstdio>
#include <map>
#include <optional>
#include <sstream>
#include <type_traits>
#include <variant>
#include <vector>
constexpr int LANG_UNIVERSAL=0;
using int32=int32_t;
constexpr int FOLLOW_MOTION_TYPE=14;
constexpr int CHASE_MOTION_TYPE=15;
struct Unit;struct Player;
struct MovementGenerator{virtual ~MovementGenerator()=default;virtual int GetMovementGeneratorType(){return 0;}};
template<class T>struct FollowMovementGenerator:MovementGenerator{
 Unit* target=nullptr;int GetMovementGeneratorType()override{return FOLLOW_MOTION_TYPE;}Unit* GetTarget()const{return target;}};
struct MotionMaster{int type=0;MovementGenerator idle;FollowMovementGenerator<Player> follow;
 int GetCurrentMovementGeneratorType(){return type;}MovementGenerator* top(){return type==FOLLOW_MOTION_TYPE?&follow:&idle;}};
struct Spline{uint32_t id=10,progress=0;bool finalized=false;uint32_t GetId(){return id;}
 int32 timePassed(){return progress;}bool Finalized(){return finalized;}};
struct Guid{uint64_t n=0;uint32_t GetCounter()const{return n;}uint64_t GetRawValue()const{return n;}
 bool operator==(Guid b)const{return n==b.n;}bool operator!=(Guid b)const{return n!=b.n;}};
using ObjectGuid=Guid;using GuidVector=std::vector<Guid>;
template<class T>struct Slot{T value;void Set(T v){value=v;}};
struct Context{template<class T>Slot<T>* GetValue(char const*){static Slot<T> slot;return &slot;}} context;
struct Player;struct AI;
struct Unit{
 uint32_t id=0,map=0,instance=0,phase=1,health=100;float x=0;bool world=true,alive=true,removing=false;
 virtual ~Unit()=default;virtual Player* ToPlayer(){return nullptr;}
 Guid GetGUID(){return{id};}bool IsInWorld(){return world;}bool IsAlive(){return alive;}
 bool IsDuringRemoveFromWorld(){return removing;}uint32_t GetHealth(){return health;}
 uint32_t GetMapId(){return map;}uint32_t GetInstanceId(){return instance;}uint32_t GetPhaseMask(){return phase;}
 float GetPositionX(){return x;}float GetPositionY(){return 0;}float GetPositionZ(){return 0;}
};
struct Group{Guid leader{1000};Guid GetLeaderGUID(){return leader;}Guid GetGUID(){return{500};}};
struct Session{bool bot=true,logout=false;bool IsBot(){return bot;}bool isLogingOut(){return logout;}};
struct Player:Unit{
 Session session;Group* group=nullptr;AI* ai=nullptr;uint32_t team=0;Guid target;
 bool teleport=false,flight=false,transport=false,trade=false,attackable=true;
 bool combat=false,casting=false;void* duel=nullptr;
 bool IsInCombat(){return combat;}bool IsNonMeleeSpellCast(bool){return casting;}
 bool mutateTarget=false,duplicate=false;AiMmoSoulAuthority::Ledger soulChatAuthority;
 MotionMaster motion;Spline spline;Spline* movespline=&spline;Unit* followTarget=nullptr;
 Unit* victim=nullptr;Unit* GetVictim(){return victim;}
 MotionMaster* GetMotionMaster(){return &motion;}
 Player* ToPlayer()override{return this;}Session* GetSession(){return &session;}Group* GetGroup(){return group;}
 bool IsBeingTeleported(){return teleport;}bool IsInFlight(){return flight;}
 void* GetTransport(){return transport?this:nullptr;}void* GetTradeData(){return trade?this:nullptr;}
 float GetDistance(Unit* p){return std::abs(x-p->x);}
 uint32_t GetTeamId(){return team;}Guid GetTarget(){return target;}bool IsValidAttackTarget(Unit*){return attackable;}
 void Whisper(std::string const&,int,Player*);
};
std::map<uint64_t,Unit*> units;int attacks=0,follows=0;uint64_t attacked=0,followed=0;
struct AI{bool real=false;Player* master=nullptr;Player* bot=nullptr;Player* GetBot(){return bot;}bool IsRealPlayer(){return real;}
 Context* GetAiObjectContext(){return &context;}
 Unit* GetUnit(Guid g){return units.count(g.n)?units[g.n]:nullptr;}};
AI* GET_PLAYERBOT_AI(Player* p){return p->ai;}
using PlayerbotAI=AI;
// Pinned ServerFacade only exposes CHASE targets, never FOLLOW. Keep this
// distinction in the double: using it for follow used to pass an unreal mock.
struct ServerFacade{static ServerFacade& instance(){static ServerFacade f;return f;}
 Unit* GetChaseTarget(Player* p){return p->motion.type==CHASE_MOTION_TYPE?p->followTarget:nullptr;}};
namespace ObjectAccessor{Player* FindConnectedPlayer(Guid g){auto it=units.find(g.n);return it==units.end()?nullptr:it->second->ToPlayer();}}
enum DamageEffectType{DIRECT_DAMAGE,SPELL_DIRECT_DAMAGE,DOT,NODAMAGE};
struct CleanDamage{};struct SpellInfo{uint32_t Id=133;};
struct Spell{
 struct Targets{Guid target;Guid GetUnitTargetGUID()const{return target;}}m_targets;
 Unit* caster=nullptr;Unit* original=nullptr;SpellInfo const* info=nullptr;bool triggered=false;uint64_t created=0;
 Unit* GetCaster()const{return caster;}Unit* GetOriginalCaster()const{return original;}
 SpellInfo const* GetSpellInfo()const{return info;}bool IsTriggered()const{return triggered;}
 uint64_t AiMmoCreatedSteady()const{return created;}
};
using Value=std::variant<std::string,uint64_t,double,Player*>;
struct lua_State{std::map<int,Value> args;std::string snapshot,pendingText;double observed=0;bool result=false,text=false;int nils=0,tables=0;
 std::map<std::string,std::string> strings;std::map<std::string,double> numbers;};
void lua_pushnil(lua_State* l){++l->nils;}void lua_pushnumber(lua_State* l,double n){l->observed=n;l->text=false;}
void lua_newtable(lua_State* l){++l->tables;}void lua_pushstring(lua_State* l,char const* s){l->pendingText=s;l->text=true;}
void lua_setfield(lua_State* l,int,char const* key){if(l->text)l->strings[key]=l->pendingText;else l->numbers[key]=l->observed;}
namespace ALE{
 template<class T>T CHECKVAL(lua_State* l,int i){
  auto const& value=l->args.at(i);
  if constexpr(std::is_same_v<T,double>){
   if(auto* number=std::get_if<double>(&value))return *number;
   if(auto* integer=std::get_if<uint64_t>(&value))return static_cast<double>(*integer);
  }
  return std::get<T>(value);
 }
 template<class T>T* CHECKOBJ(lua_State* l,int i){return std::get<T*>(l->args.at(i));}
 void Push(lua_State* l,bool v){l->result=v;}void Push(lua_State* l,std::string const& v){l->snapshot=v;}
}
''' + native + follow_lua + attack_native + attack_lua + follow_time + r'''
struct AttackFixture{
 Player* bot;AI* botAI;Context* context=&::context;
 bool Attack(Unit* p){if(!p)return false;++attacks;attacked=p->id;return true;}
 bool Execute(){
''' + branches[0] + r'''
  // Pinned legacy AttackMyTargetAction ignores Event and uses the AI master.
  auto* master=botAI->master;return master&&Attack(botAI->GetUnit(master->GetTarget()));
 }
};
struct FollowFixture{
 Player* bot;bool Follow(Player* p){if(!p)return false;++follows;followed=p->id;return true;}
 bool Execute(){
''' + branches[1] + r'''
  return bot->ai->master&&Follow(bot->ai->master);
 }
};
struct FollowUsefulFixture{
 Player* bot;float formationDistance=0;
 bool Allows(){
  float distance=formationDistance;
''' + (branches[2] if len(branches)>2 else '') + r'''
  return distance>8;
 }
};
void Player::Whisper(std::string const& command,int,Player* receiver){
 assert(receiver==this);
 // Existing enrolled native chat permission rejects these do-commands without
 // its own permit. This adapter must not open, bypass or modify that gate.
 if(AiMmoSoulAuthority::Selected(id))return;
 if(mutateTarget)ObjectAccessor::FindConnectedPlayer(group->leader)->target={997};
 auto act=[&]{if(command=="do attack my target")AttackFixture{this,ai}.Execute();else if(FollowUsefulFixture{this}.Allows())FollowFixture{this}.Execute();};
 act();if(duplicate)act();
}
''' + lua + r'''
std::string decision(){static unsigned n=0;char v[40];std::snprintf(v,sizeof(v),"00000000-0000-4000-8000-%012u",++n);return v;}
int main(){
 std::string cohort="1";for(int i=2;i<=100;i++)cohort+=","+std::to_string(i);
 setenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS",cohort.c_str(),1);
 setenv("AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS","2",1);
 AiMmoContinuousDuel::BindBoot("00000000-0000-4000-8000-000000000001");
 Player bot,leader,master;bot.id=1;leader.id=1000;master.id=999;leader.target={998};master.target={997};leader.x=20;
 Unit enemy,other;enemy.id=998;other.id=997;
 units={{1,&bot},{1000,&leader},{999,&master},{998,&enemy},{997,&other}};
 Group group;bot.group=leader.group=&group;AI ai;bot.ai=&ai;ai.master=&master;ai.bot=&bot;
 // Reproduce the pinned legacy routing with a different consenting leader:
 // neither action uses that leader until the scoped native branch is entered.
 assert((AttackFixture{&bot,&ai}.Execute())&&attacked==other.id&&attacked!=leader.target.n);
 assert((FollowFixture{&bot}.Execute())&&followed==master.id&&followed!=leader.id);
 attacks=follows=0;attacked=followed=0;
 for(std::string command:{"do attack my target","do follow"}){
  lua_State read;read.args={{2,&leader},{3,command}};
  assert(LuaUnit::ReadSoulCoordinationContext(&read,&bot)==3&&read.result&&!read.nils);
  auto now=AiMmoContinuousDuel::Now();
  lua_State send;send.args={{2,&leader},{3,command},{4,decision()},{5,read.snapshot},{6,uint64_t(read.observed)},{7,now+10000}};
  bot.duplicate=true;
  assert(LuaUnit::IssueSoulCoordinationCommand(&send,&bot)==1&&send.result);
  if(command=="do follow")assert(follows==1&&followed==leader.id);
  else {assert(attacks==1&&attacked==enemy.id);
   assert(context.GetValue<GuidVector>("prioritized targets")->value.at(0).n==enemy.id);
   assert(context.GetValue<Guid>("pull target")->value.n==enemy.id);}
  assert(ai.master==&master&&!AiMmoCoordinationBinding::current);
  int count=attacks+follows;
  assert(LuaUnit::IssueSoulCoordinationCommand(&send,&bot)==1&&!send.result);
  assert(attacks+follows==count);bot.duplicate=false;
  for(int fault=0;fault<17;fault++){
   lua_State bad;bad.args=send.args;bad.args[4]=decision();
   switch(fault){case 0:bad.args[5]=std::string("changed");break;
    case 1:bad.args[6]=now+100000;break;case 2:bad.args[6]=now-60000;break;
    case 3:bad.args[7]=uint64_t(1);break;case 4:bad.args[7]=now+100000;break;
    case 5:bot.world=false;break;case 6:leader.alive=false;break;case 7:bot.session.bot=false;break;
    case 8:bot.teleport=true;break;case 9:leader.flight=true;break;case 10:bot.transport=true;break;
    case 11:leader.trade=true;break;case 12:leader.instance=1;break;case 13:leader.phase=2;break;
    case 14:group.leader={999};break;case 15:ai.real=true;break;case 16:leader.team=1;break;}
   assert(LuaUnit::IssueSoulCoordinationCommand(&bad,&bot)==1&&!bad.result);
   assert(attacks+follows==count&&!AiMmoCoordinationBinding::current);
   bot.world=leader.alive=bot.session.bot=true;bot.teleport=leader.flight=bot.transport=leader.trade=false;
   leader.instance=leader.team=0;leader.phase=1;group.leader={1000};ai.real=false;
  }
 }
 // A nearby actual leader is not useful even when the old formation is far.
 {
  auto scope=AiMmoCoordinationNative::Capture(&bot,&leader,"do follow");assert(scope);
  scope->decision=decision();scope->expires=scope->observed+10000;
  AiMmoCoordinationBinding::Dispatch dispatch(*scope,scope->observed,true);assert(dispatch.Admitted());
  leader.x=4;assert(!(FollowUsefulFixture{&bot,100}.Allows()));leader.x=20;
 }
 auto r=AiMmoCoordinationNative::Capture(&bot,&leader,"do attack my target");assert(r);
 lua_State changed;changed.args={{2,&leader},{3,std::string("do attack my target")},{4,decision()},
  {5,r->snapshot},{6,r->observed},{7,r->observed+10000}};
 bot.mutateTarget=true;int count=attacks;
 assert(LuaUnit::IssueSoulCoordinationCommand(&changed,&bot)==1&&!changed.result&&attacks==count);
 bot.mutateTarget=false;leader.target={998};bot.id=2;
 auto protectedScope=AiMmoCoordinationNative::Capture(&bot,&leader,"do attack my target");assert(protectedScope);
 changed.args[4]=decision();changed.args[5]=protectedScope->snapshot;changed.args[6]=protectedScope->observed;
 changed.args[7]=protectedScope->observed+10000;
 assert(LuaUnit::IssueSoulCoordinationCommand(&changed,&bot)==1&&!changed.result&&attacks==count);
 assert(!AiMmoSoulAuthority::Command("do attack my target")&&!AiMmoSoulAuthority::Command("do follow"));
 bot.id=1;
 auto follow=AiMmoCoordinationNative::Capture(&bot,&leader,"do follow");assert(follow);
 follow->decision=decision();follow->observed-=2000;follow->expires=follow->observed+45000;
 bot.followTarget=&leader;bot.motion.follow.target=&leader;bot.motion.type=FOLLOW_MOTION_TYPE;
 auto sample=AiMmoCoordinationFollow::SampleBody(&bot,&leader,*follow);
 assert(sample.scope&&sample.following&&sample.px==20&&sample.motion==10);
 bot.motion.follow.target=&master;assert(!AiMmoCoordinationFollow::SampleBody(&bot,&leader,*follow).following);bot.motion.follow.target=&leader;
 auto initial=sample;initial.wall-=1500;initial.steady-=1500;
 AiMmoCoordinationFollow::ledger.Begin(*follow,initial);
 AiMmoCoordinationFollow::DispatchedNative(*follow,true);
 auto* track=AiMmoCoordinationFollow::ledger.Get(1,follow->generation,follow->decision);assert(track);
 auto moving=sample;moving.wall-=1000;moving.steady-=1000;moving.x=4;moving.motion=11;moving.progress=500;track->Observe(moving);
 auto arrived=moving;arrived.wall+=500;arrived.steady+=500;arrived.x=11;arrived.progress=1000;track->Observe(arrived);assert(track->Read());
 lua_State receipt;receipt.args={{2,&leader},{3,follow->decision}};
 assert(LuaUnit::ReadSoulCoordinationFollow(&receipt,&bot)==1&&receipt.tables==1);
 assert(receipt.strings["decision_id"]==follow->decision&&receipt.strings["target_guid"]=="1000");
 assert(receipt.numbers["arrived_at_ms"]==arrived.wall&&receipt.numbers["actor_displacement"]==11);
 leader.instance=3;lua_State replaced;replaced.args=receipt.args;
 assert(LuaUnit::ReadSoulCoordinationFollow(&replaced,&bot)==1&&replaced.nils==1);leader.instance=0;
 // Execute the actual v5 follow capture; no HTTP/command return counts time.
 for(int fault=0;fault<22;fault++){
  auto scope=AiMmoCoordinationNative::Capture(&bot,&leader,"do follow");assert(scope);
  scope->decision=decision();scope->expires=scope->observed+44000;
  AiMmoCoordinationTime::ledger=AiMmoCoordinationTime::Ledger{};
  AiMmoCoordinationTime::ledger.Begin(*scope,scope->observed);
  AiMmoCoordinationTime::ledger.Returned(*scope,10,scope->observed,true);
  bot.spline.id=11;bot.motion.type=FOLLOW_MOTION_TYPE;bot.motion.follow.target=&leader;
  AiMmoNativeTime::Sample s;s.body=1;s.boot=scope->boot;s.generation=scope->generation;s.wall=scope->observed+100;s.eligible=true;
  if(fault==1)s.eligible=false;
  if(fault==2)s.lease="original-other-lease";
  if(fault==3)bot.duel=&bot;
  if(fault==4)bot.combat=true;
  if(fault==5)bot.casting=true;
  if(fault==6)bot.spline.finalized=true;
  if(fault==7)bot.spline.id=10;
  if(fault==8)s.boot="other";
  if(fault==9)s.generation++;
  if(fault==10)s.wall=scope->expires;
  if(fault==11)leader.instance=1;
  if(fault==12)leader.phase=2;
  if(fault==13)group.leader={999};
  if(fault==14)bot.motion.type=CHASE_MOTION_TYPE;
  if(fault==15)bot.motion.follow.target=&master;
  if(fault==16)bot.teleport=true;
  if(fault==17)leader.alive=false;
  if(fault==18)s.wall=scope->observed+1001;
  if(fault==19)bot.session.bot=false;
  if(fault==20){AiMmoCoordinationTime::ledger.ObserveMotion(1,scope->generation,scope->decision,scope->observed+50,12);}
  if(fault==21)ai.real=true;
  AiMmoNativeTime::CaptureCoordinationFollow(&ai,s);assert((!s.decision.empty())==(fault==0));
  if(fault==0){assert(s.adapter=="coordination"&&s.lease.empty()&&s.target==1000&&s.snapshot==scope->snapshot&&
    s.expires==scope->expires&&s.moving&&s.motion==11&&s.peerGeneration==scope->peerGeneration);}
  bot.duel=nullptr;bot.combat=bot.casting=bot.teleport=bot.spline.finalized=ai.real=false;
  bot.session.bot=leader.alive=true;leader.instance=0;leader.phase=1;group.leader={1000};
  bot.spline.id=10;bot.motion.type=FOLLOW_MOTION_TYPE;bot.motion.follow.target=&leader;
 }
 // Actual before/after impact functions and actual Lua serialization. These
 // are native doubles, not invented live gameplay evidence.
 bot.victim=&enemy;CleanDamage clean;SpellInfo info;
 for(int fault=0;fault<24;fault++){
  auto attack=AiMmoCoordinationNative::Capture(&bot,&leader,"do attack my target");assert(attack);
  attack->decision=decision();attack->observed-=2000;attack->expires=attack->observed+45000;
  auto now=AiMmoContinuousDuel::Now(),tick=AiMmoSpellCompletion::ClockNow();
  AiMmoCoordinationAttack::ledger=AiMmoCoordinationAttack::Ledger{};
  AiMmoCoordinationAttack::ledger.Begin(*attack,now-500,tick-500,0,true);
  AiMmoCoordinationAttack::DispatchedNative(*attack,true);
  Spell spell;spell.caster=spell.original=&bot;spell.info=&info;spell.m_targets.target=enemy.GetGUID();spell.created=tick-100;
  bool weapon=fault==0||fault==1;DamageEffectType type=weapon?DIRECT_DAMAGE:SPELL_DIRECT_DAMAGE;
  Unit* attacker=&bot;Unit* victim=&enemy;
  switch(fault){case 3:spell.created=tick-600;break;case 4:spell.triggered=true;break;
   case 5:spell.caster=&leader;break;case 6:spell.original=&leader;break;case 7:spell.m_targets.target={997};break;
   case 8:type=DOT;break;case 9:type=NODAMAGE;break;case 10:bot.session.bot=false;break;
   case 11:bot.session.logout=true;break;case 12:bot.removing=true;break;case 13:bot.victim=&other;break;
   case 14:leader.target={997};break;case 15:enemy.instance=1;break;case 16:enemy.phase=2;break;
   case 17:bot.trade=true;break;case 18:leader.alive=false;break;case 19:attacker=&other;break;}
  auto token=AiMmoCoordinationAttack::BeforeDamage(attacker,victim,type,weapon?&clean:nullptr,weapon?nullptr:&info,weapon?nullptr:&spell);
  if(fault==1){enemy.health=0;enemy.alive=false;bot.victim=nullptr;leader.target={0};}
  else if(fault!=20)enemy.health=90;
  if(fault==21)leader.instance=1;
  if(fault==22){bot.soulChatAuthority.~Ledger();new(&bot.soulChatAuthority) AiMmoSoulAuthority::Ledger();}
  if(fault==23){auto newer=*attack;newer.command="do follow";newer.decision=decision();
   AiMmoCoordinationAttack::ledger.Begin(newer,now,tick,0,true);}
  AiMmoCoordinationAttack::AfterDamage(token,attacker,victim);
  auto* track=AiMmoCoordinationAttack::ledger.Get(1,attack->generation,attack->decision);
  assert(track);assert(bool(track->Read())==(fault<3));
  if(fault<3){lua_State damage;damage.args={{2,&leader},{3,attack->decision}};
   assert(LuaUnit::ReadSoulCoordinationAttack(&damage,&bot)==1&&damage.tables==1);
   assert(damage.strings["format"]=="native-consented-target-damage-v1"&&damage.strings["target_guid"]=="998");
   assert(damage.numbers["damage"]==(fault==1?100:10)&&damage.numbers["spell_id"]==(fault==2?133:0));}
  enemy.health=100;enemy.alive=true;enemy.phase=1;enemy.instance=0;bot.victim=&enemy;leader.target={998};
  bot.session.bot=true;bot.session.logout=bot.removing=bot.trade=false;leader.alive=true;leader.instance=0;
 }
 bot.id=101;assert(!AiMmoCoordinationNative::Capture(&bot,&leader,"do follow"));
}
'''
with tempfile.TemporaryDirectory(prefix='ai-mmo-coordination-native-') as directory:
    path=Path(directory)
    (path/'test.cpp').write_text(source)
    subprocess.run(['c++','-std=c++17','-Wall','-Wextra','-Werror','-I',str(root/'runtime/native'),
                    str(path/'test.cpp'),'-o',str(path/'test')],check=True)
    subprocess.run([str(path/'test')],check=True)
print('native coordination binding boundary: PASS (not gameplay certification)')
