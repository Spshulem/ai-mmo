"""Quest, reagent and rendezvous control gates coexist on fresh pinned sources."""
from pathlib import Path
import re
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patches = root / 'runtime/patches'
setup = (root / 'scripts/setup-playerbots-runtime.sh').read_text()
assert 'apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-reagent-self-command.patch"' in setup

def hunk(name, marker):
    text = (patches / name).read_text()
    sections = re.split(r'(?=^diff --git )', text, flags=re.M)
    section = next(s for s in sections if s.startswith('diff --git a/src/Bot/PlayerbotAI.cpp'))
    prefix = section[:section.index('@@')]
    chunks = re.split(r'(?=^@@)', section[section.index('@@'):], flags=re.M)
    return prefix + next(c for c in chunks if marker in c)

quest = hunk('mod-playerbots-quest-control-plane.patch', 'Player* fromPlayer')
reagent = hunk('mod-playerbots-reagent-self-command.patch', 'SelfCommand')
meeting = hunk('mod-playerbots-rendezvous.patch', 'AiMmoRendezvousAuthorized(this, text)')
with tempfile.TemporaryDirectory(prefix='aimmo-native-control-install-') as directory:
    work = Path(directory)
    target = work / 'src/Bot/PlayerbotAI.cpp'
    target.parent.mkdir(parents=True)
    target.write_text('void PlayerbotAI::HandleCommand(uint32 type, std::string const text, Player* fromPlayer)\n'
                      '{\n    if (HandleSoulChatCommand(type, text, fromPlayer)) return;\n}\n')
    for ordinal, content in enumerate((quest, reagent, meeting)):
        patch = work / ('upgrade-' + str(ordinal) + '.patch')
        patch.write_text(content)
        subprocess.run(['git', 'apply', '--unidiff-zero', '--check', str(patch)], cwd=work, check=True)
        subprocess.run(['git', 'apply', '--unidiff-zero', str(patch)], cwd=work, check=True)
    installed = target.read_text()
    for marker in ('AiMmoQuestDispatch::Command(', 'AiMmoReagentTravel::SelfCommand(',
                   'AiMmoRendezvousAuthorized(this, text)', 'HandleSoulChatCommand('):
        assert installed.count(marker) == 1
    assert 'fromPlayer == bot && type == CHAT_MSG_WHISPER' in installed
    assert 'fromPlayer == bot, type == CHAT_MSG_WHISPER' in installed
print('Fresh quest/reagent/rendezvous exact self-command bindings coexist PASS')

# Arrival's exact anchor must exist before it is patched on a clean runtime.
auction_name = 'mod-playerbots-auction-travel.patch'
arrival_name = 'mod-playerbots-party-departure-arrival.patch'
assert setup.index('"$PROJECT_ROOT/runtime/patches/' + auction_name + '"') < setup.index('"$PROJECT_ROOT/runtime/patches/' + arrival_name + '"')
with tempfile.TemporaryDirectory(prefix='aimmo-native-arrival-install-') as directory:
    work = Path(directory)
    target = work / 'src/Bot/PlayerbotAI.cpp'
    target.parent.mkdir(parents=True)
    target.write_text('#include "AiMmoInstanceExitNative.h"\n'
                      'void Update() {\n    if (AiMmoInstanceExit::Drive(this)) return;\n}\n'
                      'bool PlayerbotAI::QuestActivityEligible()\n{\n'
                      '    if (bot && bot->soulDuel.Active()) return false;\n'
                      '    if (!bot || !bot->IsInWorld() || !bot->IsAlive() || bot->IsBeingTeleported() ||\n}\n')
    for name in (auction_name, arrival_name):
        content = (patches / name).read_text()
        section = next(s for s in re.split(r'(?=^diff --git )', content, flags=re.M)
                       if s.startswith('diff --git a/src/Bot/PlayerbotAI.cpp'))
        patch = work / name
        patch.write_text(section)
        subprocess.run(['git', 'apply', '--unidiff-zero', '--check', str(patch)], cwd=work, check=True)
        subprocess.run(['git', 'apply', '--unidiff-zero', str(patch)], cwd=work, check=True)
    installed = target.read_text()
    assert installed.count('AiMmoPartyDeparture::Drive(this)') == 1
    assert installed.count('if (bot && bot->soulDuel.Active()) return false;') == 1
    assert installed.index('AiMmoPartyDeparture::Drive(this)') < installed.index('AiMmoAuctionTravel::Drive(this)')
print('Fresh auction prerequisite and party arrival binding order PASS')

with tempfile.TemporaryDirectory(prefix='aimmo-native-lua-install-') as directory:
    work = Path(directory)
    target = work / 'src/LuaEngine/LuaFunctions.cpp'
    target.parent.mkdir(parents=True)
    target.write_text('#include "AiMmoSoulPvpLua.h"\n'
                      '    { "GetArenaPoints", &LuaPlayer::GetArenaPoints },\n'
                      '    { "ReadSoulWarsongOpportunity", &LuaPlayer::ReadSoulWarsongOpportunity },\n')
    for name in ('mod-ale-soul-recovery.patch', 'mod-ale-quest-execution-observation.patch',
                 'mod-ale-quest-execution-revocation.patch', 'mod-ale-auction-travel.patch',
                 'mod-ale-instance-exit.patch'):
        subprocess.run(['git', 'apply', '--check', str(patches / name)], cwd=work, check=True)
        subprocess.run(['git', 'apply', str(patches / name)], cwd=work, check=True)
    installed = target.read_text()
    for marker in ('ExecuteSoulExit', 'ReadSoulRecovery', 'RevokeOwnedQuestExecution', 'StartOwnedAuctionTrip'):
        assert installed.count('&LuaPlayer::' + marker) == 1
print('Fresh Lua recovery/quest/auction/exit registrations coexist PASS')
