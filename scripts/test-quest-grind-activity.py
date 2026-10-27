"""Compile the activity admission expression used by the native patches."""
from pathlib import Path
import subprocess
import tempfile
root = Path(__file__).resolve().parents[1]
base = (root / "runtime/patches/mod-playerbots-quest-activity.patch").read_text()
followup = (root / "runtime/patches/mod-playerbots-quest-grind-activity.patch").read_text()
lines = [line[1:] for line in base.splitlines() if line.startswith('+') and not line.startswith('+++')]
start = next(i for i, line in enumerate(lines) if 'uint64_t const loadLimit' in line)
end = next(i for i in range(start, len(lines)) if 'return true;' in lines[i])
expression = '\n'.join(lines[start:end+1])
old = next(line[1:] for line in followup.splitlines() if line.startswith('- ') )
new = '\n'.join(line[1:] for line in followup.splitlines() if line.startswith('+ ') )
assert old in expression
expression = expression.replace(old, new)
source = r'''
#include <cassert>
#include <cstdint>
#include <cstdlib>
enum Activity {ALL_ACTIVITY,PARTY_ACTIVITY,RPG_ACTIVITY,TRAVEL_ACTIVITY,DETAILED_MOVE_ACTIVITY,GRIND_ACTIVITY,PACKET_ACTIVITY};
namespace AiMmoQuestActivity {
uint64_t LoadLimit(char const*){return 325;}
bool LoadReady(uint64_t last,uint64_t p95,uint64_t limit){return last>0&&p95>0&&last<=limit&&p95<=limit;}
}
struct {uint64_t last=0,p95=0; uint64_t GetLastUpdateTime(){return last;} uint64_t GetPercentile(int){return p95;}} sWorldUpdateTime;
bool allowed(bool leased,Activity activityType){
''' + expression + r'''
return false;
}
int main(){
 for(auto activity:{ALL_ACTIVITY,PARTY_ACTIVITY,RPG_ACTIVITY,TRAVEL_ACTIVITY,DETAILED_MOVE_ACTIVITY,GRIND_ACTIVITY}){
   sWorldUpdateTime.last=228;sWorldUpdateTime.p95=304;assert(allowed(true,activity));assert(!allowed(false,activity));
   sWorldUpdateTime.last=326;assert(!allowed(true,activity));
   sWorldUpdateTime.last=228;sWorldUpdateTime.p95=326;assert(!allowed(true,activity));
 }
 sWorldUpdateTime.last=228;sWorldUpdateTime.p95=304;assert(!allowed(true,PACKET_ACTIVITY));
}
'''
source = '#include <initializer_list>\n' + source
with tempfile.TemporaryDirectory(prefix='aimmo-grind-gate-') as directory:
    path = Path(directory)
    (path / 'test.cpp').write_text(source)
    subprocess.run(['c++','-std=c++17','-Wall','-Wextra','-Werror',str(path / 'test.cpp'),'-o',str(path / 'test')],check=True)
    subprocess.run([str(path / 'test')],check=True)
print('Quest grind admission: lease, load ceiling and packet isolation PASS')
