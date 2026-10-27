#include "../runtime/native/AiMmoGathering.h"
#include <cassert>
int main()
{
    using namespace AiMmoGathering;
    Request r{"lease", 100, 7, 10000, 3, 5, 0, 1, 182, 2366};
    Ledger l;
    assert(!l.Admit(r, 1, false)); assert(l.Admit(r, 1, true));
    assert(!l.Admit(r, 1, true)); assert(!l.Finish());
    assert(!l.Acquired(2,7,0,1,100,2447,1,8)); // Walking is not acquisition.
    l.phase="looting";
    assert(!l.Acquired(2,8,0,1,100,2447,1,8));
    assert(!l.Acquired(2,7,1,1,100,2447,1,8));
    assert(!l.Acquired(2,7,0,2,100,2447,1,8));
    assert(!l.Acquired(2,7,0,1,101,2447,1,8));
    assert(!l.Acquired(10000,7,0,1,100,2447,1,8));
    assert(!l.Acquired(2,7,0,1,100,2447,0,8));
    assert(l.Acquired(2,7,0,1,100,2447,2,8)); assert(l.Finish());
    assert(l.acquired.size()==1 && l.acquired[0].count==2);
    assert(!l.Acquired(2,7,0,1,100,2447,1,8)); assert(!l.Admit(r,2,true));
    r.id="next"; assert(l.Admit(r,2,true)); l.Fail("cancelled");
    assert(!l.Admit(r,3,true)); assert(!l.Finish());
    r.id="expired"; assert(!l.Admit(r,10000,true));
    r.id="oversized";r.expires=120002;assert(!l.Admit(r,1,true));
    r.expires=10000;r.skill=333;assert(!l.Admit(r,1,true));
    r.skill=186;r.spell=2575;assert(l.Admit(r,1,true));
    l.phase="looting";
    for(unsigned n=0;n<16;++n)assert(l.Acquired(2,7,0,1,100,2770,1,8+n));
    assert(!l.Acquired(2,7,0,1,100,2770,1,50));
    l.Fail("expired"); assert(l.acquired.size()==16 && !l.Finish());
}
