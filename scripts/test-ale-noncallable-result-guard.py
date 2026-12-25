from pathlib import Path
import subprocess

root = Path(__file__).resolve().parents[1]
patch = root / "runtime/patches/mod-ale-noncallable-result-guard.patch"
setup = (root / "scripts/setup-playerbots-runtime.sh").read_text()
source = patch.read_text()

assert "Preserve the result-count contract" in source
assert "for (int i = 0; i < res; ++i) lua_pushnil(L);" in source
assert source.index("lua_settop(L, base - 1);") < source.index("lua_pushnil(L)") < source.index("return false;")
assert "mod-ale-noncallable-result-guard.patch" in setup
assert setup.index("mod-ale-missing-call-stack-guard.patch") < setup.index("mod-ale-noncallable-result-guard.patch")
subprocess.run(["git", "apply", "--numstat", str(patch)], cwd=root, check=True, capture_output=True, text=True)

print("ALE non-callable result guard contract passed")
