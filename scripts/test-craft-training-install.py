"""Exercise the real staged installer on copies of the pinned native files."""
from pathlib import Path
import hashlib
import os
import shutil
import subprocess
import sys
import tempfile

if len(sys.argv) != 2:
    raise SystemExit('Usage: test-craft-training-install.py PATH_TO_FINAL_MOD_ALE_SOURCE')
root = Path(__file__).resolve().parents[1]
source = Path(sys.argv[1]).resolve()
files = ['src/LuaEngine/methods/PlayerMethods.h', 'src/LuaEngine/LuaFunctions.cpp']
patches = [root / f'runtime/patches/mod-ale-{name}.patch' for name in
           ['craft-recipe', 'craft-training', 'craft-training-quote']]
setup = (root / 'scripts/setup-playerbots-runtime.sh').read_text()
helper = setup[setup.index('apply_once() {'):setup.index('\n}\n', setup.index('apply_once() {')) + 3]
start = setup.index('# The quote upgrade')
end = setup.index('apply_once "$RUNTIME/modules/mod-playerbots"', start)
block = setup[start:end]

def apply(repo, patch, reverse=False):
    subprocess.run(['git', '-C', str(repo), 'apply', *(['--reverse'] if reverse else []), str(patch)], check=True)

def digest(repo):
    return [hashlib.sha256((repo / f).read_bytes()).hexdigest() for f in files]

with tempfile.TemporaryDirectory(prefix='aimmo-training-install-') as directory:
    runtime = Path(directory)
    repo = runtime / 'modules/mod-ale'
    for f in files:
        target = repo / f
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source / f, target)
    # Input is the compiled final native source; nothing in it is modified.
    expected = digest(repo)
    for patch in reversed(patches):
        apply(repo, patch, reverse=True)
    baseline = {f: (repo / f).read_bytes() for f in files}
    for stage in range(4):
        for f in files:
            (repo / f).write_bytes(baseline[f])
        for patch in patches[:stage]:
            apply(repo, patch)
        for _ in range(2):
            subprocess.run(['bash', '-euc', helper + '\n' + block], check=True,
                           env={**os.environ, 'BASH_ENV': '/dev/null', 'RUNTIME': str(runtime), 'PROJECT_ROOT': str(root)})
            assert digest(repo) == expected, f'installer mismatch from stage {stage}'
print('PASS: fresh, recipe-only, training-only and final installations converge; repeat installation is unchanged')
