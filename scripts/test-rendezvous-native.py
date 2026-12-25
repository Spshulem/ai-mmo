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
print('PASS rendezvous parser, permits and lifecycle: exact identities, fixed expiry, durable-claim fencing, no replay, progress, arrival and interruption; movement unverified')
