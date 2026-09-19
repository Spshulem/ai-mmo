#include "../runtime/native/AiMmoLfgRoleReadiness.h"

#include <cassert>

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

    assert(TankSpecForSeed(true, 80, 1, 32, false) == 2);
    assert(TankSpecForSeed(true, 80, 2, 48, false) == 1);
    assert(TankSpecForSeed(true, 80, 11, 64, false) == 1);
    assert(TankSpecForSeed(true, 80, 1, 36, false) == 2);
    assert(TankSpecForSeed(true, 80, 8, 80, false) == -1);
    assert(TankSpecForSeed(true, 14, 1, 32, false) == -1);
    assert(TankSpecForSeed(false, 80, 1, 32, false) == -1);
    assert(TankSpecForSeed(true, 80, 1, 33, false) == -1);
    assert(TankSpecForSeed(true, 80, 1, 32, true) == -1);
}
