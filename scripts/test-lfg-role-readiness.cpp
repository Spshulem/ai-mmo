#include "../runtime/native/AiMmoLfgRoleReadiness.h"

#include <cassert>
#include <initializer_list>

int main()
{
    using AiMmoLfgRoleReadiness::ShouldInitializeTalents;
    using AiMmoLfgRoleReadiness::TankSpecForSeed;

    assert(ShouldInitializeTalents(true, 80, 0, 0, 0));
    assert(!ShouldInitializeTalents(false, 80, 0, 0, 0));
    assert(!ShouldInitializeTalents(true, 9, 0, 0, 0));
    assert(!ShouldInitializeTalents(true, 80, 1, 0, 0));
    assert(!ShouldInitializeTalents(true, 80, 0, 1, 0));
    assert(!ShouldInitializeTalents(true, 80, 0, 0, 1));

    assert(TankSpecForSeed(true, 80, 1, 32, false, 0, 0, 0) == 2);
    assert(TankSpecForSeed(true, 80, 2, 48, false, 0, 0, 0) == 1);
    assert(TankSpecForSeed(true, 80, 11, 64, false, 0, 0, 0) == 1);
    assert(TankSpecForSeed(true, 80, 1, 36, false, 0, 0, 0) == 2);
    assert(TankSpecForSeed(true, 80, 8, 80, false, 0, 0, 0) == -1);
    assert(TankSpecForSeed(true, 14, 1, 32, false, 0, 0, 0) == -1);
    assert(TankSpecForSeed(false, 80, 1, 32, false, 0, 0, 0) == -1);
    assert(TankSpecForSeed(true, 80, 1, 33, false, 0, 0, 0) == -1);
    assert(TankSpecForSeed(true, 80, 1, 32, true, 0, 0, 0) == -1);
    for (auto classId : {1, 2, 11})
        for (auto slot : {0, 1, 2})
        {
            std::uint32_t points[3] = {0, 0, 0};
            points[slot] = 1;
            assert(TankSpecForSeed(true, 80, classId, 32, false,
                points[0], points[1], points[2]) == -1);
            points[slot] = 71;
            assert(TankSpecForSeed(true, 80, classId, 32, false,
                points[0], points[1], points[2]) == -1);
        }
}
