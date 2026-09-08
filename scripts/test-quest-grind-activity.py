"""Compile the activity admission expression used by the native patches."""
from pathlib import Path
import subprocess
import tempfile
root = Path(__file__).resolve().parents[1]
base = (root / "runtime/patches/mod-playerbots-quest-activity.patch").read_text()
followup = (root / "runtime/patches/mod-playerbots-quest-grind-activity.patch").read_text()
lines = [line[1:] for line in base.splitlines() if line.startswith('+') and not line.startswith('+++')]
start = next(i for i, line in enumerate(lines) if 'if (leased &&' in line)
expression = '\n'.join(lines[start:start+3])
old = next(line[1:] for line in followup.splitlines() if line.startswith('- ') )
new = '\n'.join(line[1:] for line in followup.splitlines() if line.startswith('+ ') )
assert old in expression
expression = expression.replace(old, new)
source = r'''
#include <cassert>
enum Activity {ALL_ACTIVITY,PARTY_ACTIVITY,RPG_ACTIVITY,TRAVEL_ACTIVITY,DETAILED_MOVE_ACTIVITY,GRIND_ACTIVITY,PACKET_ACTIVITY};
struct {int delay=0; int GetMaxUpdateTimeOfCurrentTable(){return delay;}} sWorldUpdateTime;
bool allowed(bool leased,Activity activityType){
''' + expression + r'''
return false;
}
int main(){
 for(auto activity:{ALL_ACTIVITY,PARTY_ACTIVITY,RPG_ACTIVITY,TRAVEL_ACTIVITY,DETAILED_MOVE_ACTIVITY,GRIND_ACTIVITY}){
   sWorldUpdateTime.delay=200;assert(allowed(true,activity));assert(!allowed(false,activity));
   sWorldUpdateTime.delay=201;assert(!allowed(true,activity));
 }
 sWorldUpdateTime.delay=0;assert(!allowed(true,PACKET_ACTIVITY));
}
'''
source = '#include <initializer_list>\n' + source
with tempfile.TemporaryDirectory(prefix='aimmo-grind-gate-') as directory:
    path = Path(directory)
    (path / 'test.cpp').write_text(source)
    subprocess.run(['c++','-std=c++17','-Wall','-Wextra','-Werror',str(path / 'test.cpp'),'-o',str(path / 'test')],check=True)
    subprocess.run([str(path / 'test')],check=True)
print('Quest grind admission: lease, load ceiling and packet isolation PASS')
