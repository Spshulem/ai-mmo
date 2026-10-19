"""Check the diagnostic hooks in actual reconstructed native source, not patch prose."""
from pathlib import Path
import sys

module=Path(sys.argv[1])
base=(module/'src/Ai/World/Rpg/Action/NewRpgBaseAction.cpp').read_text()
action=(module/'src/Ai/World/Rpg/Action/NewRpgAction.cpp').read_text()
header=(module/'src/Ai/World/Rpg/Action/NewRpgBaseAction.h').read_text()
assert header.count('void RecordSoulQuestAcquisition(')==1
helper=base.split('void NewRpgBaseAction::RecordSoulQuestAcquisition(',1)[1].split('// One soul lease',1)[0]
for required in ('owned->questId','owned->commitmentId','bot->GetGroup()->GetGUID().GetCounter()',
                 'questActivity.RecordAcquisition(','ObjectAccessor::GetWorldObject'):
    assert required in helper
for forbidden in ('.Admit(','.Active(','.Revoke(','.RetireExpired(','.Accepted(',
                  'ChangeToIdle','ChangeToDoQuest','MoveTo(','HandleQuestgiver'):
    assert forbidden not in helper
execute=action.split('bool NewRpgDoQuestAction::Execute(',1)[1].split('bool NewRpgDoQuestAction::DoIncompleteQuest',1)[0]
assert execute.index('if (SoulQuestRestricted()')<execute.index('AcquisitionStage::ActionEntered')<execute.index('SearchQuestGiverAndAcceptOrReward()')
accept=base.split('bool NewRpgBaseAction::AcceptQuest(',1)[1].split('bool NewRpgBaseAction::TurnInQuest(',1)[0]
assert accept.index('SoulQuestAcceptanceAllowed')<accept.index('AcquisitionStage::AcceptCalled')<accept.index('HandleQuestgiverAcceptQuestOpcode')
assert accept.index('HandleQuestgiverAcceptQuestOpcode')<accept.index('AcquisitionStage::Accepted')<accept.index('questActivity.Accepted()')
assert 'AcquisitionStage::AcceptRejected' in accept
search=base.split('bool NewRpgBaseAction::SearchQuestGiverAndAcceptOrReward()',1)[1].split('ObjectGuid NewRpgBaseAction::ChooseNpc',1)[0]
assert search.index('bot->CanInteractWithQuestGiver(object)')<search.index('AcquisitionStage::InteractionReady')<search.index('InteractWithNpcOrGameObjectForQuest(npcOrGo)')
assert search.index('AcquisitionStage::ApproachRequested')<search.index('MoveWorldObjectTo(npcOrGo)')<search.index('AcquisitionStage::GiverUnavailable')
assert search.rstrip().endswith('return false;\n}')
assert base.count('RecordSoulQuestAcquisition(')==6 and action.count('RecordSoulQuestAcquisition(')==1
reward=base.split('bool NewRpgBaseAction::TurnInQuest(',1)[1].split('uint32 NewRpgBaseAction::BestRewardIndex',1)[0]
assert reward.index('SoulQuestRewardAllowed')<reward.index('CanRewardQuest')<reward.index('RecordObjectiveComplete(')<reward.index('HandleQuestgiverChooseRewardOpcode')
assert 'bot->GetQuestStatus(questID) == QUEST_STATUS_COMPLETE' in reward
assert base.count('questActivity.RecordObjectiveComplete(')==1
print('Exact acquisition observation hooks preserve native acceptance, movement and authority gates PASS')
