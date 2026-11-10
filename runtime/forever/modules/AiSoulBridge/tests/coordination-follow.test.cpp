// Port of runtime/native/coordination-follow.test.cpp against AiSoulCoordinationCore.h (Forever).
// Build: c++ -std=c++20 -Wall -Wextra -Werror -I runtime/forever/modules/AiSoulBridge runtime/forever/modules/AiSoulBridge/tests/coordination-follow.test.cpp -o /tmp/coordination-follow-test
#include "AiSoulCoordinationCore.h"
#include <cassert>
using namespace AiSoul::CoordinationFollow;
AiSoul::CoordinationBinding::Request request(){return {"11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222","do follow","original-scope",1,2,3,4,2,1000,46000};}
Sample start(){return {1000,1000,10,10,0,0,0,20,0,0,true,true,false};}
Sample at(uint64_t time,double x){auto s=start();s.wall=s.steady=time;s.motion=11;s.progress=time-1000;s.x=x;return s;}
Track ready(){Track t(request(),start());t.Dispatched(true);t.Observe(at(1500,4));return t;}
int main(){
    auto good=ready();good.Observe(at(2000,8));assert(!good.Read());good.Observe(at(2500,11));assert(good.Read());
    auto original=good.Read();good.Observe(at(90000,999));assert(good.Read()->finish.wall==original->finish.wall);
    for(int mode=0;mode<9;++mode){auto t=ready();auto s=at(2000,11);
        if(mode==0)s.scope=false;
        if(mode==1)s.following=false;
        if(mode==2)s.motion=12;
        if(mode==3)s.progress=400;
        if(mode==4)s.steady=4000;
        if(mode==5)s.px=10;
        if(mode==6)s.x=100;
        if(mode==7)s.wall=46000;
        if(mode==8)s.x=NAN;
        t.Observe(s);t.Observe(at(2500,11));assert(!t.Read());}
    Track failed(request(),start());failed.Dispatched(false);failed.Observe(at(1500,4));failed.Observe(at(2000,11));assert(!failed.Read());
    auto old=at(1500,4);old.motion=10;Track noNew(request(),start());noNew.Dispatched(true);noNew.Observe(old);noNew.Observe(at(2000,11));assert(!noNew.Read());
    auto still=ready();auto s=at(2000,4);s.px=12;still.Observe(s);assert(!still.Read());
    Ledger l;auto r=request();l.Begin(r,start());auto* t=l.Get(1,3,r.decision);assert(t);t->Dispatched(true);
    l.Begin(r,start());t=l.Get(1,3,r.decision);t->Observe(at(1500,4));t->Observe(at(2000,11));assert(t->Read());
    assert(!l.Get(1,4,r.decision));r.generation=4;l.Begin(r,start());assert(!l.Get(1,3,r.decision));
    r.generation=3;l.Begin(r,start());assert(!l.Get(1,3,r.decision));
}
