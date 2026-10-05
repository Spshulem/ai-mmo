from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
source = (root / 'runtime/native/AiMmoDungeonObservationLua.h').read_text()
for forbidden in ('QueuePacket(', 'JoinLfg(', 'JoinLFG(', 'InitTalents', 'ResetStrategies(', 'SetLeader(', 'DoAction('):
    assert forbidden not in source, forbidden
assert 'AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter())' in source
assert 'SoulDungeonRoleReader(ai).Read()' in source
assert 'sLFGDungeonStore.LookupEntry(6)' in source and 'dungeon->MapID != 36' in source
assert 'GetLockedDungeons(p->GetGUID())' in source
assert 'flag("execution_available", false)' in source
setup = (root / 'scripts/setup-playerbots-runtime.sh').read_text()
assert setup.index('mod-ale-gathering-observation.patch') < setup.index('mod-ale-dungeon-observation.patch')
with tempfile.TemporaryDirectory(prefix='aimmo-dungeon-observation-install-') as directory:
    work = Path(directory)
    target = work / 'src/LuaEngine/LuaFunctions.cpp'
    target.parent.mkdir(parents=True)
    target.write_text('#include "AiMmoGatheringObservationLua.h"\n'
                      '    { "ReadSoulGatheringObservation", &LuaPlayer::ReadSoulGatheringObservation },\n')
    patch = root / 'runtime/patches/mod-ale-dungeon-observation.patch'
    subprocess.run(['git', 'apply', '--check', str(patch)], cwd=work, check=True)
    subprocess.run(['git', 'apply', str(patch)], cwd=work, check=True)
    assert target.read_text().count('&LuaPlayer::ReadSoulDungeonObservation') == 1
    subprocess.run(['git', 'apply', '--reverse', '--check', str(patch)], cwd=work, check=True)
print('Read-only native dungeon role/catalog/lock observation and install binding PASS')
