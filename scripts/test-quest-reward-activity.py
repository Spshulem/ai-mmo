"""Compile the deployed eligibility predicate and run the real lease ledger."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / 'runtime/patches/mod-playerbots-quest-reward-activity.patch').read_text()
lines = [line[1:] for line in patch.splitlines() if line.startswith((' ', '+')) and not line.startswith('+++')]
start = next(i for i, line in enumerate(lines) if 'bool const eligible' in line)
end = next(i for i in range(start, len(lines)) if 'QuestActivityEligible();' in lines[i])
predicate = '\n'.join(lines[start:end + 1])
admission_patch = (root / 'runtime/patches/mod-playerbots-quest-turnin-admission.patch').read_text()
admission_lines = [line[1:] for line in admission_patch.splitlines() if line.startswith('+') and not line.startswith('+++')]
admission = '\n'.join(admission_lines)
source = r'''
#include "AiMmoQuestActivity.h"
#include <cassert>
constexpr int QUEST_STATUS_NONE=0,QUEST_STATUS_COMPLETE=1,QUEST_STATUS_INCOMPLETE=3;
struct Bot {int status=3;int GetQuestStatus(int){return status;}};
struct Owned {int questId=10;std::string commitmentId="00000000-0000-4000-8000-000000000001";};
struct Control {bool revoked=false;bool Revoked(std::string const&){return revoked;}} questControl;
bool actorEligible=true;
bool QuestActivityEligible(){return actorEligible;}
bool eligible(Bot* bot,Owned* owned){
''' + predicate + r'''
return eligible;
}
bool admitStatus(Bot* bot, bool quest) {
 struct {int quest=10;} requestValue;
 auto* request=&requestValue;
''' + admission + r'''
 return true;
}
int main(){
 Bot bot;Owned owned;AiMmoQuestActivity::Lease lease;
 AiMmoQuestActivity::Request request{owned.commitmentId,10,0,500};
 assert(lease.Admit(request,100,eligible(&bot,&owned),10,0,owned.commitmentId));
 bot.status=QUEST_STATUS_COMPLETE;
 assert(eligible(&bot,&owned));
 assert(lease.Active(200,eligible(&bot,&owned),10,0,owned.commitmentId));
 assert(!lease.Active(500,eligible(&bot,&owned),10,0,owned.commitmentId));
 assert(!lease.Admit(request,501,eligible(&bot,&owned),10,0,owned.commitmentId));
 bot.status=QUEST_STATUS_NONE;assert(!eligible(&bot,&owned));
 bot.status=QUEST_STATUS_COMPLETE;questControl.revoked=true;assert(!eligible(&bot,&owned));
 questControl.revoked=false;actorEligible=false;assert(!eligible(&bot,&owned));
 actorEligible=true;assert(!eligible(&bot,nullptr));
 owned.commitmentId="";assert(!eligible(&bot,&owned));
 for(int status : {0,1,3,5,6}) {
   bot.status=status;
   assert(admitStatus(&bot,true)==(status==1||status==3));
   assert(!admitStatus(&bot,false));
 }
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-reward-lease-') as directory:
    path = Path(directory)
    (path / 'test.cpp').write_text(source)
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-I', str(root / 'runtime/native'),
                    str(path / 'test.cpp'), '-o', str(path / 'test')], check=True)
    subprocess.run([str(path / 'test')], check=True)
print('Ready-for-reward lease continuity, expiry, revocation and identity PASS')
