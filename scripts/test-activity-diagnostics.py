"""Compile and exercise the exact diagnostic patch body without a running realm."""
from pathlib import Path
import subprocess
import tempfile

patch = Path(__file__).resolve().parents[1] / "runtime/patches/mod-playerbots-activity-diagnostics.patch"
body = "\n".join(line[1:] for line in patch.read_text().splitlines()
                 if line.startswith("+") and not line.startswith("+++"))
source = r'''
#include <sstream>
#include <string>
#include <cassert>
enum { TRAVEL_ACTIVITY, DETAILED_MOVE_ACTIVITY, PARTY_ACTIVITY, MAX_ACTIVITY_TYPE };
struct Probe {
    bool allowActive[MAX_ACTIVITY_TYPE] = {true,false,true};
    long allowActiveCheckTimer[MAX_ACTIVITY_TYPE] = {1,1,0};
    std::string run(std::string command) {
        if (command == "state") return "state";
''' + body + r'''
        return "unsupported";
    }
};
int main() {
    Probe p;
    assert(p.run("activity") == "gate_0=allowed gate_1=blocked gate_2=unknown travel_index=0 detailed_move_index=1 party_index=2");
    assert(p.run("state") == "state");
    assert(p.run("other") == "unsupported");
    assert(p.allowActive[0] && !p.allowActive[1] && p.allowActive[2]);
    assert(p.allowActiveCheckTimer[0]==1 && p.allowActiveCheckTimer[1]==1 && p.allowActiveCheckTimer[2]==0);
}
'''
with tempfile.TemporaryDirectory(prefix="aimmo-activity-test-") as directory:
    root = Path(directory)
    (root / "test.cpp").write_text(source)
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror", str(root / "test.cpp"), "-o", str(root / "test")], check=True)
    subprocess.run([str(root / "test")], check=True)
print("Activity diagnostic cached-gate regression: PASS")
