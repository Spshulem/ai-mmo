"""Compile the actual fence branch against the production lease ledger."""
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
enable = (root / 'runtime/patches/mod-playerbots-quest-activity-enable.patch').read_text()
fence = '\n'.join(line[1:] for line in enable.splitlines() if line.startswith('+') and not line.startswith('+++'))
fence = fence.split('    if (text == "fence")', 1)[1].split('// Enable execution', 1)[0]
fence = 'if (text == "fence")' + fence
patch = (root / 'runtime/patches/mod-playerbots-quest-fence-retirement.patch').read_text()
added = '\n'.join(line[1:] for line in patch.splitlines() if line.startswith('+') and not line.startswith('+++'))
anchor = '        if (botAI->HasStrategy("new rpg", BOT_STATE_NON_COMBAT))'
fence = fence.replace(anchor, added + '\n' + anchor)
if len(sys.argv) > 1:
    deployed = Path(sys.argv[1]).read_text()
    fence = 'if (text == "fence")' + deployed.split('if (text == "fence")', 1)[1].split('if (text.rfind("activity ", 0)', 1)[0]
    assert added in fence

source = r'''
#include "AiMmoQuestActivity.h"
#include <variant>
#include <chrono>
#include <cassert>
using uint64_t = std::uint64_t;
constexpr int BOT_STATE_NON_COMBAT = 0;
struct NewRpgInfo {
 struct DoQuest { uint64_t questId; std::string commitmentId; };
 std::variant<std::monostate,DoQuest> data;
 void ChangeToIdle(){data=std::monostate{};}
};
struct Guid {uint64_t GetCounter(){return 7;}};
struct Group {Guid GetGUID(){return {};}};
struct Bot {Group* group=nullptr;Group* GetGroup(){return group;}};
struct AI {
 AiMmoQuestActivity::Lease questActivity;NewRpgInfo rpgInfo;
 bool strategy=true,eligible=true;
 bool QuestActivityEligible(){return eligible;}
 bool HasStrategy(const char*,int){return strategy;}
 void ChangeStrategy(const char*,int){strategy=false;}
};
bool run(AI* botAI,Bot* bot,Bot* owner){std::string text="fence";
''' + fence + r'''
return false;}
int main(){
 auto now=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
 std::string id="00000000-0000-4000-8000-000000000001";
 Bot bot,other;AI live;
 AiMmoQuestActivity::Request current{id,44,0,uint64_t(now+60000)};
 assert(live.questActivity.Admit(current,now,true,44,0,id));
 live.rpgInfo.data=NewRpgInfo::DoQuest{44,id};
 assert(!run(&live,&bot,&other));assert(live.strategy);
 assert(!run(&live,&bot,&bot));assert(live.strategy);
 assert(std::holds_alternative<NewRpgInfo::DoQuest>(live.rpgInfo.data));
 for(bool cleared:{false,true}){
  AI expired;AiMmoQuestActivity::Request old{id,44,0,uint64_t(now-1000)};
  assert(expired.questActivity.Admit(old,now-2000,true,44,0,id));
  expired.rpgInfo.data=NewRpgInfo::DoQuest{44,id};
  if(cleared)assert(!expired.questActivity.Active(now,true,44,0,id));
  assert(run(&expired,&bot,&bot));assert(!expired.strategy);
  assert(std::holds_alternative<std::monostate>(expired.rpgInfo.data));
  assert(!expired.questActivity.Admit(old,now,true,44,0,id));
  old.expires=now+60000;assert(!expired.questActivity.Admit(old,now,true,44,0,id));
 }
 {
  AI earlyRetired;AiMmoQuestActivity::Request req{id,44,0,uint64_t(now+60000)};
  assert(earlyRetired.questActivity.Admit(req,now,true,44,0,id));
  earlyRetired.rpgInfo.data=NewRpgInfo::DoQuest{44,id};
  earlyRetired.eligible=false;
  assert(run(&earlyRetired,&bot,&bot));assert(!earlyRetired.strategy);
  assert(std::holds_alternative<std::monostate>(earlyRetired.rpgInfo.data));
  assert(std::string(earlyRetired.questActivity.ObserveRetirementReason(req))=="native_ineligible");
  assert(!earlyRetired.questActivity.Admit(req,now,true,44,0,id));
 }
 {
  AI revokedLease;AiMmoQuestActivity::Request req{id,44,0,uint64_t(now+60000)};
  assert(revokedLease.questActivity.Admit(req,now,true,44,0,id));
  revokedLease.rpgInfo.data=NewRpgInfo::DoQuest{44,id};
  assert(revokedLease.questActivity.Revoke(req));
  assert(run(&revokedLease,&bot,&bot));assert(!revokedLease.strategy);
  assert(std::holds_alternative<std::monostate>(revokedLease.rpgInfo.data));
  assert(std::string(revokedLease.questActivity.ObserveRetirementReason(req))=="revoked");
 }
 AI unknown;unknown.rpgInfo.data=NewRpgInfo::DoQuest{44,id};
 assert(run(&unknown,&bot,&bot));
 assert(std::holds_alternative<NewRpgInfo::DoQuest>(unknown.rpgInfo.data));
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-fence-test-') as directory:
    path = Path(directory)
    (path / 'test.cpp').write_text(source)
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-I', str(root / 'runtime/native'),
                    str(path / 'test.cpp'), '-o', str(path / 'test')], check=True)
    subprocess.run([str(path / 'test')], check=True)
print('Exact expired fence cleanup, live-owner protection and replay rejection PASS')
