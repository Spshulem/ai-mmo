"""Exercise the patched neighborhood predicates; audit applied route boundaries."""
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / 'runtime/patches/mod-playerbots-owned-quest-reward-route.patch').read_text()
guards = [line[1:].strip() for line in patch.splitlines() if line.startswith('+            if (!ownedRewardRoute')]
assert len(guards) == 2
assert 'SoulQuestRestricted() && SoulQuestRewardAllowed(questId)' in patch
assert '+        if (SoulQuestRestricted()) return false;' in patch
source = r'''
#include <cassert>
struct Map {int zone=2;int GetZoneId(int,float,float,float){return zone;}};
struct Bot {float distance=100;int zone=1;Map map;
 float GetDistance2d(float,float){return distance;}int GetZoneId(){return zone;}
 int GetPhaseMask(){return 1;}Map* GetMap(){return &map;}};
bool route(Bot* bot,bool ownedRewardRoute){float dx=0,dy=0,dz=0;
''' + '\n'.join(guard + ' return false;' for guard in guards) + r'''
return true;
}
int main(){
 Bot bot;bot.map.zone=1;
 assert(route(&bot,false));
 bot.distance=1800;assert(!route(&bot,false));assert(route(&bot,true));
 bot.map.zone=2;assert(!route(&bot,false));assert(route(&bot,true));
 bot.distance=10674;assert(!route(&bot,false));assert(route(&bot,true));
 bot.distance=100;assert(!route(&bot,false));assert(route(&bot,true));
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-reward-route-') as directory:
    path = Path(directory)
    (path / 'test.cpp').write_text(source)
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', str(path / 'test.cpp'), '-o', str(path / 'test')], check=True)
    subprocess.run([str(path / 'test')], check=True)

if len(sys.argv) > 1:
    deployed = Path(sys.argv[1]).read_text()
    reward = deployed.split('if (toComplete && q_status.Status == QUEST_STATUS_COMPLETE)', 1)[1].split('// Get incomplete quest objective index', 1)[0]
    assert 'qPoi.MapId != bot->GetMapId()' in reward
    assert 'dz == INVALID_HEIGHT || dz == VMAP_INVALID_HEIGHT_VALUE' in reward
    assert 'SoulQuestRestricted() && SoulQuestRewardAllowed(questId)' in reward
    for guard in guards:
        assert guard in reward
    movement = deployed.split('bool NewRpgBaseAction::MoveFarTo', 1)[1].split('bool NewRpgBaseAction::', 1)[0]
    assert movement.index('if (SoulQuestRestricted()) return false;') < movement.index('return bot->TeleportTo(dest);')
print('Owned same-map reward routes, legacy neighborhood limits and no recovery teleport PASS')
