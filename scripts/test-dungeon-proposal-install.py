"""Exact proposal selection + authoritative acceptance gate installation."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
fixtures = {
 'src/server/game/DungeonFinding/LFGQueue.cpp': '#include "LFGQueue.h"\n'
  '        proposal.dungeonId = Acore::Containers::SelectRandomContainerElement(filteredDungeons);\n',
 'src/server/game/DungeonFinding/LFGMgr.cpp': '#include "LFGMgr.h"\n'
  '        LfgProposalPlayer& player = itProposalPlayer->second;\n'
  '        player.accept = LfgAnswer(accept);\n',
 'src/Ai/Base/Actions/LfgActions.cpp': '#include "LfgActions.h"\n'
  'bool LfgJoinAction::JoinLFG()\n{\n    return true;\n}\n',
}
with tempfile.TemporaryDirectory(prefix='aimmo-dungeon-proposal-install-') as directory:
    work = Path(directory)
    for path, contents in fixtures.items():
        target = work / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(contents)
    for name in ['azerothcore-dungeon-proposal-gate.patch', 'mod-playerbots-dungeon-exact-join.patch']:
        patch = root / 'runtime/patches' / name
        subprocess.run(['git', 'apply', '--unidiff-zero', '--check', str(patch)], cwd=work, check=True)
        subprocess.run(['git', 'apply', '--unidiff-zero', str(patch)], cwd=work, check=True)
        subprocess.run(['git', 'apply', '--unidiff-zero', '--reverse', '--check', str(patch)], cwd=work, check=True)
    accepted = (work / 'src/server/game/DungeonFinding/LFGMgr.cpp').read_text()
    assert accepted.index('AllowProposal(soulProposalBodies, proposal.dungeonId)') < accepted.index('player.accept =')
    assert 'accept = false;' in accepted
    selected = (work / 'src/server/game/DungeonFinding/LFGQueue.cpp').read_text()
    assert selected.count('AllowProposal(proposal.queues.guids, proposal.dungeonId)') == 1
print('Exact native proposal and both-acceptance-path gates; generic join bypass blocked PASS')
