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
