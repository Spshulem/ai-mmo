// Port of the objective_trial assertions of lua/tests/playerbot_coordination_test.lua
// (movement is not destination completion) against AiSoulCoordinationCore.h.
// Build: c++ -std=c++20 -Wall -Wextra -Werror -I runtime/forever/modules/AiSoulBridge
//        runtime/forever/modules/AiSoulBridge/tests/coordination-completion.test.cpp -o /tmp/coordination-completion-test
#include "AiSoulCoordinationCore.h"
#include <cassert>
using namespace AiSoul::CoordinationCompletion;
int main()
{
    std::string const lm = "go 857.674;1146.16;11.529";
    State before; before.map = 529; before.instance = 2; before.x = 0;
    State roam = before; roam.x = -100;
    assert(!ActionComplete("battleground_tactics", lm, before, roam));  // unrelated movement cannot complete a named node
    State arrived = before; arrived.x = 857.674f; arrived.y = 1146.16f; arrived.z = 11.529f;
    assert(ActionComplete("battleground_tactics", lm, before, arrived));  // same-scope native arrival
    State already = arrived;
    assert(!ActionComplete("battleground_tactics", lm, already, arrived)); // arrival only from outside tolerance
    State elsewhere = arrived; elsewhere.map = 489; State fromElsewhere = before; fromElsewhere.map = 489;
    assert(!ActionComplete("battleground_tactics", lm, fromElsewhere, elsewhere));
    // hold: stopping in place; follow: within 10 yd or 2 yd closer; attack: combat entry or a new target.
    State moving = before; moving.moving = true; State stopped = before;
    assert(ActionComplete("hold_position", "do stay", moving, stopped));
    State drifted = stopped; drifted.x = 3;
    assert(!ActionComplete("hold_position", "do stay", moving, drifted));
    State far = before; far.leader_distance = 30.f; State nearer = before; nearer.leader_distance = 27.f;
    assert(ActionComplete("follow_leader", "do follow", far, nearer));
    nearer.leader_distance = 29.f;
    assert(!ActionComplete("follow_leader", "do follow", far, nearer));
    State combat = before; combat.combat = true;
    assert(ActionComplete("attack_leader_target", "do attack my target", before, combat));
    State moved = before; moved.x = 5;
    assert(!ActionComplete("attack_leader_target", "do attack my target", before, moved));
    State target = before; target.target = 77;
    assert(ActionComplete("pull_leader_target", "do pull my target", before, target));
    assert(ActionComplete("retreat", "do flee", before, moved) && !ActionComplete("retreat", "do flee", before, before));
}
