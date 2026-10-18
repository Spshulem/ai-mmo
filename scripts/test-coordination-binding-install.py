"""Apply the exact patches with ordinary git context rules, not numstat alone."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
# Narrow pinned-source contexts. Keep surrounding text so an insertion-only
# hunk cannot accidentally pass by treating its only context as end-of-file.
fixtures = {
    'mod-ale': {
        'src/LuaEngine/methods/UnitMethods.h': ''' * Inherits all methods from: [Object], [WorldObject]
 */
#include "AiMmoChatDeliveryLua.h"
namespace LuaUnit
{
    /**
''',
        'src/LuaEngine/LuaFunctions.cpp': '''    { "SendWhisperToPlayer", &LuaUnit::SendWhisperToPlayer },
    { "ReadSoulDirectedChatContext", &LuaUnit::ReadSoulDirectedChatContext },
    { "SendSoulDirectedChat", &LuaUnit::SendSoulDirectedChat },
    { "PerformEmote", &LuaUnit::PerformEmote },
    { "EmoteState", &LuaUnit::EmoteState },
    { "CountPctFromCurHealth", &LuaUnit::CountPctFromCurHealth },
''',
    },
    'mod-playerbots': {
        'src/Ai/Base/Actions/AttackAction.cpp': ''' */

#include "AttackAction.h"

#include "CreatureAI.h"
#include "Event.h"
// Omitted unrelated source.
bool AttackMyTargetAction::Execute(Event /*event*/)
{
    Player* master = GetMaster();
    if (!master)
        return false;

''',
        'src/Ai/Base/Actions/FollowActions.cpp': ''' */

#include "FollowActions.h"

#include <algorithm>
#include <cmath>
// Omitted unrelated source.
bool FollowAction::Execute(Event /*event*/)
{
    Formation* formation = AI_VALUE(Formation*, "formation");
    std::string const target = formation->GetTargetName();

    // Transport handling for moving transports only (boats/zeppelins).
// Omitted unrelated source.
    else
        fTarget = AI_VALUE(Unit*, "group leader");

    if (fTarget)
    {
        if (fTarget->HasUnitState(UNIT_STATE_IN_FLIGHT))
            return false;
// Omitted unrelated source.
    }

    float distance = 0.f;
    if (!target.empty())
    {
        distance = AI_VALUE2(float, "distance", target);
    }
''',
    },
}
with tempfile.TemporaryDirectory(prefix='coordination-install-') as temporary:
    for module, files in fixtures.items():
        directory = Path(temporary) / module
        for name, text in files.items():
            path = directory / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('// Pinned context begins below.\n' + text + '// Unrelated source follows.\n')
        patch = root / 'runtime/patches' / (module + '-coordination-binding.patch')
        subprocess.run(['git', 'apply', '--check', str(patch)], cwd=directory, check=True)
        subprocess.run(['git', 'apply', str(patch)], cwd=directory, check=True)
        subprocess.run(['git', 'apply', '--reverse', '--check', str(patch)], cwd=directory, check=True)
        duplicate = subprocess.run(['git', 'apply', '--check', str(patch)], cwd=directory, capture_output=True)
        assert duplicate.returncode != 0, 'duplicate patch application must not be accepted'
        if module == 'mod-ale':
            follow = root / 'runtime/patches/mod-ale-coordination-follow.patch'
            subprocess.run(['git', 'apply', '--check', str(follow)], cwd=directory, check=True)
            subprocess.run(['git', 'apply', str(follow)], cwd=directory, check=True)
            subprocess.run(['git', 'apply', '--reverse', '--check', str(follow)], cwd=directory, check=True)
            assert subprocess.run(['git', 'apply', '--check', str(follow)], cwd=directory, capture_output=True).returncode != 0
            attack = root / 'runtime/patches/mod-ale-coordination-attack.patch'
            subprocess.run(['git', 'apply', '--check', str(attack)], cwd=directory, check=True)
            subprocess.run(['git', 'apply', str(attack)], cwd=directory, check=True)
            subprocess.run(['git', 'apply', '--reverse', '--check', str(attack)], cwd=directory, check=True)
            assert subprocess.run(['git', 'apply', '--check', str(attack)], cwd=directory, capture_output=True).returncode != 0
print('coordination exact patch application and reverse checks passed')
