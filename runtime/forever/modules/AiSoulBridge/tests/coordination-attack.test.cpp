// Port of runtime/native/coordination-attack.test.cpp against AiSoulCoordinationCore.h (Forever).
// Build: c++ -std=c++20 -Wall -Wextra -Werror -I runtime/forever/modules/AiSoulBridge runtime/forever/modules/AiSoulBridge/tests/coordination-attack.test.cpp -o /tmp/coordination-attack-test
#include "AiSoulCoordinationCore.h"
#include <cassert>
using namespace AiSoul::CoordinationAttack;
AiSoul::CoordinationBinding::Request request(){AiSoul::CoordinationBinding::Request r;
 r.decision="00000000-0000-4000-8000-000000000001";r.boot="00000000-0000-4000-8000-000000000002";
 r.command="do attack my target";r.snapshot="exact";r.body=1;r.peer=2;r.generation=r.peerGeneration=1;
 r.target=3;r.observed=1000;r.expires=46000;return r;}
Impact hit(){Impact h;h.wall=2000;h.steady=12000;h.target=3;h.healthBefore=100;h.healthAfter=90;
 h.damage=10;h.scope=h.weapon=true;return h;}
int main(){
 auto r=request();Track t(r,1100,11100,0,true);t.Dispatched(true);t.Record(hit());assert(t.Read());
 assert(t.Read()->impact.damage==10&&t.Read()->elapsed==900);auto later=hit();later.damage=100;t.Record(later);
 assert(t.Read()->impact.damage==10);
 Track lethal(r,1100,11100,0,true);lethal.Dispatched(true);auto kill=hit();kill.healthAfter=0;kill.damage=100;
 lethal.Record(kill);assert(lethal.Read()&&lethal.Read()->impact.healthAfter==0);
 Track caster(r,1100,11100,0,true);caster.Dispatched(true);auto spell=hit();spell.weapon=false;spell.spell=133;
 spell.castCreated=11500;caster.Record(spell);assert(caster.Read()&&caster.Read()->castAfterDispatch==400);
 for(int fault=0;fault<17;fault++){
  Track bad(r,1100,11100,fault==0?3:0,fault!=1);bad.Dispatched(fault!=2);auto h=hit();
  if(fault==3)h.scope=false;
  if(fault==4)h.target=4;
  if(fault==5)h.damage=0;
  if(fault==6)h.healthAfter=h.healthBefore;
  if(fault==7)h.damage=11;
  if(fault==8)h.steady=11100;
  if(fault==9)h.wall=r.expires;
  if(fault==10)h.wall+=100;
  if(fault==11)h.spell=133;
  if(fault==12)h.castCreated=11500;
  if(fault==13){h.weapon=false;h.spell=133;h.castCreated=11000;}
  if(fault==14){h.weapon=false;h.spell=133;h.castCreated=h.steady+1;}
  if(fault==15)h.weapon=false;
  if(fault==16)bad.Revoke();
  bad.Record(h);assert(!bad.Read());
 }
 Ledger l;l.Begin(r,1100,11100,0,true);auto* a=l.Get(1,1,r.decision);assert(a);a->Dispatched(true);
 assert(l.Current(1,1,2000));auto follow=r;follow.decision.back()='3';follow.command="do follow";
 l.Begin(follow,1500,11500,0,true);assert(!l.Current(1,1,2000));a->Record(hit());assert(!a->Read());
 auto next=r;next.generation=2;next.decision.back()='4';l.Begin(next,1500,11500,0,true);
 assert(!l.Get(1,1,r.decision)&&l.Get(1,2,next.decision));
 l.Begin(r,1600,11600,0,true);assert(l.Get(1,2,next.decision));
}
