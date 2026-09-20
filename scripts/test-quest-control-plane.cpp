#include "../runtime/native/AiMmoQuestDispatch.h"
#include <cassert>
#include <iostream>

int main()
{
    using AiMmoQuestDispatch::Command;
    std::string id="00000000-0000-4000-8000-000000000001";
    std::string text="rpg do quest activity "+id+" 348 0 1300000";
    assert(Command(true,true,true,text)==text.substr(13));
    assert(Command(true,true,true,"rpg do quest fence")=="fence");
    assert(!Command(false,true,true,text));
    assert(!Command(true,false,true,text));
    assert(!Command(true,true,false,text));
    for(auto bad:{"nc +new rpg", "rpg do quest 348", "rpg do quest fence extra", "invite", "reset"})
        assert(!Command(true,true,true,bad));
    assert(!Command(true,true,true,text+" extra"));
    assert(!Command(true,true,true,"rpg do quest activity invalid 348 0 1300000"));
    assert(!Command(true,true,true,"rpg do quest activity "+id+" 0 0 1300000"));
    // Selection is not authority: the unchanged native lease guard rejects
    // expired, wrong-target and replayed requests even on the control path.
    auto request=*AiMmoQuestActivity::Parse(*Command(true,true,true,text));
    AiMmoQuestActivity::Lease lease;
    assert(!lease.Admit(request,1000000,false,348,0,id));
    assert(!lease.Admit(request,1000000,true,349,0,id));
    assert(lease.Admit(request,1000000,true,348,0,id));
    assert(!lease.Active(1300000,true,348,0,id));
    assert(!lease.Admit(request,1300001,true,348,0,id));
    std::cout<<"Bounded self-only quest control and native authority preservation PASS\n";
}
