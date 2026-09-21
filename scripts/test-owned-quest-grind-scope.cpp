#include "../runtime/native/AiMmoOwnedQuestTarget.h"
#include "../runtime/native/AiMmoQuestActivity.h"
#include <cassert>
#include <unordered_map>
#include <vector>

struct Quest {int32_t RequiredNpcOrGo[4]{80}; uint32_t RequiredNpcOrGoCount[4]{2};
    uint32_t RequiredItemId[6]{},RequiredItemCount[6]{};};
struct Status {uint32_t CreatureOrGOCount[4]{},ItemCount[6]{};};
int main()
{
    using namespace AiMmoOwnedQuestTarget;
    Quest quest;Status status;
    std::unordered_multimap<uint32_t,int32_t> drops{{100,81},{100,82},{100,-83}};
    auto sources=[&](uint32_t item){std::vector<int32_t> result;
        auto range=drops.equal_range(item);
        for(auto it=range.first;it!=range.second;++it)result.push_back(it->second);
        return result;};
    assert(Needed(quest,status,80,sources));
    assert(!Needed(quest,status,81,sources));
    assert(!Proactive(true,true,false,true)); // The prior XP-only test admitted this unrelated mob.
    assert(Proactive(true,true,true,false)); // Grey quest target remains usable.
    assert(!Proactive(true,false,true,true)); // Expired/revoked scope never grants a pull.
    assert(Proactive(false,false,false,true)); // Legacy behavior is unchanged.
    status.CreatureOrGOCount[0]=2;assert(!Needed(quest,status,80,sources));
    quest.RequiredNpcOrGo[0]=-80;status.CreatureOrGOCount[0]=0;
    assert(!Needed(quest,status,80,sources)); // Gameobject credit is not a creature kill.
    quest.RequiredItemId[5]=100;quest.RequiredItemCount[5]=3;
    assert(Needed(quest,status,81,sources));
    assert(Needed(quest,status,82,sources)); // Do not lose alternative drop sources.
    assert(!Needed(quest,status,83,sources)); // Negative source IDs are gameobjects.
    status.ItemCount[5]=3;assert(!Needed(quest,status,81,sources));
    status.ItemCount[5]=0;quest.RequiredItemId[5]=101;
    assert(!Needed(quest,status,81,sources)); // Another quest's items are not this scope.
    AiMmoQuestActivity::Lease lease;
    AiMmoQuestActivity::Request request{"00000000-0000-4000-8000-000000000001",45,0,2000};
    assert(lease.Admit(request,1000,true,45,0,request.commitment));
    assert(Proactive(true,lease.Active(1500,true,45,0,request.commitment),true,true));
    assert(!Proactive(true,lease.Active(2000,true,45,0,request.commitment),true,true));
}
