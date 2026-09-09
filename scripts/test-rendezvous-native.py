"""Compile the real parser and travel-leg lifecycle; not native movement proof."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='aimmo-rendezvous-test-') as directory:
    binary = str(Path(directory) / 'rendezvous')
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror',
                    '-I', str(root / 'runtime/native'),
                    str(root / 'runtime/native/rendezvous.test.cpp'), '-o', binary], check=True)
    subprocess.run([binary], check=True)
print('PASS rendezvous parser and lifecycle: exact identities, no replay, progress, arrival, expiry and interruption; movement unverified')
