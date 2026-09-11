"""Exercise real upgrade invocations on bounded source fixtures, without a runtime clone."""
from pathlib import Path
import os
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
setup = (root / 'scripts/setup-playerbots-runtime.sh').read_text()
rendezvous_lua = (root / 'runtime/native/AiMmoRendezvousLua.h').read_text()
rendezvous_target = (root / 'runtime/native/AiMmoRendezvousTarget.h').read_text()
rendezvous_activity = (root / 'runtime/patches/mod-playerbots-rendezvous-activity.patch').read_text()
rendezvous_selection = (root / 'runtime/patches/mod-playerbots-rendezvous-selection.patch').read_text()
flying_rendezvous = (root / 'runtime/patches/mod-playerbots-rendezvous-flying.patch').read_text()
assert 'runtime/native/AiMmoMaterialTradePermit.h" "$RUNTIME/modules/mod-ale/src/LuaEngine/methods/AiMmoMaterialTradePermit.h' in setup
assert rendezvous_lua.count('a->SetNextCheckDelay(0);') == 1
assert rendezvous_lua.count('b->SetNextCheckDelay(0);') == 1
assert 'AiMmoRendezvousTarget::JourneyIntact(a, true)' in rendezvous_lua
assert 'AiMmoRendezvousTarget::JourneyIntact(b, true)' in rendezvous_lua
assert 'AiMmoRendezvousTarget::JourneyIntact(ai, true)' in rendezvous_target
assert 'temporarilyBusy ? leg.Pause(getMSTime())' in rendezvous_target
assert 'remaining <= 5.0f' in rendezvous_target
assert 'std::min(250.0f, remaining) / remaining' in rendezvous_target
assert rendezvous_lua.count('AiMmoMeetingSiteReachable') >= 3
assert 'path.GetPathType() != PATHFIND_NORMAL' in rendezvous_lua
assert 'if (remaining > 250.0f) return true;' in rendezvous_lua
assert 'return reject("site_unreachable")' in rendezvous_lua
assert '#include "PathGenerator.h"' in rendezvous_target
assert 'if (player->IsFlying())' in rendezvous_target
assert 'TravelNodeMap::getFullPath(WorldPosition(player), point, player)' in rendezvous_target
assert 'node.type != NODE_PREPATH && node.type != NODE_PATH && node.type != NODE_NODE' in rendezvous_target
assert 'distance > 75.0f' in rendezvous_target
assert 'path.GetPathType() != PATHFIND_NORMAL' in rendezvous_target
assert 'std::isfinite(left) && left <= 5.0f' in rendezvous_target
assert 'uint32(getMSTime() - routeChecked) >= 15000' in rendezvous_target
assert 'destination.addPoint(&waypoint)' in rendezvous_target
assert 'setTarget(&meeting->destination, &meeting->waypoint)' in rendezvous_target
assert 'meeting->leg.AllowsActivity(getMSTime(),' in rendezvous_activity
assert 'AiMmoRendezvous::ShouldScheduleTravel(meeting->leg.state' in rendezvous_selection
assert 'NextAction("move to travel target", 1.0f)' in rendezvous_selection
assert 'DoSpecificAction' not in rendezvous_selection
assert 'mod-playerbots-rendezvous-flying.patch' in setup
assert 'target->getDestination() != &meeting->destination' in flying_rendezvous
assert 'AiMmoRendezvousAuthorized(botAI' in flying_rendezvous
start = setup.index('apply_once() {')
helper = setup[start:setup.index('\n}\n', start) + 3]

def invocation(name):
    lines = setup.splitlines()
    index = next(i for i, line in enumerate(lines) if name in line and line.startswith('apply_once '))
    selected = [lines[index]]
    while selected[-1].endswith('\\'):
        index += 1
        selected.append(lines[index])
    return '\n'.join(selected)

calls = '\n'.join(invocation(name) for name in (
    'mod-playerbots-rendezvous-cancellation-upgrade.patch',
    'mod-ale-rendezvous-readiness.patch',
    'mod-ale-meeting-site.patch',
    'mod-ale-meeting-permit.patch',
    'mod-ale-rendezvous-start.patch',
    'mod-ale-rendezvous-cancellation-upgrade.patch',
    'mod-ale-material-stack-upgrade.patch',
    'mod-ale-material-trade-permit.patch'))
player = 'struct AiMmoRendezvousTarget;\n    std::shared_ptr<AiMmoRendezvousTarget> rendezvousTarget;\n'
read = '    { "ReadRendezvousPair", &LuaPlayer::ReadRendezvousPair },\n'
ready = '    { "ReadRendezvousReadiness", &LuaPlayer::ReadRendezvousReadiness },\n'
site = '    { "ReadMeetingSite", &LuaPlayer::ReadMeetingSite },\n'
permit = '    { "InstallRendezvousPermit", &LuaPlayer::InstallRendezvousPermit },\n'
start_pair = '    { "StartRendezvousPair", &LuaPlayer::StartRendezvousPair },\n'
cancel = '    { "CancelRendezvousPair", &LuaPlayer::CancelRendezvousPair },\n'
trade = '    { "StartMaterialTrade", &LuaPlayer::StartMaterialTrade },\n'
prepare = '    { "PrepareMaterialTradeStack", &LuaPlayer::PrepareMaterialTradeStack },\n'
trade_permit = '    { "InstallMaterialTradePermit", &LuaPlayer::InstallMaterialTradePermit },\n'
tail = '    { "StartCraftRecipe", &LuaPlayer::StartCraftRecipe },\n'
new_player = '#include "AiMmoRendezvous.h"\nstruct AiMmoRendezvousTarget;\n    AiMmoRendezvous::Cancellation rendezvousCancellation;\n    std::shared_ptr<AiMmoRendezvousTarget> rendezvousTarget;\n'

with tempfile.TemporaryDirectory(prefix='aimmo-community-upgrades-') as directory:
    runtime = Path(directory)
    header = runtime / 'modules/mod-playerbots/src/Bot/PlayerbotAI.h'
    methods = runtime / 'modules/mod-ale/src/LuaEngine/LuaFunctions.cpp'
    header.parent.mkdir(parents=True)
    methods.parent.mkdir(parents=True)
    # Base installation; previous readiness runtime; intermediate all-in-base
    # release; and final upgrade layout must all survive repeated installation.
    for stage, (h, m) in enumerate(((player, read + trade), (player, ready + read + trade),
        (new_player, cancel + ready + read + prepare + trade),
        (new_player, ready + read + cancel + trade + prepare),
        (new_player, permit + site + ready + read + cancel + trade + prepare),
        (new_player, trade_permit + permit + site + ready + read + cancel + trade + prepare))):
        header.write_text(h)
        methods.write_text(m + tail)
        for repeat in range(2):
            before = (header.read_bytes(), methods.read_bytes())
            subprocess.run(['bash', '--noprofile', '--norc', '-euc', helper + '\n' + calls], check=True,
                env={**os.environ, 'BASH_ENV': '/dev/null', 'PROJECT_ROOT': str(root), 'RUNTIME': str(runtime)})
            assert header.read_text() == new_player
            for line in (read, ready, site, permit, start_pair, cancel, trade, prepare,trade_permit):
                assert methods.read_text().count(line) == 1, (stage, line, methods.read_text())
            if repeat:
                assert before == (header.read_bytes(), methods.read_bytes()), stage
    # Optional operator-provided native source snapshot. Copy only the two
    # affected files; never patch or reset the supplied checkout.
    if len(sys.argv) == 2:
        source = Path(sys.argv[1]).resolve()
        relative = ('modules/mod-playerbots/src/Bot/PlayerbotAI.h', 'modules/mod-ale/src/LuaEngine/LuaFunctions.cpp')
        originals = [(source / name).read_bytes() for name in relative]
        for target, data in zip((header, methods), originals):
            target.write_bytes(data)
        for repeat in range(2):
            before = (header.read_bytes(), methods.read_bytes())
            subprocess.run(['bash', '--noprofile', '--norc', '-euc', helper + '\n' + calls], check=True,
                env={**os.environ, 'BASH_ENV': '/dev/null', 'PROJECT_ROOT': str(root), 'RUNTIME': str(runtime)})
            assert header.read_text().count('AiMmoRendezvous::Cancellation rendezvousCancellation;') == 1
            assert header.read_text().count('#include "AiMmoRendezvous.h"') == 1
            for line in (read, ready, site, permit, start_pair, cancel, trade, prepare,trade_permit):
                assert methods.read_text().count(line) == 1, (line, methods.read_text())
            if repeat:
                assert before == (header.read_bytes(), methods.read_bytes())
        assert originals == [(source / name).read_bytes() for name in relative]
    elif len(sys.argv) != 1:
        raise SystemExit('Usage: test-community-native-upgrades.py [NATIVE_SOURCE_SNAPSHOT]')
print('PASS native upgrades: base, readiness, intermediate and final layouts; repeat installs unchanged')
