"""Check actual observer and pinned patch on isolated source; not live trade proof."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
if len(sys.argv) != 2:
    raise SystemExit('Usage: test-trade-completion-native.py PATH_TO_CORE_SOURCE')
source = Path(sys.argv[1]).resolve()
patch = root / 'runtime/patches/azerothcore-trade-completion.patch'
with tempfile.TemporaryDirectory(prefix='aimmo-trade-observer-') as directory:
    repo = Path(directory)
    for file in ['src/server/game/Entities/Player/TradeData.h', 'src/server/game/Handlers/TradeHandler.cpp']:
        target = repo / file
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source / file, target)
    def apply(*args):
        subprocess.run(['git', '-C', str(repo), 'apply', *args], check=True)
    apply('--check', str(patch))
    apply(str(patch))
    header = repo / 'src/server/game/Entities/Player/TradeData.h'
    handler = repo / 'src/server/game/Handlers/TradeHandler.cpp'
    expected = (header.read_bytes(), handler.read_bytes())
    apply('--reverse', '--check', str(patch))
    apply('--reverse', str(patch))
    apply(str(patch))
    assert (header.read_bytes(), handler.read_bytes()) == expected
    # Compile the actual patched TradeData API using minimal core type doubles.
    (repo / 'Define.h').write_text('#include <cstdint>\n#define AC_GAME_API\nusing uint32=uint32_t;\n')
    (repo / 'test.cpp').write_text(r'''
#include <cassert>
#include <functional>
#include <memory>
class ObjectGuid { public: operator bool() const { return false; } };
#include "TradeData.h"
static TradeData* peer=nullptr;
TradeData* TradeData::GetTraderData() const { return peer; }
void TradeData::SetAccepted(bool state,bool) { _accepted=state; }
// WorldSession alone owns the private completion producer, exactly as in core.
class WorldSession {
public:
 static std::function<void(bool)> Capture(TradeData& a,TradeData& b) {
  auto mine=a.m_aiMmoCompletion,his=b.m_aiMmoCompletion;
  return [mine,his](bool ok){if(mine)mine->Complete(ok);if(his)his->Complete(ok);};
 }
};
int main(){
 using State=AiMmoTradeCompletion::State;
 auto a=std::make_unique<TradeData>(nullptr,nullptr);
 auto b=std::make_unique<TradeData>(nullptr,nullptr);
 auto ar=a->ObserveAiMmoCompletion(),br=b->ObserveAiMmoCompletion();
 assert(ar&&br&&ar!=br&&ar==a->ObserveAiMmoCompletion());
 auto callback=WorldSession::Capture(*a,*b);
 assert(ar->Read()==State::Pending&&br->Read()==State::Pending);
 a.reset();b.reset(); // Callback holds no dangling TradeData or Player pointers.
 callback(true);assert(ar->Read()==State::Committed&&br->Read()==State::Committed);
 callback(false);assert(ar->Read()==State::Committed); // First terminal wins.
 TradeData failed(nullptr,nullptr),other(nullptr,nullptr);
 auto failure=failed.ObserveAiMmoCompletion();
 auto fail=WorldSession::Capture(failed,other);fail(false);fail(true);
 assert(failure->Read()==State::Failed);
 TradeData abandoned(nullptr,nullptr);auto pending=abandoned.ObserveAiMmoCompletion();
 {auto lost=WorldSession::Capture(abandoned,other);}
 assert(pending->Read()==State::Pending);
 TradeData late(nullptr,nullptr);late.SetAccepted(true);
 assert(!late.ObserveAiMmoCompletion());late.SetAccepted(false);late.SetInAcceptProcess(true);
 assert(!late.ObserveAiMmoCompletion());late.SetInAcceptProcess(false);
 other.SetAccepted(true);peer=&other;assert(!late.ObserveAiMmoCompletion());peer=nullptr;
}
''')
    binary = repo / 'test'
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-I', str(repo),
                    '-I', str(header.parent), '-I', str(root / 'runtime/native'),
                    str(repo / 'test.cpp'), '-o', str(binary)], check=True)
    subprocess.run([str(binary)], check=True)
print('PASS: trade observer lifetime, late attachment, commit/failure/abandonment and patch round trip; source untouched')
