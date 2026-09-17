#include "../runtime/native/AiMmoLfgRoleReadiness.h"

#include <cassert>

int main()
{
    using AiMmoLfgRoleReadiness::ShouldInitializeTalents;

    assert(ShouldInitializeTalents(true, 80, 0, 0, 0));
    assert(!ShouldInitializeTalents(false, 80, 0, 0, 0));
    assert(!ShouldInitializeTalents(true, 9, 0, 0, 0));
    assert(!ShouldInitializeTalents(true, 80, 1, 0, 0));
    assert(!ShouldInitializeTalents(true, 80, 0, 1, 0));
    assert(!ShouldInitializeTalents(true, 80, 0, 0, 1));
}
