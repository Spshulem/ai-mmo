#include "../runtime/native/AiMmoQuestActivity.h"
#include <cassert>
#include <iostream>

int main()
{
    using namespace AiMmoQuestActivity;
    std::string first="00000000-0000-4000-8000-000000000001";
    std::string second="00000000-0000-4000-8000-000000000002";
    for(bool schedulerAlreadyExpired : {false,true})
    {
        Lease lease;
        Request a{first,10,0,200}, b{second,20,0,400};
        assert(lease.Admit(a,100,true,10,0,first));
        assert(!lease.RetireExpired(199,10,0,first));
        assert(!lease.RetireExpired(200,11,0,first));
        assert(!lease.RetireExpired(200,10,1,first));
        assert(!lease.RetireExpired(200,10,0,second));
        if(schedulerAlreadyExpired) assert(!lease.Active(200,true,10,0,first));
        assert(lease.RetireExpired(200,10,0,first));
        assert(!lease.Admit(a,201,true,10,0,first));
        a.expires=500;
        assert(!lease.Admit(a,201,true,10,0,first));
        assert(lease.Admit(b,201,true,20,0,second));
        assert(!lease.RetireExpired(250,10,0,first));
        assert(lease.Active(250,true,20,0,second));
        assert(!lease.RetireExpired(399,20,0,second));
        assert(lease.RetireExpired(400,20,0,second));
    }
    std::cout << "Exact expired quest retirement and replay fencing PASS\n";
}
