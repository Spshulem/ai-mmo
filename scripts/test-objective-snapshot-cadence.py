"""Compile the bounded native snapshot cadence and pin its runtime integration."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
header = root / "runtime/native/AiMmoObjectiveSnapshot.h"
patch = (root / "runtime/patches/mod-playerbots-objective-snapshot-cadence.patch").read_text()
activity_patch = (root / "runtime/patches/mod-playerbots-remove-objective-priority-activity.patch").read_text()
targeted_activity_patch = (root / "runtime/patches/mod-playerbots-objective-priority-activity.patch").read_text()
setup = (root / "scripts/setup-playerbots-runtime.sh").read_text()

assert 'std::getenv("AI_MMO_OBJECTIVE_PRIORITY_GUIDS")' in patch
assert "objectiveSnapshotStartedMs" in patch
assert '-    if (activityType == ALL_ACTIVITY && AiMmoObjectiveSnapshot::Priority(' in activity_patch
assert "activityType == ALL_ACTIVITY" in targeted_activity_patch
assert "activityType != OUT_OF_PARTY_ACTIVITY" not in targeted_activity_patch
assert "AiMmoObjectiveSnapshot::Priority(" in targeted_activity_patch
assert "GetMaxUpdateTimeOfCurrentTable" not in activity_patch
assert setup.index("mod-playerbots-objective-snapshot.patch") < setup.index("mod-playerbots-objective-snapshot-cadence.patch")
assert setup.index("mod-playerbots-objective-snapshot-cadence.patch") < setup.index("mod-playerbots-remove-objective-priority-activity.patch")
assert setup.index("mod-playerbots-remove-objective-priority-activity.patch") < setup.index("mod-playerbots-objective-priority-activity.patch")
assert "if grep -Fq 'Keep the two explicitly selected living-world participants hydrated'" in setup
subprocess.run(["git", "apply", "--numstat", str(root / "runtime/patches/mod-playerbots-objective-snapshot-cadence.patch")],
               check=True, capture_output=True, text=True)
subprocess.run(["git", "apply", "--numstat", str(root / "runtime/patches/mod-playerbots-remove-objective-priority-activity.patch")],
               check=True, capture_output=True, text=True)
subprocess.run(["git", "apply", "--numstat", str(root / "runtime/patches/mod-playerbots-objective-priority-activity.patch")],
               check=True, capture_output=True, text=True)

source = r'''
#include "AiMmoObjectiveSnapshot.h"
using namespace AiMmoObjectiveSnapshot;
static_assert(Priority("100029,100042", 100029));
static_assert(Priority("100029,100042", 100042));
static_assert(!Priority("100029,100042", 100030));
static_assert(!Priority("100029", 100029));
static_assert(!Priority("100029,100029", 100029));
static_assert(!Priority("100029,invalid", 100029));
static_assert(Interval("100029,100042", 100029) == 1000);
static_assert(Interval("100029,100042", 100030) == 30000);
static_assert(Due(false, 0, 500, 500, "100029,100042", 100029));
static_assert(!Due(true, 1000, 1999, 0, "100029,100042", 100029));
static_assert(Due(true, 1000, 2000, 0, "100029,100042", 100029));
static_assert(!Due(false, 0, 1000, 1000, "100029,100042", 100030));
static_assert(Due(false, 0, 11030, 1000, "100029,100042", 100030));
static_assert(!Due(true, 1000, 30999, 0, "100029,100042", 100030));
static_assert(Due(true, 1000, 31000, 0, "100029,100042", 100030));
static_assert(Due(true, 0xfffffff0u, 0x000003e0u, 0, "100029,100042", 100029));
'''

with tempfile.TemporaryDirectory(prefix="aimmo-objective-cadence-") as directory:
    fixture = Path(directory) / "test.cpp"
    fixture.write_text(source)
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror", "-I", str(header.parent),
                    "-fsyntax-only", str(fixture)], check=True)

print("PASS objective snapshots: priority=1s, background=30s, staggered first capture, rollover safe")
