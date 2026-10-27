"""Execute the production scope predicates with the real native lease ledger."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / 'runtime/patches/mod-playerbots-quest-interaction-scope.patch').read_text()
added = '\n'.join(line[1:] for line in patch.splitlines() if line.startswith('+') and not line.startswith('+++'))
start = added.index('bool NewRpgBaseAction::SoulQuestRestricted()')
end = added.index('    bool const soulRestricted', start)
predicates = added[start:end]
upgrade = (root / 'runtime/patches/mod-playerbots-quest-acquisition.patch').read_text()
upgrade_added = '\n'.join(line[1:] for line in upgrade.splitlines() if line.startswith('+') and not line.startswith('+++'))
start_accept = upgrade_added.index('bool NewRpgBaseAction::SoulQuestAcceptanceAllowed')
predicates += upgrade_added[start_accept:upgrade_added.index('\n}', start_accept) + 2] + '\n'
assert 'SoulQuestRestricted() && !SoulQuestAcceptanceAllowed(quest->GetQuestId())' in upgrade
assert 'if (soulRestricted && !SoulQuestAcceptanceAllowed(item.QuestId)) continue;' in upgrade
assert 'if (accepted && SoulQuestRestricted()) botAI->questActivity.Accepted();' in upgrade
# Each mutation is checked at its execution boundary as well as menu selection.
for signature, guard in [
    ('bool NewRpgBaseAction::AcceptQuest(', 'if (SoulQuestRestricted()) return false;'),
    ('bool NewRpgBaseAction::OrganizeQuestLog()', 'if (SoulQuestRestricted()) return false;'),
    ('bool NewRpgBaseAction::TurnInQuest(', 'if (!quest || !SoulQuestRewardAllowed(quest->GetQuestId())) return false;'),
    ('bool NewRpgDoQuestAction::Execute(', 'if (SoulQuestRestricted() && (!owned || !SoulQuestRewardAllowed(owned->questId))) return false;'),
]:
    section = patch[patch.index(signature):].split('@@', 1)[0]
    assert guard in section, signature
assert patch.count('+        if (soulRestricted && !SoulQuestRewardAllowed(item.QuestId)) continue;') == 2
assert '+        if (!soulRestricted && status == QUEST_STATUS_NONE' in patch
assert '+    if (soulRestricted) return false;' in patch
assert '+            if (!TurnInQuest(quest, guid)) continue;' in patch

source = r'''
#include "AiMmoQuestActivity.h"
#include <cassert>
#include <chrono>
#include <cstdlib>
#include <variant>
using uint32=uint32_t;
namespace NewRpgInfo {struct DoQuest {uint32 questId=21; std::string commitmentId="00000000-0000-4000-8000-000000000001";};}
struct Guid {uint32 value=0;uint32 GetCounter(){return value;}};
struct Group {Guid guid;Guid GetGUID(){return guid;}};
struct Bot {Group* group=nullptr;Group* GetGroup(){return group;}};
struct AI {
 struct {std::variant<int,NewRpgInfo::DoQuest> data{NewRpgInfo::DoQuest{}};} rpgInfo;
 struct {bool revoked=false;bool Revoked(std::string const&){return revoked;}} questControl;
 AiMmoQuestActivity::Lease questActivity;
 bool eligible=true;bool QuestActivityEligible(){return eligible;}
};
struct NewRpgBaseAction {
 Bot* bot;AI* botAI;
 bool SoulQuestRestricted();bool SoulQuestRewardAllowed(uint32);bool SoulQuestAcceptanceAllowed(uint32);
};
''' + predicates + r'''
int main(){
 unsetenv("AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED");
 Bot bot;AI ai;NewRpgBaseAction action{&bot,&ai};
 auto now=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
 auto id=std::get<NewRpgInfo::DoQuest>(ai.rpgInfo.data).commitmentId;
 AiMmoQuestActivity::Request request{id,21,0,uint64_t(now+300000)};
 assert(action.SoulQuestRestricted());
 assert(!action.SoulQuestRewardAllowed(21)); // An owner without a lease is not authority.
 assert(ai.questActivity.Admit(request,now,true,21,0,id));
 assert(action.SoulQuestRewardAllowed(21));
 assert(!action.SoulQuestAcceptanceAllowed(21)); // A held-quest lease cannot pick up quests.
 assert(!action.SoulQuestRewardAllowed(22)); // Mixed quest-giver menu.
 assert(action.SoulQuestRewardAllowed(21)); // Rejecting another quest does not revoke ours.
 ai.questControl.revoked=true;assert(!action.SoulQuestRewardAllowed(21));ai.questControl.revoked=false;
 Group group;group.guid.value=7;bot.group=&group;assert(!action.SoulQuestRewardAllowed(21));bot.group=nullptr;
 assert(!action.SoulQuestRewardAllowed(21)); // Group change consumed the lease, not silently resurrected.
 ai.questActivity=AiMmoQuestActivity::Lease{};
 request.expires=now-1;assert(!ai.questActivity.Admit(request,now,true,21,0,id));
 assert(!action.SoulQuestRewardAllowed(21));
 request.expires=now+300000;assert(ai.questActivity.Admit(request,now,true,21,0,id));
 ai.eligible=false;assert(!action.SoulQuestRewardAllowed(21));ai.eligible=true;
 ai.rpgInfo.data=0;
 assert(!action.SoulQuestRestricted() && action.SoulQuestRewardAllowed(22)); // Unmanaged legacy behavior.
 setenv("AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED","1",1);
 assert(action.SoulQuestRestricted() && !action.SoulQuestRewardAllowed(22)); // Soul mode without ownership.
 ai.rpgInfo.data=NewRpgInfo::DoQuest{};
 std::get<NewRpgInfo::DoQuest>(ai.rpgInfo.data).commitmentId="";
 assert(action.SoulQuestRestricted() && !action.SoulQuestRewardAllowed(21));
 ai.rpgInfo.data=NewRpgInfo::DoQuest{};
 ai.questActivity=AiMmoQuestActivity::Lease{};
 request.acquire=true;
 assert(ai.questActivity.Admit(request,now,true,21,0,id));
 assert(action.SoulQuestAcceptanceAllowed(21));
 assert(!action.SoulQuestAcceptanceAllowed(22));
 ai.questActivity.Accepted();
 assert(!action.SoulQuestAcceptanceAllowed(21));
 assert(action.SoulQuestRewardAllowed(21)); // Completing the same quest stays authorized.
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-quest-scope-') as directory:
    path = Path(directory)
    (path / 'test.cpp').write_text(source)
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-I', str(root / 'runtime/native'),
                    str(path / 'test.cpp'), '-o', str(path / 'test')], check=True)
    subprocess.run([str(path / 'test')], check=True)
print('Exact quest interaction scope, lease validity, and legacy isolation PASS')
