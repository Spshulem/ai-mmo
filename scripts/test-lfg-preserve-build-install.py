"""Verify the upgrade on an existing patched LFG call and fresh-install order."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = root / 'runtime/patches/mod-playerbots-lfg-tank-preserve-build.patch'
setup = (root / 'scripts/setup-playerbots-runtime.sh').read_text()
assert setup.index('mod-playerbots-lfg-tank-cohort.patch') < setup.index(patch.name)
assert '"Never reseed a build with existing talent points."' in setup
seed = (root / 'runtime/patches/mod-playerbots-lfg-tank-seed.patch').read_text()
source = '\n'.join(line[1:] for line in seed.splitlines()
                   if line.startswith('+') and not line.startswith('+++')) + '\n'
with tempfile.TemporaryDirectory(prefix='aimmo-lfg-build-preservation-') as directory:
    work = Path(directory)
    target = work / 'src/Ai/Base/Actions/LfgActions.cpp'
    target.parent.mkdir(parents=True)
    target.write_text(source)
    subprocess.run(['git', 'apply', '--check', str(patch)], cwd=work, check=True)
    subprocess.run(['git', 'apply', str(patch)], cwd=work, check=True)
    installed = target.read_text()
    assert 'talentTabs[0], talentTabs[1], talentTabs[2]);' in installed
    assert installed.count('Never reseed a build with existing talent points.') == 1
    # A retry recognizes the exact installed upgrade, never adds a second call.
    subprocess.run(['git', 'apply', '--reverse', '--check', str(patch)], cwd=work, check=True)
    assert installed.count('TankSpecForSeed(') == 1
print('LFG earned/chosen build preservation upgrade binding and install order PASS')
