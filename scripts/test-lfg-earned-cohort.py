"""Compile both patched native acceptance branches; earned state is not refilled."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = root / 'runtime/patches/mod-playerbots-lfg-earned-cohort.patch'
before = '''        if (RandomPlayerbotMgr::instance().IsRandomBot(bot) && !bot->GetGroup())
        {
            RandomPlayerbotMgr::instance().Refresh(bot);
            botAI->ResetStrategies();
        }
'''
fixture = '''#include "AiMmoContinuousDuel.h"
#include <cassert>
struct Guid { uint32_t value; uint32_t GetCounter() const { return value; } };
struct Bot { Guid guid; bool random=false, grouped=false; int money=17, supplies=3, repairs=0;
 Guid GetGUID() const { return guid; } bool GetGroup() const { return grouped; } };
struct AI { int strategies=0, reset=0; void ResetStrategies(){++strategies;} void Reset(){++reset;} };
struct RandomPlayerbotMgr {
 static RandomPlayerbotMgr& instance(){static RandomPlayerbotMgr mgr;return mgr;}
 bool IsRandomBot(Bot* bot){return bot->random;}
 void Refresh(Bot* bot){bot->money+=500;bot->supplies+=20;bot->repairs++;}
};
void stored(Bot* bot,AI* botAI){
BEFORE
 botAI->Reset();
}
void packet(Bot* bot,AI* botAI){
SECOND
 botAI->Reset();
}
int main(){
 std::string ids;for(unsigned i=1;i<=100;i++){if(i>1)ids+=",";ids+=std::to_string(i);}
 setenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS",ids.c_str(),1);
 // No duel opt-in is needed: this is cohort membership, not duel authority.
 unsetenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED");
 for(auto accept:{stored,packet})for(bool selected:{false,true})for(bool random:{false,true})for(bool grouped:{false,true}){
  Bot bot{{selected?1u:101u},random,grouped};AI ai;accept(&bot,&ai);
  bool refresh=random&&!grouped&&!selected;
  assert(bot.money==(refresh?517:17));assert(bot.supplies==(refresh?23:3));
  assert(bot.repairs==int(refresh));assert(ai.strategies==int(refresh));assert(ai.reset==1);
 }
}
'''.replace('BEFORE', before).replace('SECOND', ''.join('    '+line+'\n' for line in before.splitlines()))
setup = (root / 'scripts/setup-playerbots-runtime.sh').read_text()
assert 'mod-playerbots-lfg-earned-cohort.patch' in setup
assert '"Stored proposal: preserve earned cohort state."' in setup
assert '"Packet proposal: preserve earned cohort state."' in setup
with tempfile.TemporaryDirectory(prefix='aimmo-lfg-earned-') as directory:
    work = Path(directory)
    source = work / 'src/Ai/Base/Actions/LfgActions.cpp'
    source.parent.mkdir(parents=True)
    source.write_text(fixture)
    subprocess.run(['git', 'apply', '--check', str(patch)], cwd=work, check=True)
    subprocess.run(['git', 'apply', str(patch)], cwd=work, check=True)
    installed = source.read_text()
    assert installed.count('Soul cohort acceptance must not mint money, repair or restock.') == 2
    assert installed.count('!AiMmoContinuousDuel::Selected(bot->GetGUID().GetCounter())') == 2
    subprocess.run(['git', 'apply', '--reverse', '--check', str(patch)], cwd=work, check=True)
    binary = work / 'earned-test'
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-pthread',
        '-I', str(root / 'runtime/native'), str(source), '-o', str(binary)], check=True)
    subprocess.run([str(binary)], check=True)
print('Both native LFG acceptance branches preserve cohort earned money/supplies/repairs; outside behavior unchanged PASS')
