// Standalone tests for the engine-free gathering family (AiSoulGatheringCore.h): the per-login lease ledger, the
// native custody rule, the herb / mining lock requirement on Classic lock data, the body's own gathering spell, the
// load gate and the node fence. Ports the native assertions behind lua/tests/continuous_gathering_test.lua and
// gathering_observation_test.lua (AiMmoGathering::Ledger, AiMmoGatheringObservation::ResourceRequirement).
//
// Build (forever-dev container):
//   g++ -std=c++20 -Wall -Wextra -Werror -I /src/src/modules/AiSoulBridge gathering.test.cpp -o /tmp/gathering-test
//   && /tmp/gathering-test

#include "AiSoulGatheringCore.h"

#include <array>
#include <cassert>
#include <iostream>

using namespace AiSoul::Gathering;

namespace
{

constexpr unsigned kSkillKey = 2, kItemKey = 1, kSpellKey = 3;   // LOCK_KEY_SKILL / LOCK_KEY_ITEM / LOCK_KEY_SPELL
constexpr unsigned kLockHerb = 2, kLockMine = 3, kLockFish = 9;  // LOCKTYPE_HERBALISM / MINING / FISHING

struct Lock
{
    std::array<int, 8> Index{};
    std::array<unsigned short, 8> Skill{};
    std::array<unsigned char, 8> Type{};
};

unsigned SkillFor(unsigned lockType)
{
    return lockType == kLockHerb ? kHerbalism : lockType == kLockMine ? kMining : lockType == kLockFish ? 356 : 0;
}

Request Req(std::string id, std::uint64_t expires = 101000)
{
    Request r;
    r.id = std::move(id);
    r.node = 9; r.generation = 7; r.expires = expires; r.spawn = 15;
    r.entry = 1731; r.map = 0; r.phase = 1; r.skill = kMining; r.spell = 2575;
    return r;
}

void LedgerAdmission()
{
    Ledger l;
    assert(!l.Admit(Req("a"), 1000, false));                       // the native readiness gate
    assert(!l.Admit(Req("a", 1000), 1000, true));                        // already expired
    assert(!l.Admit(Req("a", 1000 + kMaxLeaseMs + 1), 1000, true));      // longer than 120 s
    Request bad = Req("a"); bad.skill = 393;                       // skinning is not a gathering node
    assert(!l.Admit(bad, 1000, true));
    bad = Req("a"); bad.spell = 0;                                 // no gathering spell
    assert(!l.Admit(bad, 1000, true));
    bad = Req("a"); bad.phase = 0;
    assert(!l.Admit(bad, 1000, true));
    bad = Req(""); assert(!l.Admit(bad, 1000, true));
    assert(l.Admit(Req("a"), 1000, true) && l.phase == "walking" && l.Active());
    // One active lease; an id is consumed once per login, even after it ends.
    assert(!l.Admit(Req("b"), 1000, true));
    l.Fail("native_path_unavailable");
    assert(l.phase == "failed" && l.reason == "native_path_unavailable" && !l.Active());
    l.Fail("other");
    assert(l.reason == "native_path_unavailable");                // a terminal receipt never changes
    assert(!l.Admit(Req("a"), 2000, true));
    assert(l.Admit(Req("b"), 2000, true));
    // A herb lease with a derived spell id (Classic data, not the 3.3.5 constant).
    Ledger h;
    Request herb = Req("h"); herb.skill = kHerbalism; herb.spell = 2368;
    assert(h.Admit(herb, 1000, true));
    // The ledger remembers at most 128 lease ids per login.
    Ledger many;
    for (int i = 0; i < 128; ++i)
    {
        assert(many.Admit(Req("id" + std::to_string(i)), 1000, true));
        many.Fail("x");
    }
    assert(!many.Admit(Req("id-128"), 1000, true));
}

void CustodyAndCompletion()
{
    Ledger l;
    assert(l.Admit(Req("a"), 1000, true));
    // A cast or an open loot window is not acquisition evidence: only the looting phase records custody.
    assert(!l.Acquired(1500, 7, 0, 1, 9, 2770, 2, 80));
    assert(!l.Finish());
    l.phase = "casting";
    assert(!l.Acquired(1500, 7, 0, 1, 9, 2770, 2, 80));
    l.phase = "looting";
    assert(!l.Finish());                                           // completion without acquired items is not success
    assert(!l.Acquired(1500, 7, 0, 1, 10, 2770, 2, 80));           // another loot source
    assert(!l.Acquired(1500, 8, 0, 1, 9, 2770, 2, 80));            // another login
    assert(!l.Acquired(1500, 7, 1, 1, 9, 2770, 2, 80));            // another map
    assert(!l.Acquired(1500, 7, 0, 2, 9, 2770, 2, 80));            // another phase
    assert(!l.Acquired(101000, 7, 0, 1, 9, 2770, 2, 80));          // at expiry
    assert(!l.Acquired(999, 7, 0, 1, 9, 2770, 2, 80));             // before admission
    assert(!l.Acquired(1500, 7, 0, 1, 9, 0, 2, 80) && !l.Acquired(1500, 7, 0, 1, 9, 2770, 0, 80) &&
           !l.Acquired(1500, 7, 0, 1, 9, 2770, 2, 0));
    assert(l.Acquired(1500, 7, 0, 1, 9, 2770, 2, 80));
    assert(l.acquired.size() == 1 && l.acquired[0].at == 1500 && l.acquired[0].itemGuid == 80);
    for (int i = 0; i < 15; ++i)
        assert(l.Acquired(1500, 7, 0, 1, 9, 2770, 1, 81 + i));
    assert(!l.Acquired(1500, 7, 0, 1, 9, 2770, 1, 99));            // at most sixteen
    assert(l.Finish() && l.phase == "completed" && l.reason == "native_resource_inventory_acquisition");
    assert(!l.Acquired(1600, 7, 0, 1, 9, 2770, 1, 100));           // a terminal receipt is never extended
    // An expired lease is not Current, and a failed one never turns into success.
    Ledger e;
    assert(e.Admit(Req("e"), 1000, true));
    assert(e.Current(1000, 7, 0, 1) && !e.Current(101000, 7, 0, 1) && !e.Current(1000, 6, 0, 1));
    e.phase = "looting";
    assert(e.Acquired(1500, 7, 0, 1, 9, 2770, 1, 80));
    e.Fail("native_inventory_acquisition_not_observed");
    assert(!e.Finish() && e.phase == "failed");
}

void LockRequirement()
{
    // Peacebloom (lock 29): one herbalism skill case.
    Lock herb; herb.Type[0] = kSkillKey; herb.Index[0] = kLockHerb; herb.Skill[0] = 1;
    auto r = ResourceRequirement(&herb, 8, kSkillKey, kItemKey, SkillFor);
    assert(r && r->skill == kHerbalism && r->value == 1 && r->lockTypes == std::vector<std::uint32_t>{ kLockHerb });
    // Classic copper vein (lock 38): the mining case plus an item-key alternative (item 872) a gathering spell never uses.
    Lock copper; copper.Type[0] = kSkillKey; copper.Index[0] = kLockMine; copper.Skill[0] = 1;
    copper.Type[1] = kItemKey; copper.Index[1] = 872;
    r = ResourceRequirement(&copper, 8, kSkillKey, kItemKey, SkillFor);
    assert(r && r->skill == kMining && r->value == 1);
    // Two cases of the same skill: the higher requirement.
    Lock two = herb; two.Type[1] = kSkillKey; two.Index[1] = kLockHerb; two.Skill[1] = 50;
    r = ResourceRequirement(&two, 8, kSkillKey, kItemKey, SkillFor);
    assert(r && r->value == 50 && r->lockTypes.size() == 1);
    // Mixed skills, other skills, spell keys and unknown keys fail closed (3.3.5: no inferred permit).
    Lock mixed = herb; mixed.Type[1] = kSkillKey; mixed.Index[1] = kLockMine;
    assert(!ResourceRequirement(&mixed, 8, kSkillKey, kItemKey, SkillFor));
    Lock fish; fish.Type[0] = kSkillKey; fish.Index[0] = kLockFish;
    assert(!ResourceRequirement(&fish, 8, kSkillKey, kItemKey, SkillFor));
    Lock spell = herb; spell.Type[1] = kSpellKey; spell.Index[1] = 1234;
    assert(!ResourceRequirement(&spell, 8, kSkillKey, kItemKey, SkillFor));
    Lock odd = herb; odd.Type[2] = 7;
    assert(!ResourceRequirement(&odd, 8, kSkillKey, kItemKey, SkillFor));
    Lock onlyItem; onlyItem.Type[0] = kItemKey; onlyItem.Index[0] = 872;
    assert(!ResourceRequirement(&onlyItem, 8, kSkillKey, kItemKey, SkillFor));   // a keyed chest, not a node
    assert(!ResourceRequirement<Lock>(nullptr, 8, kSkillKey, kItemKey, SkillFor));
    Lock empty;
    assert(!ResourceRequirement(&empty, 8, kSkillKey, kItemKey, SkillFor));
}

void GatheringSpell()
{
    Requirement herb{ kHerbalism, 1, { kLockHerb } };
    Requirement mine{ kMining, 1, { kLockMine } };
    // The body's known OPEN_LOCK spells (Forever SpellEffect.db2: 2366/2368/.. open lock type 2, 2575/2576/.. type 3).
    std::vector<std::pair<std::uint32_t, std::vector<std::uint32_t>>> known = {
        { 1312650, { kLockHerb } }, { 2368, { kLockHerb } }, { 2366, { kLockHerb } }, { 1804, { 1 } } };
    assert(GatherSpell(herb, known) == 2366);                        // the 3.3.5 spell whenever the body knows it
    assert(GatherSpell(mine, known) == 0);                           // a herbalist cannot mine
    known.erase(known.begin() + 2);
    assert(GatherSpell(herb, known) == 2368);                        // a body that only knows a higher rank
    known.push_back({ 2575, { kLockMine } });
    assert(GatherSpell(mine, known) == 2575);
    assert(GatherSpell(herb, {}) == 0);
}

void LoadGate()
{
    assert(LoadLimit(nullptr) == 325 && LoadLimit("") == 325 && LoadLimit("199") == 325 && LoadLimit("501") == 325);
    assert(LoadLimit("0200") == 325 && LoadLimit("2x0") == 325 && LoadLimit("-300") == 325);
    assert(LoadLimit("200") == 200 && LoadLimit("500") == 500 && LoadLimit("400") == 400);
    assert(LoadReady(100, 300, 325) && !LoadReady(0, 300, 325) && !LoadReady(100, 0, 325) &&
           !LoadReady(326, 300, 325) && !LoadReady(100, 326, 325));
}

void NodeFence()
{
    Node n;
    n.node_guid = 9; n.spawn_id = 15; n.entry = 1731; n.map_id = 0; n.phase_mask = 1; n.actor_phase_mask = 1;
    n.native_generation = 7; n.skill_id = kMining; n.required_skill = 1; n.skill_value = 75; n.spell_id = 2575;
    n.distance_yards = 30; n.execution_available = true;
    std::string const s = Snapshot(n);
    assert(s == "gather|node=9|spawn=15|entry=1731|map=0|phase=1|actor_phase=1|native=7|skill=186|spell=2575|required=1|available=1");
    Node moved = n; moved.distance_yards = 12; moved.skill_value = 76;   // the walk and a skill-up are the same node
    assert(Snapshot(moved) == s);
    for (int fault = 0; fault < 9; ++fault)
    {
        Node f = n;
        if (fault == 0) f.node_guid++;
        if (fault == 1) f.spawn_id++;
        if (fault == 2) f.entry++;
        if (fault == 3) f.phase_mask++;
        if (fault == 4) f.actor_phase_mask++;
        if (fault == 5) f.native_generation++;
        if (fault == 6) f.spell_id++;
        if (fault == 7) f.required_skill++;
        if (fault == 8) f.execution_available = false;
        assert(Snapshot(f) != s);
    }
    assert(UnavailableSnapshot(15) != s);
}

} // namespace

int main()
{
    LedgerAdmission();
    CustodyAndCompletion();
    LockRequirement();
    GatheringSpell();
    LoadGate();
    NodeFence();
    std::cout << "gathering: ledger, custody, Classic locks, gathering spell, load gate, node fence PASS\n";
    return 0;
}
