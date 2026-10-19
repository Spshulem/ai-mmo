#include "AiMmoDungeonProgress.h"
#include <cassert>
#include <iostream>
using namespace AiMmoDungeonProgress;
int main()
{
    std::vector<Encounter> entries{{8,3,0,100,6},{4,0,0,200,0},{6,1,1,300,0}};
    auto complete=Validate(entries,11);
    assert(complete && complete->requiredMask==11 && complete->finalMask==8);
    assert(complete->encounters[0].id==4 && complete->encounters[2].id==8);
    assert(Validate(entries,0) && Validate(entries,3));
    assert(!Validate(entries,4) && !Validate({},0));
    auto changed=entries;changed[0].index=32;assert(!Validate(changed,0));
    changed=entries;changed[0].index=1;assert(!Validate(changed,0));
    changed=entries;changed[0].id=4;assert(!Validate(changed,0));
    changed=entries;changed[0].creditType=2;assert(!Validate(changed,0));
    changed=entries;changed[0].creditEntry=0;assert(!Validate(changed,0));
    changed=entries;changed[0].lastDungeon=0;assert(!Validate(changed,0));
    changed=entries;changed[1].lastDungeon=6;assert(!Validate(changed,0));
    changed=entries;changed[0].lastDungeon=7;assert(!Validate(changed,0));
    assert(Validate({{1,31,0,1,6}},0x80000000)->requiredMask==0x80000000);
    entries.clear();for(unsigned i=0;i<33;++i)entries.push_back({i+1,i,0,i+1,i==32?6u:0u});
    assert(!Validate(entries,0));
    std::cout<<"Native loaded catalog canonicalization, exact final mask and invalid data rejection PASS\n";
}
