// Port of runtime/native/coordination-time.test.cpp against AiSoulCoordinationCore.h (Forever).
// Build: c++ -std=c++20 -Wall -Wextra -Werror -I runtime/forever/modules/AiSoulBridge runtime/forever/modules/AiSoulBridge/tests/coordination-time.test.cpp -o /tmp/coordination-time-test
#include "AiSoulCoordinationCore.h"
#include <cassert>
using namespace AiSoul::CoordinationTime;
AiSoul::CoordinationBinding::Request request(){return {"11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222","do follow","original-scope",1,2,3,4,2,1000,46000};}
int main(){
    Ledger l;auto r=request();l.Begin(r,1000);assert(!l.Read(1,3,1100));
    l.Returned(r,10,1100,true);assert(l.Read(1,3,1200));
    assert(!l.ObserveMotion(1,3,r.decision,1200,10));
    assert(l.ObserveMotion(1,3,r.decision,1300,11));
    assert(l.ObserveMotion(1,3,r.decision,1400,11));
    assert(!l.ObserveMotion(1,3,r.decision,1500,12));assert(!l.Read(1,3,1600));
    l.Begin(r,1600);l.Returned(r,12,1700,true);assert(!l.Read(1,3,1800)); // no rearm
    Ledger delayed;delayed.Begin(r,1000);delayed.Returned(r,10,1100,true);
    assert(!delayed.ObserveMotion(1,3,r.decision,2101,11));assert(!delayed.Read(1,3,2102));
    Ledger failed;failed.Begin(r,1000);failed.Returned(r,10,1100,false);
    failed.Returned(r,10,1200,true);assert(!failed.Read(1,3,1300));
    Ledger replaced;replaced.Begin(r,1000);replaced.Returned(r,10,1100,true);
    auto attack=r;attack.decision="33333333-3333-4333-8333-333333333333";attack.command="do attack my target";
    replaced.Begin(attack,1200);assert(!replaced.Read(1,3,1300));
    replaced.Returned(attack,10,1400,true);assert(!replaced.Read(1,3,1500));
    Ledger expires;expires.Begin(r,1000);expires.Returned(r,10,1100,true);
    assert(!expires.Read(1,4,1200)&&!expires.Read(1,3,46000));
    auto newer=r;newer.generation=4;expires.Begin(newer,1200);expires.Returned(newer,10,1300,true);
    expires.Begin(r,1400);expires.Returned(r,10,1500,true);assert(expires.Read(1,4,1600)&&!expires.Read(1,3,1600));
}
