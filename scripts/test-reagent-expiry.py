"""Compile the actual target deadline methods; no live movement or mutation."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / 'runtime/patches/mod-playerbots-reagent-expiry.patch').read_text()
header = patch.split('diff --git a/src/Mgr/Travel/TravelMgr.cpp')[0]
methods = '\n'.join(line[1:] for line in header.splitlines()
                    if line.startswith('+') and not line.startswith('+++'))
assert patch.count('+    if (expireReagentDeadline())') == 3
assert '+    reagentDeadlineEnabled = false;' in patch
assert '+    oldTarget->setReagentDeadline();' in patch
source = r'''
#include <cassert>
#include <cstdint>
using uint32=uint32_t;
uint32 now=1000;
uint32 getMSTime(){return now;}
constexpr int TRAVEL_STATUS_EXPIRED=5;
struct Target {
 bool forced=true;int status=1;
 void setStatus(int next){status=next;}
''' + methods + r'''
 void replace(){reagentDeadlineEnabled=false;forced=true;status=1;}
};
int main(){
 Target ordinary;now=1000000;
 assert(!ordinary.expireReagentDeadline()&&ordinary.forced&&ordinary.status==1);
 Target trip;now=1000;trip.setReagentDeadline();
 now=300999;assert(!trip.expireReagentDeadline()&&trip.forced);
 now=301000;assert(trip.expireReagentDeadline()&&!trip.forced&&trip.status==5);
 assert(!trip.expireReagentDeadline()); // one terminal transition, no rearm
 Target replaced;now=1000;replaced.setReagentDeadline();replaced.replace();
 now=301000;assert(!replaced.expireReagentDeadline()&&replaced.forced);
 Target wrap;now=0xfffffff0;wrap.setReagentDeadline();
 now=10;assert(!wrap.expireReagentDeadline());
 now=uint32(0xfffffff0+300000u);assert(wrap.expireReagentDeadline());
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-reagent-expiry-') as directory:
    cpp = Path(directory) / 'expiry.cpp'
    binary = Path(directory) / 'expiry'
    cpp.write_text(source)
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror',
                    str(cpp), '-o', str(binary)], check=True)
    subprocess.run([str(binary)], check=True)
print('PASS reagent deadline: forced expiry, native fallback, replacement, one-shot and clock wrap')
