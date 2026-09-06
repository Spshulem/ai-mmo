"""Compile the actual marker helper and test atomic, restart-persistent admission."""
import pathlib
import subprocess
import tempfile

root = pathlib.Path(__file__).resolve().parents[1]
patch = (root / "runtime/patches/mod-playerbots-pvp-trial.patch").read_text()
added = "\n".join(line[1:] for line in patch.splitlines() if line.startswith("+") and not line.startswith("+++"))
start = added.index("static bool ClaimPvpTrialAdmission")
helper = added[start:added.index("\n}", start) + 2]
lease_start = added.index('class PvpTrialRecruitment')
lease = added[lease_start:added.index('\n};', lease_start) + 3]
assert 'trialCanRecruit = PvpTrialCanRecruit(' in added
assert 'if (!trialCanRecruit)' in added
assert 'queueType != BATTLEGROUND_QUEUE_WS || bracket != 4 || minCount != 1' in added
assert 'return; // Trial mode never automatically arms rated arenas.' in added
with tempfile.TemporaryDirectory(prefix="ai-mmo-pvp-test-") as directory:
    folder = pathlib.Path(directory)
    source = folder / "test.cpp"
    source.write_text('#include <filesystem>\n#include <string>\n' + helper + '''
int main(int argc, char** argv) {
    if (argc != 2) return 2;
    return ClaimPvpTrialAdmission(argv[1]) ? 0 : 1;
}
''')
    binary = folder / "test"
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror", str(source), "-o", str(binary)], check=True)
    marker = folder / "admitted"
    def attempt(path):
        return subprocess.run([str(binary), str(path)], check=False).returncode
    assert attempt("") == 1
    assert attempt(folder / "missing" / "marker") == 1
    assert attempt(marker) == 0
    assert attempt(marker) == 1, "fresh process must not rearm an existing marker"
    ordinary_file = folder / "file"
    ordinary_file.touch()
    assert attempt(ordinary_file) == 1
    concurrent = folder / "concurrent"
    processes = [subprocess.Popen([str(binary), str(concurrent)]) for _ in range(16)]
    assert sum(p.wait() == 0 for p in processes) == 1, "exactly one atomic claim"
    source.write_text('#include <filesystem>\n#include <string>\n#include <cassert>\n' + helper + '\n' + lease + '''
int main(int argc, char** argv) {
    if (argc != 2) return 2;
    std::string base = argv[1];
    PvpTrialRecruitment window;
    assert(!window.Allows(base, 1, false, false));
    assert(!std::filesystem::exists(base));
    // Recreated queue snapshots do not consume a second marker claim.
    for (int tick = 0; tick < 600; ++tick)
        assert(window.Allows(base, 100 + tick, false));
    assert(!window.Allows(base, 700, false));
    assert(!window.Allows(base, 701, false));
    PvpTrialRecruitment restarted;
    assert(!restarted.Allows(base, 702, false));
    PvpTrialRecruitment match;
    assert(match.Allows(base + "-match", 100, false));
    // Observe match closure even when some bots have disconnected.
    assert(!match.Allows(base + "-match", 101, true, false));
    assert(!match.Allows(base + "-match", 102, false));
    PvpTrialRecruitment renamed;
    assert(renamed.Allows(base + "-rename", 1, false));
    assert(!renamed.Allows(base + "-different", 2, false));
    assert(!renamed.Allows(base + "-rename", 3, false));
    PvpTrialRecruitment clock;
    assert(clock.Allows(base + "-clock", 10, false));
    assert(!clock.Allows(base + "-clock", 9, false));
    PvpTrialRecruitment blocked;
    assert(!blocked.Allows(base + "/missing/child", 1, false));
    assert(!blocked.Allows(base + "-new", 2, false));
}
''')
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror", str(source), "-o", str(binary)], check=True)
    subprocess.run([str(binary), str(folder / 'window')], check=True)
print("PvP admission marker tests: PASS")
