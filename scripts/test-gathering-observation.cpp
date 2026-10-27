#include "../runtime/native/AiMmoGatheringObservation.h"
#include <cassert>
struct Lock { unsigned Type[8]{}, Index[8]{}, Skill[8]{}; };
int main()
{
    auto skill = [](unsigned index) { return index == 2 ? 182u : index == 3 ? 186u : 0u; };
    auto requirement = [&](Lock const* lock) {
        return AiMmoGatheringObservation::ResourceRequirement(lock, 2, 182, 186, skill);
    };
    assert(!requirement(nullptr)); Lock lock; assert(!requirement(&lock));
    lock.Type[0]=2; lock.Index[0]=2; lock.Skill[0]=75;
    auto herb=requirement(&lock); assert(herb && herb->skill==182 && herb->value==75);
    lock.Index[0]=3; lock.Skill[0]=125;
    auto ore=requirement(&lock); assert(ore && ore->skill==186 && ore->value==125);
    lock.Type[1]=1; assert(!requirement(&lock)); // An item key is not a profession resource.
    lock.Type[1]=2; lock.Index[1]=2; assert(!requirement(&lock)); // Mixed skill mechanisms.
    lock.Index[1]=3; lock.Skill[1]=150; assert(requirement(&lock)->value==150);
    lock.Index[1]=99; assert(!requirement(&lock));
    lock.Type[1]=0; lock.Index[0]=99; assert(!requirement(&lock));
    lock.Type[0]=7; assert(!requirement(&lock));
}
