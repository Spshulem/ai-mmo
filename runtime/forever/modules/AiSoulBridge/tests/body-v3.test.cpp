#include "AiSoulBodyV3Core.h"

#include <cassert>
#include <cmath>
#include <iostream>

using namespace AiSoul::BodyV3Core;

int main()
{
    PostureSpec p;
    p.activity_weights = { 2.0f, 1.0f, 5.0f, 1.0f, 1.0f };
    p.econ_profile = 99;
    p.target_session_minutes = 5;
    p.has_xp_lock = true;
    p.xp_lock = true;
    auto clean = SanitizePosture(p);
    float sum = 0.0f;
    for (float v : clean.activity_weights) sum += v;
    assert(std::fabs(sum - 1.0f) < 1e-5f);
    assert(std::fabs(clean.activity_weights[2] - 0.5f) < 1e-5f);
    assert(clean.econ_profile == 1);
    assert(clean.target_session_minutes == 15);
    assert(clean.has_xp_lock && clean.xp_lock);

    assert(DynamicSellAdjustPct(0, 0, 0, 0) == 4);
    assert(DynamicSellAdjustPct(0, 3, 0, 0) == 22);
    assert(DynamicSellAdjustPct(0, 6, 8, 20) == 50);
    assert(DynamicSellAdjustPct(3, 0, -6, 0) == -30);
    assert(DynamicSellAdjustPct(10, 0, -6, -30) == -50);

    assert(!ValidBgType(2, 9));
    assert(ValidBgType(2, 10));
    assert(!ValidBgType(3, 19));
    assert(ValidBgType(3, 20));
    assert(!ValidBgType(1, 50));
    assert(ValidBgType(1, 51));
    assert(!ValidBgType(99, 60));

    std::cout << "body-v3: all tests passed\n";
    return 0;
}
