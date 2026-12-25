"""Check exact diagnostic hooks in the reconstructed pinned native source."""
from pathlib import Path
import sys

module = Path(sys.argv[1])
action = (module / 'src/Ai/World/Rpg/Action/NewRpgAction.cpp').read_text()
base = (module / 'src/Ai/World/Rpg/Action/NewRpgBaseAction.cpp').read_text()
header = (module / 'src/Ai/World/Rpg/Action/NewRpgBaseAction.h').read_text()
ai = (module / 'src/Bot/PlayerbotAI.cpp').read_text()
execute = action.split('bool NewRpgDoQuestAction::Execute', 1)[1].split('bool NewRpgDoQuestAction::DoIncompleteQuest', 1)[0]
assert 'ObjectiveClearCause::QuestStatusEnded' in execute
for cause, clear in [('QuestStatusEnded', 'info.ChangeToIdle();'),
                     ('SpawnUnavailable', 'botAI->rpgInfo.ChangeToIdle();'),
                     ('ObjectivePoiUnavailable', 'botAI->rpgInfo.ChangeToIdle();'),
                     ('RewardPoiUnavailable', 'botAI->rpgInfo.ChangeToIdle();'),
                     ('ObjectiveVisitNoProgress', 'botAI->rpgInfo.ChangeToIdle();'),
                     ('RewardVisitNoProgress', 'botAI->rpgInfo.ChangeToIdle();')]:
    needle = 'RecordSoulQuestObjectiveClear(AiMmoQuestActivity::ObjectiveClearCause::' + cause + ');'
    assert action.count(needle) == 1
    following = action.split(needle, 1)[1].lstrip()
    assert following.startswith(clear), 'diagnostic must immediately precede the existing clear'
assert base.count('void NewRpgBaseAction::RecordSoulQuestObjectiveClear(') == 1
assert header.count('void RecordSoulQuestObjectiveClear(') == 1
helper = base.split('void NewRpgBaseAction::RecordSoulQuestObjectiveClear(', 1)[1].split('// One soul lease', 1)[0]
assert 'owned->questId' in helper and 'owned->commitmentId' in helper
assert 'bot->GetGroup()->GetGUID().GetCounter()' in helper
for forbidden in ['.Admit(', '.Active(', '.Revoke(', '.RetireExpired(', 'ChangeToIdle', 'ChangeToDoQuest']:
    assert forbidden not in helper, 'diagnostic helper must not mutate execution authority or objective'
assert ai.count('AiMmoQuestActivity::ObjectiveClearCause::FullAiReset') == 1
reset = ai.split('AiMmoQuestActivity::ObjectiveClearCause::FullAiReset);', 1)[1].lstrip()
assert reset.startswith('}\n        rpgInfo = NewRpgInfo();')
print('Seven exact objective-clear hooks, one-shot bindings and observation-only helper PASS; not gameplay proof')
