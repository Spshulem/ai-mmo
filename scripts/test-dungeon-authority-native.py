"""Per-Player authority installation, with no exposed execution entrypoint."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
setup = (root / 'scripts/setup-playerbots-runtime.sh').read_text()
assert setup.index('azerothcore-continuous-duel-receipts.patch') < setup.index('azerothcore-dungeon-authority.patch')
assert '"$PROJECT_ROOT/runtime/native/AiMmoDungeonAuthority.h" "$RUNTIME/src/server/game/Entities/Player/AiMmoDungeonAuthority.h"' in setup
header = (root / 'runtime/native/AiMmoDungeonAuthority.h').read_text()
for forbidden in ('QueuePacket(', 'JoinLfg(', 'ObjectAccessor', 'FindPlayer(', 'InitTalents', 'ResetStrategies('):
    assert forbidden not in header, forbidden
with tempfile.TemporaryDirectory(prefix='aimmo-dungeon-authority-install-') as directory:
    work = Path(directory)
    target = work / 'src/server/game/Entities/Player/Player.h'
    target.parent.mkdir(parents=True)
    target.write_text('#include "AiMmoContinuousDuel.h"\nclass Player {\n'
                      '    AiMmoContinuousDuel::Ledger soulDuel;\n};\n')
    patch = root / 'runtime/patches/azerothcore-dungeon-authority.patch'
    subprocess.run(['git', 'apply', '--unidiff-zero', '--check', str(patch)], cwd=work, check=True)
    subprocess.run(['git', 'apply', '--unidiff-zero', str(patch)], cwd=work, check=True)
    assert target.read_text().count('AiMmoDungeonAuthority::Ledger soulDungeon;') == 1
    assert target.read_text().count('#include "AiMmoDungeonAuthority.h"') == 1
    subprocess.run(['git', 'apply', '--unidiff-zero', '--reverse', '--check', str(patch)], cwd=work, check=True)
print('Per-Player dungeon authority installation; no queue/proposal/peer mutation PASS')
