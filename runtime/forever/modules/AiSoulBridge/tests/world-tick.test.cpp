// Standalone test for AiSoulWorldTick.h (AzerothCore UpdateTime read API on Forever).
// Build: c++ -std=c++20 -Wall -Wextra -Werror -I runtime/forever/modules/AiSoulBridge
//        runtime/forever/modules/AiSoulBridge/tests/world-tick.test.cpp -o /tmp/world-tick-test
#include "AiSoulWorldTick.h"
#include <cassert>
using AiSoul::WorldTick;
int main()
{
    WorldTick t;
    assert(t.GetLastUpdateTime() == 0 && t.GetPercentile(95) == 0 && t.GetDatasetSize() == 0);
    for (std::uint32_t d = 1; d <= 101; ++d) t.UpdateWithDiff(d);
    assert(t.GetLastUpdateTime() == 101 && t.GetDatasetSize() == 101);
    assert(t.GetPercentile(95) == 96 && t.GetPercentile(50) == 51 && t.GetPercentile(100) == 101);
    assert(t.GetMaxUpdateTimeOfCurrentTable() == 101 && t.GetAverageUpdateTime() == 51);
    WorldTick odd; odd.UpdateWithDiff(10); odd.UpdateWithDiff(20);
    assert(odd.GetPercentile(95) == 19);  // 10 * 0.05 + 20 * 0.95, interpolated like AzerothCore
    WorldTick wrap;
    for (std::size_t i = 0; i < WorldTick::kTableSize; ++i) wrap.UpdateWithDiff(i == 3 ? 900 : 50);
    assert(wrap.GetDatasetSize() == WorldTick::kTableSize && wrap.GetMaxUpdateTimeOfCurrentTable() == 900);
    for (std::size_t i = 0; i < WorldTick::kTableSize; ++i) wrap.UpdateWithDiff(60);
    assert(wrap.GetMaxUpdateTimeOfCurrentTable() == 60 && wrap.GetPercentile(95) == 60 && wrap.GetMaxUpdateTime() == 900);
    wrap.UpdateWithDiff(250);
    assert(wrap.GetLastUpdateTime() == 250 && wrap.GetMaxUpdateTimeOfCurrentTable() == 250);
}
