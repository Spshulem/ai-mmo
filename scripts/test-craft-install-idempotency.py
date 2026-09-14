"""Run the real crafting installer against fresh, shifted and broken layouts."""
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
             if line.startswith("apply_once_complete ") and "craft-reagent-purchase.patch" in line)
call = [lines[index]]
while call[-1].endswith("\\"):
    index += 1
    call.append(lines[index])

with tempfile.TemporaryDirectory(prefix="aimmo-craft-install-") as directory:
    runtime = Path(directory)
    repo = runtime / "modules/mod-ale"
    methods = repo / "src/LuaEngine/methods/PlayerMethods.h"
    bindings = repo / "src/LuaEngine/LuaFunctions.cpp"
    methods.parent.mkdir(parents=True)
    methods.write_text("    int GetHonorPoints(lua_State* L, Player* player)\n")
    bindings.write_text('    { "GetHonorPoints", &LuaPlayer::GetHonorPoints },\n')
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
    # A later patch inserts authority methods between the craft bindings and
    # their original context. Reverse-apply now fails; reinstall must not add.
    bindings.write_text(bindings.read_text().replace('    { "GetHonorPoints",',
        '    { "IssueSoulGroupCommand", &LuaPlayer::IssueSoulGroupCommand },\n    { "GetHonorPoints",'))
    methods.write_text("// unrelated later method\n" + methods.read_text())
    shifted = snapshot()
    for _ in range(3):
        run()
        assert snapshot() == shifted
    # All incomplete definitions/registrations and duplicates fail unchanged.
    markers = ("int CraftReagentPurchase(", "int QuoteCraftReagent(", "int BuyCraftReagent(",
               '{ "QuoteCraftReagent",', '{ "BuyCraftReagent",')
    for marker in markers:
        for duplicate in (False, True):
            methods.write_bytes(shifted[0])
            bindings.write_bytes(shifted[1])
            target = methods if marker.startswith("int ") else bindings
            source = target.read_text()
            line = next(line for line in source.splitlines(keepends=True) if marker in line)
            target.write_text(source.replace(line, line * 2 if duplicate else "", 1))
            broken = snapshot()
            run(ok=False)
            assert snapshot() == broken
print("PASS crafting installer: fresh, repeat, shifted context, five partial and five duplicate layouts")
