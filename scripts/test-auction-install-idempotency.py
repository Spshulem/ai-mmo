"""Exercise the actual installer after later native patches move its context."""
from pathlib import Path
import os
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
setup = (root / "scripts/setup-playerbots-runtime.sh").read_text()
start = setup.index("apply_once_complete() {")
helper = setup[start:setup.index("\n}\n", start) + 3]
lines = setup.splitlines()
index = next(i for i, line in enumerate(lines)
             if line.startswith("apply_once_complete ") and "mod-ale-owned-auction.patch" in line)
call = [lines[index]]
while call[-1].endswith("\\"):
    index += 1
    call.append(lines[index])

with tempfile.TemporaryDirectory(prefix="aimmo-auction-install-") as directory:
    runtime = Path(directory)
    repo = runtime / "modules/mod-ale"
    methods = repo / "src/LuaEngine/methods/PlayerMethods.h"
    bindings = repo / "src/LuaEngine/LuaFunctions.cpp"
    methods.parent.mkdir(parents=True)
    methods.write_text('#include "Chat.h"\n#include "GameTime.h"\n'
                       '    int GroupInvite(lua_State* L, Player* player)\n    {\n')
    bindings.write_text('    { "GroupInvite", &LuaPlayer::GroupInvite },\n'
                        '    { "GroupCreate", &LuaPlayer::GroupCreate },\n')
    env = {**os.environ, "BASH_ENV": "/dev/null", "PROJECT_ROOT": str(root), "RUNTIME": str(runtime)}

    def snapshot():
        return methods.read_bytes(), bindings.read_bytes()

    def run(ok=True):
        result = subprocess.run(["bash", "--noprofile", "--norc", "-euc", helper + "\n" + "\n".join(call)],
                                env=env, capture_output=True, text=True)
        assert (result.returncode == 0) == ok, result.stderr

    run()
    installed = snapshot()
    run()
    assert snapshot() == installed
    methods.write_text(methods.read_text().replace('#include "GameTime.h"',
                       '#include "AiMmoDungeonAuthority.h"\n#include "GameTime.h"'))
    bindings.write_text(bindings.read_text().replace('    { "GroupInvite",',
                        '    { "ReadSoulDungeonLoot", &LuaPlayer::ReadSoulDungeonLoot },\n    { "GroupInvite",'))
    shifted = snapshot()
    # This is the production failure: reverse-applicability no longer proves
    # installation after unrelated patches change the original anchors.
    reverse = subprocess.run(["git", "apply", "--reverse", "--check",
                              str(root / "runtime/patches/mod-ale-owned-auction.patch")],
                             cwd=repo, capture_output=True)
    assert reverse.returncode != 0
    run()
    assert snapshot() == shifted
    for marker in ('#include "AuctionHouseMgr.h"', '#include "Config.h"',
                   'int SubmitOwnedAuction(', '{ "SubmitOwnedAuction",'):
        for duplicate in (False, True):
            methods.write_bytes(shifted[0])
            bindings.write_bytes(shifted[1])
            target = bindings if marker.startswith('{') else methods
            content = target.read_text()
            line = next(line for line in content.splitlines(keepends=True) if marker in line)
            target.write_text(content.replace(line, line * 2 if duplicate else "", 1))
            broken = snapshot()
            run(ok=False)
            assert snapshot() == broken
print("PASS auction installer: fresh, repeated, shifted context, four partial and four duplicate layouts")
