#include "../runtime/native/AiMmoAuctionCollection.h"
#include <cassert>

int main()
{
    using namespace AiMmoAuctionCollection;
    auto r=Parse("2589:0:2:30:2","               b:80:80:10:4:0:0");
    assert(r&&r->buyer==11&&r->auction==30&&r->amount==86&&r->fee==4);
    for(auto s:{"2589:0:1:30:2","2589:0:2:30:21","2590:0:2:30:2","2589:0:2:0:2","2589:0:2:30:2:extra"})
        assert(!Parse(s,"b:80:80:10:4:0:0"));
    for(auto b:{"b:80:80:1001:4:0:0","b:80:80:10:81:0:0","b:81:80:10:4:0:0","b:80:10001:10:4:0:0",
        "b:80:80:10:4:0","b:80:80:10:4:0:0:0","100000000:80:80:10:4:0:0","b:80:80:10:4:-1:0"})
        assert(!Parse("2589:0:2:30:2",b));
    std::string boot="00000000-0000-4000-8000-000000000001";Ledger ledger;
    assert(!ledger.Record(*r,boot,3,10,41,5000000,1000,1085,86));
    assert(!ledger.Record(*r,boot,3,10,41,5000000,1000,1086,85));
    assert(!ledger.Record(*r,boot,3,11,41,5000000,1000,1086,86));
    assert(ledger.Record(*r,boot,3,10,41,5000000,1000,1086,86));
    assert(!ledger.Record(*r,boot,3,10,41,5000001,1086,1172,86));
    auto w=ledger.Read(30,10,3,boot,5000001);assert(w&&w->mail==41&&w->moneyAfter==1086);
    assert(!ledger.Read(30,10,4,boot,5000001));assert(!ledger.Read(30,12,3,boot,5000001));
    assert(!ledger.Read(30,10,3,"00000000-0000-4000-8000-000000000002",5000001));
    assert(!ledger.Read(30,10,3,boot,4999999));assert(!ledger.Read(30,10,3,boot,5300001));
    assert(!ledger.Record(*r,boot,3,10,42,5000000,0xffffffffU-85,0,86));
}
