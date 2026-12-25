// Standalone tests for the engine-free Warsong PvP core (AiSoulWarsongCore.h).
// Ports the native assertions of the 3.3.5 realm's scripts/test-soul-pvp.cpp (cohort parsing,
// enrollment, pilot eligibility), test-soul-pvp-witness.py (progress phase, scoreboard scope)
// and the QueueSoulWarsong one-shot marker.
//
// Build (forever-dev container, or any C++20 compiler):
//   g++ -std=c++20 -Wall -Wextra -Werror -I runtime/forever/modules/AiSoulBridge
//       runtime/forever/modules/AiSoulBridge/tests/warsong.test.cpp -o /tmp/warsong-test && /tmp/warsong-test

#include "AiSoulWarsongCore.h"

#include <cassert>
#include <iostream>

using namespace AiSoul::Warsong;

namespace
{

bool Sel(char const* a, char const* h, std::uint32_t guid, unsigned team)
{
    return Selected(a, h, guid, team);
}

// Classic 1.60 PVPDifficulty for map 489 (Warsong Gulch), bracket 0; the engine reads it from DB2.
Bracket Classic()
{
    Bracket b;
    b.map_id = 489;
    b.bracket_id = 0;
    b.min_level = 10;
    b.max_level = 19;
    b.min_players_per_team = 1;
    b.max_players_per_team = 10;
    return b;
}

bool Pilot(char const* a, char const* h, bool fixed, std::uint32_t guid, unsigned team, unsigned level, Bracket b = Classic())
{
    return PilotEligible(Parse(a), Parse(h), fixed, guid, team, level, b);
}

void Enrollment()
{
    assert(Sel("1,2", "3,4", 1, 0));
    assert(Sel("1,2", "3,4", 4, 1));
    assert(!Sel("1,2", "3,4", 1, 1));
    assert(!Sel("1,2", "3,4", 4, 0));
    assert(!Sel("1", "2", 1, 2));
    assert(!Sel("", "", 1, 0));
    assert(!Sel("1", "1", 1, 0));
    assert(!Sel("1,01", "2", 1, 0));
    assert(!Sel("1,", "2", 1, 0));
    assert(!Sel("1, 2", "3", 1, 0));
    assert(!Sel("1,0", "3", 1, 0));
    assert(!Sel("1,4294967296", "3", 1, 0));
    assert(Sel("1,2,3,4,5,6,7,8,9,10", "11", 10, 0));
    assert(!Sel("1,2,3,4,5,6,7,8,9,10,12", "11", 10, 0));
    assert(!Sel("1", "bad", 1, 0));
    assert(!Sel("1", "-2", 1, 0));
    assert(!Sel(nullptr, nullptr, 1, 0));
}

void Eligibility()
{
    for (unsigned level : { 10u, 11u, 19u })
    {
        assert(Pilot("1", "2", true, 1, 0, level));
        assert(Pilot("1", "2", true, 2, 1, level));
        assert(!Pilot("1", "2", false, 1, 0, level));
        assert(!Pilot("1", "2", true, 1, 1, level));
        assert(!Pilot("1", "2", true, 3, 0, level));
    }
    for (unsigned level : { 0u, 9u, 20u, 49u, 50u, 59u, 60u, 80u })
        assert(!Pilot("1", "2", true, 1, 0, level));
    assert(!Pilot("1,2,3,4,5,6,7,8,9,10,12", "11", true, 1, 0, 10));
    assert(!Pilot("1", "1", true, 1, 0, 10));
    // The bracket is data: without Forever's PVPDifficulty row nothing is eligible; another bracket moves the window.
    assert(!Pilot("1", "2", true, 1, 0, 15, Bracket{}));
    Bracket other = Classic();
    other.min_level = 20;
    other.max_level = 29;
    assert(!Pilot("1", "2", true, 1, 0, 15, other));
    assert(Pilot("1", "2", true, 1, 0, 25, other));
}

void Gate()
{
    Cohort const a = Parse("1,2"), h = Parse("3");
    // PlayerbotV2 leaves listed bodies alone: fail closed until the team is seen, then exactly the 3.3.5 refusal.
    assert(QueueGated(a, h, 1, false, 0));
    assert(QueueGated(a, h, 3, false, 0));
    assert(QueueGated(a, h, 1, true, 0));
    assert(!QueueGated(a, h, 1, true, 1));   // listed for the other faction: 3.3.5 BGJoinAction allowed it
    assert(QueueGated(a, h, 3, true, 1));
    assert(!QueueGated(a, h, 4, false, 0));
    assert(!QueueGated(Parse("1"), Parse("1"), 1, false, 0));   // overlapping lists: nobody is enrolled
    assert(!QueueGated(Parse("1,"), h, 1, false, 0));
    assert(!Listed(Cohort{}, Cohort{}, 1));
}

void Snapshots()
{
    std::string const s = Snapshot(7, 101, 0, 15, 0, 0, 0, 1, 44);
    assert(s == "7:101:0:15:0:0:0:1:44");
    assert(SnapshotOwnedBy(s, 7, 101));
    assert(!SnapshotOwnedBy(s, 8, 101));      // a relogged body (new BotAI) cannot read the old attempt's match
    assert(!SnapshotOwnedBy(s, 7, 10));
    assert(!SnapshotOwnedBy("71:101:0", 7, 101));
    assert(!SnapshotOwnedBy("", 7, 101));
}

void Marker()
{
    std::string const id = "0000006e-0001-4000-8000-000000000065";
    assert(ValidId(id));
    assert(MarkerPath("/opt/trinitycore/logs", id) == "/opt/trinitycore/logs/ai-mmo-soul-pvp-" + id + ".once");
    assert(MarkerPath("/opt/trinitycore/logs/", id) == "/opt/trinitycore/logs/ai-mmo-soul-pvp-" + id + ".once");
    assert(MarkerPath("", id).empty());
    assert(MarkerPath("/logs", "../escape").empty());
    assert(MarkerPath("/logs", "0000006E-0001-4000-8000-000000000065").empty());
    assert(!ValidId("0000006e00001-4000-8000-000000000065"));
}

void Progress()
{
    assert(std::string(ProgressPhase(Status::WaitJoin)) == "entered");
    assert(std::string(ProgressPhase(Status::InProgress)) == "entered");
    assert(std::string(ProgressPhase(Status::WaitLeave)) == "completed");
    assert(ScoreReadable(true, Status::WaitJoin) && ScoreReadable(true, Status::InProgress) && ScoreReadable(true, Status::WaitLeave));
    assert(!ScoreReadable(true, Status::WaitQueue) && !ScoreReadable(true, Status::None));
    assert(!ScoreReadable(false, Status::InProgress));   // the scoreboard is read for the fixed cohort only
}

} // namespace

int main()
{
    Enrollment();
    Eligibility();
    Gate();
    Snapshots();
    Marker();
    Progress();
    std::cout << "Warsong enrollment, pilot bracket, queue gate, snapshot, marker and progress PASS\n";
    return 0;
}
