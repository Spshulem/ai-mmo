"""Verify production patch installation on an isolated copy of native source."""
from pathlib import Path
import hashlib
import shutil
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
if len(sys.argv) != 2:
    raise SystemExit('Usage: test-craft-production-install.py PATH_TO_TRAINING_MOD_ALE_SOURCE')
source = Path(sys.argv[1]).resolve()
production = root / 'runtime/patches/mod-ale-craft-production.patch'
training = root / 'runtime/patches/mod-ale-craft-training-quote.patch'
with tempfile.TemporaryDirectory(prefix='aimmo-production-install-') as directory:
    repo = Path(directory)
    for file in ['src/LuaEngine/LuaFunctions.cpp', 'src/LuaEngine/methods/PlayerMethods.h']:
        target = repo / file
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source / file, target)
    def apply(*args):
        subprocess.run(['git', '-C', str(repo), 'apply', *args], check=True)
    apply('--check', str(production))
    apply(str(production))
    path = repo / 'src/LuaEngine/LuaFunctions.cpp'
    expected = hashlib.sha256(path.read_bytes()).hexdigest()
    for _ in range(2):
        apply('--reverse', '--check', str(production))
        # The real installer probes training before production on every run.
        apply('--reverse', '--check', str(training))
        assert hashlib.sha256(path.read_bytes()).hexdigest() == expected
    apply('--reverse', str(production))
    apply(str(production))
    assert hashlib.sha256(path.read_bytes()).hexdigest() == expected
print('PASS: production patch applicability, repeat probes, training compatibility and round trip; source untouched')
